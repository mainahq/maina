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
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LAUNCHER = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"maina",
	"launcher",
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
			child.kill();
			settle(unchecked("no answer in time"));
		}, TIMEOUT_MS);
		let stdout = "";
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		child.on("error", () => settle(unchecked("the launcher did not start")));
		child.on("close", () => settle(parseAnswer(stdout)));
		// The launcher may answer without reading its input.
		child.stdin.on("error", () => {});
		child.stdin.end(
			JSON.stringify({ hook_event_name: "toolBefore", ...payload }),
		);
	});
}

// ── OpenCode 2 ──────────────────────────────────────────────────────────────

async function setup(ctx) {
	const cwd = ctx.location.directory;
	/** Calls of the fetch tool the gate has already judged. */
	const fetched = new Set();

	await ctx.tool.hook("execute.before", async (call) => {
		if (call.tool === "webfetch") fetched.add(call.id);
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
		if (answer.permission === "allow") return;
		if (answer.permission === "deny") throw new Error(answer.message);
		// Rejects when the user says no, which stops the tool.
		await ctx.permission.assert({
			sessionID: call.sessionID,
			agent: call.agent,
			action: ACTION,
			resources: [answer.message],
			source: { type: "tool", messageID: call.messageID, id: call.id },
		});
	});

	await ctx.permission.hook("evaluate", async (request) => {
		if (request.effect === "deny") return;
		// A rule that allows every action must not answer maina's question.
		if (request.action === ACTION) {
			request.effect = "ask";
			return;
		}
		// `fetch` inside the execute tool's code is no tool call of its own.
		if (request.action !== "webfetch") return;
		if (fetched.delete(request.source?.id)) return;
		for (const url of request.resources) {
			const answer = await gate({
				can_ask: true,
				session_id: request.sessionID,
				cwd,
				tool_name: "webfetch",
				tool_input: { url },
			});
			if (answer.permission === "allow") continue;
			request.effect = answer.permission;
			request.message = answer.message;
			if (answer.permission === "deny") return;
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
