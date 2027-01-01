/**
 * Allow rules the org's policy outranks (#636): `maina doctor` lists
 * them, so a rule that no longer allows anything isn't a riddle.
 */

import { describe, expect, test } from "bun:test";
import { loadPolicy } from "../../policy/load";
import { type ManagedLayer, parseManagedLayer } from "../../policy/managed";
import { createMemoryFs } from "../../ports/testing";
import { outrankedAllowRules } from "../outranked";
import { loadShellParser } from "../parsers/shell";

const ROOT = "/repo";
const shell = await loadShellParser();
const ctx = { shell: shell.ok ? shell.value : null, home: "/home/dev" };

/** The rules of a user policy that the org's `classes` outrank. */
async function outranked(
	classes: Record<string, unknown>,
	allow: readonly unknown[],
	org: Record<string, unknown> = {},
) {
	const managed = parseManagedLayer({
		policy: { version: 1, action_classes: classes, ...org },
		version: 7,
		etag: `sha256:${"a".repeat(64)}`,
		signature: "signed",
		keyId: "key_policy_1",
		issuedAt: "2026-09-28T08:00:00.000Z",
		budgetDirectives: [],
		exceptions: [],
	});
	if (!managed.ok) throw new Error(JSON.stringify(managed.error));
	const load = async (layer?: ManagedLayer) => {
		const fs = createMemoryFs({});
		const policy = await loadPolicy({ fs }, ROOT, { rules: { allow } }, layer);
		if (!policy.ok) throw new Error(JSON.stringify(policy.error));
		return policy.value;
	};
	return outrankedAllowRules(
		await load(managed.value),
		await load(),
		ROOT,
		ctx,
	);
}

const ASK = { verdict: "ask" };

const named = (found: Awaited<ReturnType<typeof outranked>>) =>
	found.map((o) => o.rule.match);

describe("outrankedAllowRules", () => {
	test("lists the rules for a class the org holds at ask, and why", async () => {
		const found = await outranked(
			{ "network.fetch": ASK, "deps.install": ASK },
			[
				{ match: "curl *" },
				{ match: "echo *" },
				{ match: "npm install zod", kind: "shell", exact: true },
			],
		);
		expect(found.map((o) => [o.rule.match, o.verdict, o.reason])).toEqual([
			[
				"curl *",
				"ask",
				"network.fetch is held at ask by the org's managed policy",
			],
			[
				"npm install zod",
				"ask",
				"deps.install is held at ask by the org's managed policy",
			],
		]);
	});

	test("reads file, network and MCP rules too", async () => {
		const found = await outranked(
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
		expect(named(found)).toEqual([
			"/repo/.github/workflows/**",
			"docs.example",
			"https://docs.example/*",
			"github/get_issue",
			"mcp__github__get_*",
		]);
	});

	test("a rule without a kind is tried as what its text could name, and listed once", async () => {
		const found = await outranked(
			{ "network.fetch": ASK, "mcp.call": ASK, "ci.write": ASK },
			[
				{ match: "docs.example" },
				{ match: "https://docs.example/*" },
				{ match: "github/get_issue" },
				{ match: "/repo/.github/workflows/**" },
				{ match: "echo *" },
				{ match: "make" },
			],
		);
		expect(named(found)).toEqual([
			"docs.example",
			"https://docs.example/*",
			"github/get_issue",
			"/repo/.github/workflows/**",
		]);
	});

	test("lists a rule for a class the org denies or calls irreversible", async () => {
		const denied = await outranked({ "network.fetch": { verdict: "deny" } }, [
			{ match: "curl *" },
		]);
		expect(denied.map((o) => o.verdict)).toEqual(["deny"]);
		const irreversible = await outranked(
			{ "network.fetch": { verdict: "ask", irreversible: true } },
			[{ match: "curl *" }],
		);
		expect(irreversible.map((o) => o.verdict)).toEqual(["ask"]);
	});

	test("lists a rule the gate asks about because the org allows an irreversible class", async () => {
		const found = await outranked(
			{ "network.fetch": { verdict: "allow", irreversible: true } },
			[{ match: "https://docs.example/*", kind: "network" }],
		);
		expect(named(found)).toEqual(["https://docs.example/*"]);
	});

	test("lists a push to a branch only the org protects", async () => {
		const push = [{ match: "git push origin release" }];
		const classes = { "git.push.protected": ASK };
		const found = await outranked(classes, push, {
			protected_branches: ["release"],
		});
		expect(named(found)).toEqual(["git push origin release"]);
		expect(await outranked(classes, push)).toEqual([]);
	});

	test("doesn't list a rule that never matched because another one did", async () => {
		const found = await outranked({ "network.fetch": ASK }, [
			{ match: "docs.example", kind: "network", exact: true },
			{ match: "https://docs.example", kind: "network", exact: true },
		]);
		expect(named(found)).toEqual(["https://docs.example"]);
	});

	test("a rule an irreversible class beats anyway isn't the org's doing", async () => {
		const found = await outranked({ "git.push.force": ASK }, [
			{ match: "git push --force origin topic" },
		]);
		expect(found).toEqual([]);
	});
});
