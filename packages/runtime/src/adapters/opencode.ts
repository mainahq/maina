/**
 * OpenCode hook adapter (mainahq/maina#664). Pure: no I/O.
 *
 * OpenCode runs no hook commands: a plugin hooks its tools in process. So
 * maina ships one (`packages/runtime/opencode/maina.js`), which sends each
 * tool call here as its one event, `toolBefore`:
 *
 *   { hook_event_name, session_id, cwd, tool_name, tool_input,
 *     can_ask,                  the plugin can ask the user (OpenCode 2)
 *     mcp_server?, mcp_tool?,   an MCP tool's own names (OpenCode 2)
 *     mcp_servers? }            the configured servers (OpenCode 1)
 *
 * `fromOpencode` turns it into gate events. Both versions' tool and argument
 * names are read: OpenCode 2 renamed `bash` to `shell`, `apply_patch` to
 * `patch` and `filePath` to `path`.
 *
 *   ignored     tools that act only through other tools, each of which is
 *               hooked itself (`execute`, `task`), or that only talk. What
 *               code in `execute` does without a tool, the plugin sends as
 *               `webfetch`, `opencode_api`, `edit` or `read`
 *   any other   an MCP call, so a tool maina does not know is gated too. One
 *               from a plugin belongs to no server: it is `opencode`'s
 *   unreadable  malformed, which the hook answers with `ask`
 *
 * `toOpencode` answers `{ permission, message }`. Where the plugin cannot
 * ask, an ask is a deny whose message names the command that allows it.
 *
 * Known issues: `opencode run --auto` approves maina's question with every
 * other one (a deny still blocks), and a later plugin can change a call's
 * arguments after maina judged them. Adapters normalise; they never decide.
 */

import type { GateDecision, GateEvent } from "../gate";
import { searchTarget, wholeContent } from "./claude-code";
import { patchFiles, shellQuote } from "./codex";
import { blockedAsk, gateMessage } from "./gate-message";
import type { HostHookMap } from "./hook-map";

type Payload = Readonly<Record<string, unknown>>;

/** What one OpenCode hook payload normalises to. */
export type OpencodeEvent =
	| Readonly<{
			type: "gate";
			hookEvent: "toolBefore";
			/** OpenCode's tool name, for logs. */
			tool: string;
			/** The plugin can put an ask to the user. */
			canAsk: boolean;
			/** One event per action, never empty: a patch is one per file. */
			events: readonly GateEvent[];
	  }>
	| Readonly<{ type: "ignored"; hookEvent: string; reason: string }>
	| Readonly<{
			type: "malformed";
			hookEvent: string;
			canAsk: boolean;
			reason: string;
	  }>;

export type OpencodeOutput = Readonly<{
	exitCode: number;
	stdout: string;
	stderr: string;
}>;

const HOST = "opencode";

/**
 * The hooks maina's plugin registers, by lifecycle point: the gate only,
 * as OpenCode 1 and OpenCode 2 name it.
 */
export const OPENCODE_HOOK_MAP: HostHookMap = {
	"session.start": [],
	"tool.before": [
		{ event: "tool.execute.before" },
		{ event: "execute.before" },
	],
	"permission.request": [],
	"file.edited": [],
	"session.stop": [],
};

/** The one event the plugin sends, for either hook; the runtime routes on it. */
export const OPENCODE_HOOK_EVENTS: ReadonlySet<string> = new Set([
	"toolBefore",
]);

/** Tools that act only through other, hooked tools, or only talk. */
const IGNORED_TOOLS: ReadonlySet<string> = new Set([
	"execute",
	"invalid",
	"lsp",
	"plan_enter",
	"plan_exit",
	"question",
	"skill",
	"subagent",
	"task",
	"todoread",
	"todowrite",
	"websearch",
]);

const isRecord = (value: unknown): value is Payload =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string | undefined =>
	typeof value === "string" && value !== "" ? value : undefined;

// ── fromOpencode ────────────────────────────────────────────────────────────

type Action = Readonly<{ kind: string; input: Payload }>;
type Mapped = readonly Action[] | Readonly<{ malformed: string }>;

const without = (tool: string, field: string): Mapped => ({
	malformed: `${tool} without ${field}`,
});

/**
 * A command as run in `workdir`, when that is not the session's directory.
 * It stays an event of the session's directory, so the session's policy
 * judges it, whichever repository `workdir` is in.
 */
function commandIn(
	command: string,
	workdir: string | undefined,
	cwd: string | undefined,
): string {
	if (workdir === undefined || workdir === cwd) return command;
	return `cd ${shellQuote(workdir)} && ${command}`;
}

/** An MCP server's name as OpenCode writes it in a tool's. */
const inToolName = (server: string): string =>
	server.replace(/[^A-Za-z0-9_-]/g, "_");

/** The MCP server a tool belongs to and its own name there, if one fits. */
function mcpNames(
	tool: string,
	payload: Payload,
): Readonly<{ server: string; tool: string }> | undefined {
	const server = text(payload.mcp_server);
	if (server !== undefined) {
		return { server, tool: text(payload.mcp_tool) ?? tool };
	}
	const servers = Array.isArray(payload.mcp_servers)
		? payload.mcp_servers.flatMap((s) => text(s) ?? [])
		: [];
	const [named] = servers
		.filter((s) => tool.startsWith(`${inToolName(s)}_`))
		.sort((a, b) => b.length - a.length);
	return named === undefined
		? undefined
		: { server: named, tool: tool.slice(inToolName(named).length + 1) };
}

/** What one of OpenCode's own tools does; undefined for any other. */
function mapBuiltin(
	tool: string,
	input: Payload,
	cwd: string | undefined,
): Mapped | undefined {
	const path = text(input.path) ?? text(input.filePath);
	switch (tool) {
		case "bash":
		case "shell": {
			const command = text(input.command);
			return command === undefined
				? without(tool, "a command")
				: [
						{
							kind: "shell",
							input: { command: commandIn(command, text(input.workdir), cwd) },
						},
					];
		}
		case "write":
		case "edit": {
			if (path === undefined) return without(tool, "a path");
			const content =
				tool === "write" ? wholeContent(input.content) : text(input.newString);
			return [
				{
					kind: "file.write",
					input: content === undefined ? { path } : { path, content },
				},
			];
		}
		case "patch":
		case "apply_patch": {
			const files = patchFiles(text(input.patchText) ?? "");
			return files.length === 0
				? { malformed: `${tool} names no file` }
				: files.flatMap(({ removed, ...file }) => [
						{ kind: "file.write", input: file },
						// Also a delete, which a policy can treat unlike a write.
						...(removed
							? [
									{
										kind: "shell",
										input: { command: `rm -- ${shellQuote(file.path)}` },
									},
								]
							: []),
					]);
		}
		case "read":
			return path === undefined
				? without(tool, "a path")
				: [{ kind: "file.read.outside", input: { path } }];
		// Searches read what is under `path`, the session's directory by
		// default. glob only lists names; grep reads contents.
		case "list":
		case "glob":
		case "grep": {
			const dir = path ?? cwd;
			if (dir === undefined) return without(tool, "a path");
			const target =
				tool === "grep" ? searchTarget(dir, text(input.include)) : dir;
			return [{ kind: "file.read.outside", input: { path: target } }];
		}
		case "webfetch": {
			const url = text(input.url);
			return url === undefined
				? without(tool, "a url")
				: [
						{
							kind: "network",
							input: { url, method: text(input.method) ?? "GET" },
						},
					];
		}
		// OpenCode's own API, which can start a worktree's commands or delete
		// it. Named by its method, so the gate reads a GET as a read.
		case "opencode_api": {
			const method = text(input.method)?.toLowerCase();
			return method === undefined
				? without(tool, "a method")
				: [
						{
							kind: "mcp",
							input: {
								server: HOST,
								tool: `${method === "head" ? "get" : method}_api`,
								arguments: input,
							},
						},
					];
		}
		default:
			return undefined;
	}
}

/**
 * The actions of one call; null for a tool that is not gated. A server's tool
 * can share a name with one of OpenCode's own (`apply` with `patch`). OpenCode
 * 2 says which it is. OpenCode 1 does not, so the call is judged as both.
 */
function mapTool(
	tool: string,
	input: Payload,
	cwd: string | undefined,
	payload: Payload,
): Mapped | null {
	const names = mcpNames(tool, payload);
	const mcp = (own: Readonly<{ server: string; tool: string }>): Action => ({
		kind: "mcp",
		input: { ...own, arguments: input },
	});
	if (names !== undefined && text(payload.mcp_server) !== undefined) {
		return [mcp(names)];
	}
	const builtin = mapBuiltin(tool, input, cwd);
	if (names !== undefined) {
		// Arguments its own tool can't run on are the server's.
		return builtin === undefined || "malformed" in builtin
			? [mcp(names)]
			: [...builtin, mcp(names)];
	}
	if (builtin !== undefined) return builtin;
	return IGNORED_TOOLS.has(tool) ? null : [mcp({ server: HOST, tool })];
}

/**
 * Normalises one hook payload. `hookEvent` is the event the hook was called
 * for (`hook --host opencode <event>`): a payload for another is malformed.
 */
export function fromOpencode(
	hookEvent: string,
	hookInput: unknown,
): OpencodeEvent {
	const canAsk = isRecord(hookInput) && hookInput.can_ask === true;
	const malformed = (reason: string): OpencodeEvent => ({
		type: "malformed",
		hookEvent,
		canAsk,
		reason,
	});
	if (!isRecord(hookInput)) {
		return malformed("the hook input is not a JSON object");
	}
	if (hookEvent !== "toolBefore") {
		return malformed(`unknown hook event ${hookEvent}`);
	}
	if (hookInput.hook_event_name !== hookEvent) {
		return malformed(`not a ${hookEvent} payload`);
	}
	const tool = text(hookInput.tool_name);
	if (tool === undefined) return malformed("no tool_name");
	const cwd = text(hookInput.cwd);
	const input = hookInput.tool_input;
	if (!isRecord(input) && !IGNORED_TOOLS.has(tool)) {
		return malformed(`${tool} without a tool_input object`);
	}
	const mapped = mapTool(tool, isRecord(input) ? input : {}, cwd, hookInput);
	if (mapped === null) {
		return {
			type: "ignored",
			hookEvent,
			reason: `maina does not gate ${tool}`,
		};
	}
	if ("malformed" in mapped) return malformed(mapped.malformed);
	const meta = {
		host: HOST,
		sessionId: text(hookInput.session_id) ?? "",
		permissionMode: "unknown",
	};
	return {
		type: "gate",
		hookEvent,
		tool,
		canAsk,
		events: mapped.map(
			({ kind, input: action }): GateEvent => ({
				kind,
				input: { ...meta, ...action },
				...(cwd === undefined ? {} : { cwd }),
			}),
		),
	};
}

// ── toOpencode ──────────────────────────────────────────────────────────────

/** The plugin's answer for `decision`; allow when maina has no opinion. */
export function toOpencode(
	decision: GateDecision | undefined,
	canAsk: boolean,
): OpencodeOutput {
	const answer = (value: Readonly<Record<string, string>>): OpencodeOutput => ({
		exitCode: 0,
		stdout: `${JSON.stringify(value)}\n`,
		stderr: "",
	});
	if (decision === undefined || decision.verdict === "allow") {
		return answer({ permission: "allow" });
	}
	if (decision.verdict === "ask" && !canAsk) {
		const { message } = blockedAsk(decision, "OpenCode 1");
		return answer({ permission: "deny", message });
	}
	return answer({
		permission: decision.verdict,
		message: gateMessage(decision),
	});
}
