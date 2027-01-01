/**
 * Allow rules the org's `ask` floor outranks (#636): `maina doctor` lists
 * them, so a rule that no longer allows anything isn't a riddle.
 */

import { describe, expect, test } from "bun:test";
import { loadPolicy } from "../../policy/load";
import { parseManagedLayer } from "../../policy/managed";
import type { Policy } from "../../policy/schema";
import { createMemoryFs } from "../../ports/testing";
import { outrankedAllowRules } from "../outranked";
import { loadShellParser } from "../parsers/shell";

const ROOT = "/repo";
const shell = await loadShellParser();
const ctx = { shell: shell.ok ? shell.value : null, home: "/home/dev" };

async function policyWith(
	classes: Record<string, unknown> | undefined,
	allow: readonly unknown[],
): Promise<Policy> {
	const managed = parseManagedLayer({
		policy: { version: 1, action_classes: classes ?? {} },
		version: 7,
		etag: `sha256:${"a".repeat(64)}`,
		signature: "signed",
		keyId: "key_policy_1",
		issuedAt: "2026-09-28T08:00:00.000Z",
		budgetDirectives: [],
		exceptions: [],
	});
	if (!managed.ok) throw new Error(JSON.stringify(managed.error));
	const policy = await loadPolicy(
		{ fs: createMemoryFs({}) },
		ROOT,
		{ rules: { allow } },
		classes === undefined ? undefined : managed.value,
	);
	if (!policy.ok) throw new Error(JSON.stringify(policy.error));
	return policy.value;
}

const ASK = { verdict: "ask" };

describe("outrankedAllowRules", () => {
	test("lists the rules that allow a class the org holds at ask, and why", async () => {
		const policy = await policyWith(
			{ "network.fetch": ASK, "deps.install": ASK },
			[
				{ match: "curl *" },
				{ match: "echo *" },
				{ match: "npm install zod", kind: "shell", exact: true },
			],
		);
		expect(
			outrankedAllowRules(policy, ROOT, ctx).map((o) => [
				o.rule.match,
				o.reason,
			]),
		).toEqual([
			["curl *", "network.fetch is held at ask by the org's managed policy"],
			[
				"npm install zod",
				"deps.install is held at ask by the org's managed policy",
			],
		]);
	});

	test("reads file, network and MCP rules too", async () => {
		const policy = await policyWith(
			{ "ci.write": ASK, "network.fetch": ASK, "mcp.call": ASK },
			[
				{ match: "/repo/.github/workflows/**", kind: "file.write" },
				{ match: "/repo/src/**", kind: "file.write" },
				{ match: "docs.example", kind: "network" },
				{ match: "https://docs.example/*", kind: "network" },
				{ match: "github/get_issue", kind: "mcp", exact: true },
				{ match: "mcp__github__get_*", kind: "mcp" },
			],
		);
		expect(
			outrankedAllowRules(policy, ROOT, ctx).map((o) => o.rule.match),
		).toEqual([
			"/repo/.github/workflows/**",
			"docs.example",
			"https://docs.example/*",
			"github/get_issue",
			"mcp__github__get_*",
		]);
	});

	test("a rule an irreversible class beats anyway isn't the org's doing", async () => {
		const policy = await policyWith({ deploy: ASK }, [
			{ match: "git push --force origin topic" },
		]);
		expect(outrankedAllowRules(policy, ROOT, ctx)).toEqual([]);
	});

	test("without a managed policy there is nothing to outrank a rule", async () => {
		const policy = await policyWith(undefined, [{ match: "curl *" }]);
		expect(outrankedAllowRules(policy, ROOT, ctx)).toEqual([]);
	});
});
