/**
 * `hook --host opencode toolBefore` (mainahq/maina#664) over the gate's
 * ports: a recorded destructive call is denied or asked before it runs, and
 * nothing that goes wrong is ever an allow.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ClaudeHookPorts } from "../claude-hook";
import type { GateDecision, GateEvent } from "../gate";
import { systemGates } from "../gate-system";
import { runOpencodeHook } from "../opencode-hook";

const payload = (name: string): string =>
	readFileSync(
		join(
			import.meta.dir,
			"..",
			"adapters",
			"__fixtures__",
			"opencode",
			`${name}.payload.json`,
		),
		"utf-8",
	);

const ports = (
	evaluate: (event: GateEvent) => Promise<GateDecision>,
): ClaudeHookPorts => ({ evaluate, sessionSummary: async () => undefined });

const verdict = (v: GateDecision["verdict"], id = "d1"): GateDecision => ({
	verdict: v,
	reason: `${v} it`,
	decisionIds: [id],
	degraded: false,
});

const run = async (raw: string, p: ClaudeHookPorts) => {
	const { output } = await runOpencodeHook(raw, p, "toolBefore");
	expect(output.exitCode).toBe(0);
	return JSON.parse(output.stdout);
};

describe("runOpencodeHook", () => {
	test("the gate's own rules stop a recorded rm -rf / in both versions", async () => {
		const gates = systemGates();
		const real = ports(async (event) => gates.fallback(event));
		expect((await run(payload("v2.shell"), real)).permission).not.toBe("allow");
		// OpenCode 1 cannot ask, so whatever is not an allow is a deny.
		expect((await run(payload("v1.bash"), real)).permission).toBe("deny");
	});

	test("the gate asks before OpenCode's own API changes anything, not to read it", async () => {
		const gates = systemGates();
		const real = ports(async (event) => gates.fallback(event));
		expect((await run(payload("v2.api"), real)).permission).toBe("ask");
	});

	test("the strictest verdict of a patch wins", async () => {
		const raw = JSON.stringify({
			...JSON.parse(payload("v2.write")),
			tool_name: "patch",
			tool_input: {
				patchText:
					"*** Begin Patch\n*** Add File: ok.ts\n+1\n*** Add File: bad.ts\n+2\n*** End Patch",
			},
		});
		const answer = await run(
			raw,
			ports(async (event) =>
				(event.input as { path: string }).path === "bad.ts"
					? verdict("deny", "bad")
					: verdict("allow"),
			),
		);
		expect(answer.permission).toBe("deny");
		expect(answer.message).toContain("maina allow bad");
	});

	test("an ignored tool is allowed without the gate", async () => {
		const raw = JSON.stringify({
			...JSON.parse(payload("v2.write")),
			tool_name: "todowrite",
		});
		const never = ports(async () => {
			throw new Error("asked");
		});
		expect(await run(raw, never)).toEqual({ permission: "allow" });
	});

	test("unreadable input and a gate that throws ask, or block where it cannot", async () => {
		const broken = ports(async () => {
			throw new Error("boom");
		});
		expect((await run(payload("v2.shell"), broken)).permission).toBe("ask");
		expect((await run(payload("v1.bash"), broken)).permission).toBe("deny");
		// Without a readable payload it is not known to be able to ask.
		const unread = await run("nope", broken);
		expect(unread.permission).toBe("deny");
		expect(unread.message).toContain("could not check this action");
	});
});
