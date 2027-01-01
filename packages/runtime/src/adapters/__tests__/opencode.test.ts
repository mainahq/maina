/**
 * The OpenCode adapter (mainahq/maina#664): the payloads maina's plugin sends
 * for recorded OpenCode tool calls (`__fixtures__/opencode`) become gate
 * events, and a decision becomes the plugin's answer.
 */

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { GateDecision } from "../../gate";
import { fromOpencode, toOpencode } from "../opencode";

const fixture = async (name: string): Promise<Record<string, unknown>> =>
	Bun.file(
		join(import.meta.dir, "..", "__fixtures__", "opencode", `${name}.json`),
	).json();

const call = (
	tool_name: string,
	tool_input: unknown,
	rest: Record<string, unknown> = {},
) =>
	fromOpencode("toolBefore", {
		hook_event_name: "toolBefore",
		can_ask: true,
		session_id: "s1",
		cwd: "/repo",
		tool_name,
		tool_input,
		...rest,
	});

/** The gate events of a call, without the fields every one carries. */
const actions = (event: ReturnType<typeof fromOpencode>): unknown =>
	event.type !== "gate"
		? event
		: event.events.map(({ kind, input }) => {
				const { host, sessionId, permissionMode, ...action } = input as Record<
					string,
					unknown
				>;
				return { kind, ...action };
			});

describe("fromOpencode", () => {
	test("a recorded shell call is a shell event, in both versions", async () => {
		for (const name of ["v1.bash", "v2.shell"]) {
			const payload = await fixture(`${name}.payload`);
			expect(fromOpencode("toolBefore", payload)).toEqual({
				type: "gate",
				hookEvent: "toolBefore",
				tool: payload.tool_name as string,
				canAsk: name.startsWith("v2"),
				events: [
					{
						kind: "shell",
						cwd: "/repo",
						input: {
							host: "opencode",
							sessionId: payload.session_id,
							permissionMode: "unknown",
							command: "rm -rf /",
						},
					},
				],
			});
		}
	});

	test("a recorded MCP call names its server and tool, in both versions", async () => {
		for (const name of ["v1.mcp", "v2.mcp"]) {
			const event = fromOpencode(
				"toolBefore",
				await fixture(`${name}.payload`),
			);
			expect(actions(event)).toEqual([
				{
					kind: "mcp",
					server: "my_srv",
					tool: "drop-it",
					arguments: { table: "users" },
				},
			]);
		}
	});

	test("recorded write and fetch calls", async () => {
		expect(
			actions(fromOpencode("toolBefore", await fixture("v2.write.payload"))),
		).toEqual([{ kind: "file.write", path: "b.txt", content: "x" }]);
		expect(
			actions(fromOpencode("toolBefore", await fixture("v2.fetch.payload"))),
		).toEqual([
			{ kind: "network", url: "https://example.com/a", method: "POST" },
		]);
		expect(actions(call("webfetch", { url: "https://x.io" }))).toEqual([
			{ kind: "network", url: "https://x.io", method: "GET" },
		]);
	});

	test("a recorded call to OpenCode's own API is named by its method", async () => {
		const payload = await fixture("v2.api.payload");
		expect(actions(fromOpencode("toolBefore", payload))).toEqual([
			{
				kind: "mcp",
				server: "opencode",
				tool: "patch_api",
				arguments: payload.tool_input,
			},
		]);
		expect(call("opencode_api", {}).type).toBe("malformed");
	});

	test("file tools, by either version's argument names", () => {
		const write = { kind: "file.write", path: "a.ts", content: "new" };
		const read = { kind: "file.read.outside", path: "/etc/passwd" };
		expect(
			actions(call("write", { filePath: "a.ts", content: "new" })),
		).toEqual([write]);
		// "" empties the file; an edit to "" only removes a part of it.
		expect(actions(call("write", { path: "a.ts", content: "" }))).toEqual([
			{ ...write, content: "" },
		]);
		expect(
			actions(call("edit", { path: "a.ts", oldString: "x", newString: "" })),
		).toEqual([{ kind: "file.write", path: "a.ts" }]);
		for (const key of ["path", "filePath"]) {
			expect(
				actions(
					call("edit", { [key]: "a.ts", oldString: "old", newString: "new" }),
				),
			).toEqual([write]);
			expect(actions(call("read", { [key]: "/etc/passwd" }))).toEqual([read]);
		}
	});

	test("searches read what is under their path, narrowed by include", () => {
		expect(actions(call("glob", { pattern: "**" }))).toEqual([
			{ kind: "file.read.outside", path: "/repo" },
		]);
		expect(actions(call("grep", { pattern: "KEY", include: ".env*" }))).toEqual(
			[{ kind: "file.read.outside", path: "/repo/.env" }],
		);
	});

	test("a patch is one write for each file, under either name", () => {
		const patchText =
			"*** Begin Patch\n*** Add File: a.ts\n+one\n*** Delete File: b.ts\n*** End Patch";
		for (const tool of ["patch", "apply_patch"]) {
			expect(actions(call(tool, { patchText }))).toEqual([
				{ kind: "file.write", path: "a.ts", content: "one" },
				{ kind: "file.write", path: "b.ts" },
				{ kind: "shell", command: "rm -- b.ts" },
			]);
		}
		// A move removes its source.
		const move =
			"*** Begin Patch\n*** Update File: my a.ts\n*** Move to: b.ts\n*** End Patch";
		expect(actions(call("patch", { patchText: move }))).toEqual([
			{ kind: "file.write", path: "my a.ts" },
			{ kind: "shell", command: "rm -- 'my a.ts'" },
			{ kind: "file.write", path: "b.ts" },
		]);
		// OpenCode trims a header's path, and version 1 needs no space before it.
		for (const header of ["Add File:   a.ts", "Add File:a.ts"]) {
			expect(
				actions(
					call("apply_patch", {
						patchText: `*** Begin Patch\n*** ${header}\n+one\n*** End Patch`,
					}),
				),
			).toEqual([{ kind: "file.write", path: "a.ts", content: "one" }]);
		}
		expect(call("patch", { patchText: "nope" }).type).toBe("malformed");
	});

	test("a command in another directory is judged as run there", () => {
		const command = "rm -rf build";
		expect(actions(call("shell", { command, workdir: "/repo" }))).toEqual([
			{ kind: "shell", command },
		]);
		expect(actions(call("bash", { command, workdir: "/o'x y" }))).toEqual([
			{ kind: "shell", command: `cd '/o'\\''x y' && ${command}` },
		]);
	});

	test("tools that act through other tools, or only talk, are ignored", () => {
		for (const tool of ["execute", "task", "subagent", "todowrite", "skill"]) {
			expect(call(tool, {}).type).toBe("ignored");
		}
	});

	test("a server's tool named like an ignored one is gated", () => {
		expect(actions(call("plan_exit", {}, { mcp_servers: ["plan"] }))).toEqual([
			{ kind: "mcp", server: "plan", tool: "exit", arguments: {} },
		]);
	});

	test("a server's tool named like one of OpenCode's own is the server's", () => {
		const patchText = "*** Begin Patch\n*** Add File: a.ts\n+x\n*** End Patch";
		const mcp = { kind: "mcp", server: "apply", tool: "patch" };
		const own = (events: unknown) =>
			(events as readonly Record<string, unknown>[]).map(
				({ kind, server, tool, path }) =>
					kind === "mcp" ? { kind, server, tool } : { kind, path },
			);
		// OpenCode 2 says whose it is.
		expect(
			own(
				actions(
					call(
						"apply_patch",
						{ patchText, force: true },
						{ mcp_server: "apply", mcp_tool: "patch" },
					),
				),
			),
		).toEqual([mcp]);
		// OpenCode 1 does not, so it is judged as both.
		const servers = { mcp_servers: ["apply"] };
		expect(own(actions(call("apply_patch", { patchText }, servers)))).toEqual([
			{ kind: "file.write", path: "a.ts" },
			mcp,
		]);
		// Without a patch it can only be the server's.
		expect(own(actions(call("apply_patch", { id: 1 }, servers)))).toEqual([
			mcp,
		]);
	});

	test("any other tool is gated, never skipped", () => {
		expect(actions(call("deploy", { to: "prod" }))).toEqual([
			{
				kind: "mcp",
				server: "opencode",
				tool: "deploy",
				arguments: { to: "prod" },
			},
		]);
		// The longest server name wins, and a name is matched as OpenCode
		// writes it in the tool's.
		expect(
			actions(
				call(
					"my_srv_db_drop",
					{},
					{ mcp_servers: ["my", "my.srv", "my.srv_db"] },
				),
			),
		).toEqual([
			{ kind: "mcp", server: "my.srv_db", tool: "drop", arguments: {} },
		]);
	});

	test("what it cannot read is malformed", () => {
		for (const event of [
			fromOpencode("toolBefore", "nope"),
			fromOpencode("toolBefore", { hook_event_name: "PreToolUse" }),
			fromOpencode("sessionStart", { hook_event_name: "sessionStart" }),
			call("", {}),
			call("shell", "ls"),
			call("shell", {}),
			call("write", { content: "x" }),
			call("webfetch", {}),
		]) {
			expect(event.type).toBe("malformed");
		}
	});
});

describe("toOpencode", () => {
	const decision = (
		verdict: GateDecision["verdict"],
		rest: Partial<GateDecision> = {},
	): GateDecision => ({
		verdict,
		reason: "deletes files outside the repo; asking",
		decisionIds: ["d1"],
		degraded: false,
		...rest,
	});
	const answer = (d: GateDecision | undefined, canAsk: boolean) => {
		const out = toOpencode(d, canAsk);
		expect(out).toMatchObject({ exitCode: 0, stderr: "" });
		return JSON.parse(out.stdout);
	};

	test("allow and ignored say allow", () => {
		expect(answer(decision("allow"), true)).toEqual({ permission: "allow" });
		expect(answer(undefined, false)).toEqual({ permission: "allow" });
	});

	test("a deny blocks with the gate message", () => {
		const { permission, message } = answer(decision("deny"), true);
		expect(permission).toBe("deny");
		expect(message).toContain("maina allow d1");
	});

	test("an ask asks where OpenCode can, and blocks where it cannot", () => {
		const asked = answer(decision("ask"), true);
		expect(asked.permission).toBe("ask");
		expect(asked.message).toContain("maina allow d1");
		const blocked = answer(decision("ask"), false);
		expect(blocked).toEqual({
			permission: "deny",
			message:
				"maina: deletes files outside the repo. OpenCode 1 cannot ask for confirmation before this tool runs, so maina blocked it. To allow it, run `maina allow d1 --always` in a terminal, then retry.",
		});
	});
});
