// The maina plugin for OpenCode (mainahq/maina#664). Installed as
// `<config>/plugins/maina.js`, with maina's launcher at
// `<config>/maina/launcher/`; plain JavaScript with no dependencies, since
// OpenCode loads the file as it is.
//
// Before a tool runs, it sends the call to maina's gate through the launcher
// (`hook --host opencode toolBefore`) and does what the gate answers:
//
//   allow   nothing: OpenCode's own permissions still apply
//   deny    throws, so OpenCode never runs the tool and the agent reads why
//   ask     OpenCode 2 asks the user, whatever its own rules allow. OpenCode 1
//           has no way for a plugin to ask, so there an ask is a deny that
//           names the command that allows the action
//
// An answer it cannot read, a launcher that will not start and a timeout are
// each an ask, never an allow.
//
// One default export serves both: OpenCode 1 calls `server`, OpenCode 2
// `setup`.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const launcherIn = (dir) => join(dir, "maina", "launcher");

/** Beside `plugins`, where setup puts it. */
const BESIDE = launcherIn(join(dirname(fileURLToPath(import.meta.url)), ".."));

// Where `plugins` is a link, as dotfile managers make it, this file's path is
// the link's target, so the launcher is found by OpenCode's config dir.
const LAUNCHER = existsSync(BESIDE)
	? BESIDE
	: launcherIn(
			join(
				process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
				"opencode",
			),
		);

/** Long enough for the first call, which downloads the runtime. */
const TIMEOUT_MS = 120_000;

/** The permission action maina asks under in OpenCode 2. */
const ACTION = "maina";

const [COMMAND, ARGS] =
	process.platform === "win32"
		? [
				"powershell.exe",
				[
					"-NoProfile",
					"-NonInteractive",
					"-ExecutionPolicy",
					"Bypass",
					"-File",
					join(LAUNCHER, "launch.ps1"),
				],
			]
		: ["/bin/sh", [join(LAUNCHER, "launch.sh")]];

const unchecked = (cause) => ({
	permission: "ask",
	message: `maina could not check this action (${cause}); confirm it yourself.`,
});

function parseAnswer(stdout) {
	try {
		const { permission, message } = JSON.parse(stdout);
		if (permission === "allow") return { permission };
		if (permission === "ask" || permission === "deny") {
			return typeof message === "string" && message !== ""
				? { permission, message }
				: { permission, message: "maina stopped this action." };
		}
	} catch {
		// Not an answer: fall through.
	}
	return unchecked("no usable answer");
}

/** The gate's answer for one tool call. Never rejects. */
function gate(payload) {
	return new Promise((resolve) => {
		// Another host's plugin data dir must not decide where the runtime is.
		const { PLUGIN_DATA, CLAUDE_PLUGIN_DATA, ...env } = process.env;
		let child;
		let timer;
		const settle = (answer) => {
			clearTimeout(timer);
			resolve(answer);
		};
		try {
			child = spawn(
				COMMAND,
				[...ARGS, "hook", "--host", "opencode", "toolBefore"],
				{ env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true },
			);
		} catch {
			settle(unchecked("the launcher did not start"));
			return;
		}
		timer = setTimeout(() => {
			// Left to finish: it may be installing the runtime for the next call.
			child.unref();
			child.stdout.destroy();
			settle(unchecked("no answer in time"));
		}, TIMEOUT_MS);
		let stdout = "";
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		child.on("error", () => settle(unchecked("the launcher did not start")));
		child.on("close", (code) =>
			settle(
				code === 0 ? parseAnswer(stdout) : unchecked("the launcher failed"),
			),
		);
		// The launcher may answer without reading its input.
		child.stdin.on("error", () => {});
		child.stdin.end(
			JSON.stringify({ hook_event_name: "toolBefore", ...payload }),
		);
	});
}

// ── OpenCode 2 ──────────────────────────────────────────────────────────────

/** One tool call, among every message's. */
const callKey = (source) => `${source.messageID}:${source.id}`;

/**
 * What a permission request asks the gate. Code in the execute tool fetches,
 * calls OpenCode's own API and, in its full mode, reads and writes files with
 * no tool call, so its requests are all there is to judge. Undefined for a
 * request that comes with a tool call of its own.
 */
function requested({ action, resources, metadata, source }) {
	switch (action) {
		case "webfetch":
			return resources.map((url) => ({
				tool_name: action,
				tool_input: metadata?.method
					? { url, method: metadata.method }
					: { url },
			}));
		case "opencode_api":
			return [{ tool_name: action, tool_input: metadata?.input ?? {} }];
		case "edit":
		case "read":
			return source === undefined
				? undefined
				: resources.map((path) => ({
						tool_name: action,
						tool_input: { path },
					}));
		default:
			return undefined;
	}
}

async function setup(ctx) {
	const cwd = ctx.location.directory;
	/** The calls already judged, whose requests need no second answer. */
	const judged = new Set();

	await ctx.tool.hook("execute.before", async (call) => {
		const server = call.info?.options?.namespace;
		const answer = await gate({
			can_ask: true,
			session_id: call.sessionID,
			cwd,
			tool_name: call.tool,
			tool_input: call.input,
			...(typeof server === "string"
				? { mcp_server: server, mcp_tool: call.info.name }
				: {}),
		});
		if (answer.permission === "deny") throw new Error(answer.message);
		if (answer.permission === "ask") {
			// Rejects when the user says no, which stops the tool.
			await ctx.permission.assert({
				sessionID: call.sessionID,
				agent: call.agent,
				action: ACTION,
				resources: [answer.message],
				source: { type: "tool", messageID: call.messageID, id: call.id },
			});
		}
		if (call.tool !== "execute") judged.add(callKey(call));
	});

	await ctx.permission.hook("evaluate", async (request) => {
		if (request.effect === "deny") return;
		// A rule that allows every action must not answer maina's question.
		if (request.action === ACTION) {
			request.effect = "ask";
			return;
		}
		// OpenCode follows a redirect unless the answer is a deny. Its target is
		// new to the gate, whatever call it comes from.
		const redirected = request.metadata?.redirectedFrom !== undefined;
		if (!redirected && request.source && judged.has(callKey(request.source))) {
			return;
		}
		for (const call of requested(request) ?? []) {
			const answer = await gate({
				can_ask: true,
				session_id: request.sessionID,
				cwd,
				...call,
			});
			if (answer.permission === "allow") continue;
			request.effect = redirected ? "deny" : answer.permission;
			request.message =
				redirected && answer.permission === "ask"
					? `${answer.message} OpenCode cannot ask about a redirect, so maina blocked it.`
					: answer.message;
			if (request.effect === "deny") return;
		}
	});
}

// ── OpenCode 1 ──────────────────────────────────────────────────────────────

async function server({ directory }) {
	let servers = [];
	return {
		config: async (config) => {
			servers = Object.keys(config?.mcp ?? {});
		},
		"tool.execute.before": async (call, output) => {
			const answer = await gate({
				can_ask: false,
				session_id: call.sessionID,
				cwd: directory,
				tool_name: call.tool,
				tool_input: output.args,
				mcp_servers: servers,
			});
			if (answer.permission === "allow") return;
			throw new Error(
				answer.permission === "deny"
					? answer.message
					: `${answer.message} OpenCode 1 cannot ask for confirmation here, so maina blocked it.`,
			);
		},
	};
}

export default { id: "maina", setup, server };
