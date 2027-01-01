/**
 * Approved policy exceptions (#636, cloud Task 6.7, FR-POL-6): while one runs,
 * the org's own floor for its action class is lowered to the exception's
 * verdict. It never goes past the user's prompt for an irreversible class,
 * never undoes what the user or the repo tightened, and ends at its time.
 */

import { describe, expect, test } from "bun:test";
import { createMemoryFs } from "../../ports/testing";
import { activeExceptions } from "../exceptions";
import { endExceptions, loadPolicy } from "../load";
import { type ManagedLayerInput, parseManagedLayer } from "../managed";
import type { ManagedException, Policy } from "../schema";

const ROOT = "/repo";
const POLICY_PATH = "/repo/.maina/policy.json";
const END = "2026-09-28T12:00:00.000Z";
const AFTER = new Date("2026-09-28T12:00:00.000Z");
const BEFORE = new Date("2026-09-28T11:59:59.999Z");

const exception = (
	actionClass: string,
	verdict: ManagedException["verdict"],
	overrides: Partial<ManagedException> = {},
): ManagedException => ({
	id: `exc_${actionClass}_${verdict}`,
	actionClass,
	scopeKind: "org",
	scopeId: "org_acme",
	verdict,
	expiresAt: END,
	...overrides,
});

type Setup = Readonly<{
	classes?: Record<string, unknown>;
	exceptions: readonly ManagedException[];
	user?: unknown;
	repo?: unknown;
	signature?: ManagedLayerInput["signature"];
}>;

async function load(setup: Setup): Promise<Policy> {
	const layer = parseManagedLayer({
		policy: { version: 1, action_classes: setup.classes ?? {} },
		version: 7,
		etag: `sha256:${"a".repeat(64)}`,
		signature: setup.signature ?? "signed",
		keyId: "key_policy_1",
		issuedAt: "2026-09-28T08:00:00.000Z",
		budgetDirectives: [],
		exceptions: setup.exceptions,
	});
	if (!layer.ok) throw new Error(JSON.stringify(layer.error));
	const fs = createMemoryFs(
		setup.repo === undefined
			? {}
			: { [POLICY_PATH]: JSON.stringify(setup.repo) },
	);
	const policy = await loadPolicy({ fs }, ROOT, setup.user, layer.value);
	if (!policy.ok) throw new Error(JSON.stringify(policy.error));
	return policy.value;
}

const verdictOf = (policy: Policy, id: string) =>
	policy.action_classes[id]?.verdict;

describe("an approved exception", () => {
	test("lowers the org's floor for its class to its verdict", async () => {
		const policy = await load({
			classes: { "deps.install": { verdict: "deny" } },
			exceptions: [exception("deps.install", "allow")],
		});
		expect(verdictOf(policy, "deps.install")).toBe("allow");
		expect(policy.managed?.exceptions).toEqual([
			{ ...exception("deps.install", "allow"), before: "deny" },
		]);
	});

	test("lowers a default the org's layer doesn't set", async () => {
		const policy = await load({
			exceptions: [exception("deps.install", "allow")],
		});
		expect(verdictOf(policy, "deps.install")).toBe("allow");
	});

	test("leaves other classes alone", async () => {
		const policy = await load({
			classes: {
				"deps.install": { verdict: "deny" },
				"container.run": { verdict: "deny" },
			},
			exceptions: [exception("deps.install", "allow")],
		});
		expect(verdictOf(policy, "container.run")).toBe("deny");
	});

	test("lifts an irreversible class to the user's prompt, never past it", async () => {
		const policy = await load({
			classes: { deploy: { verdict: "deny" } },
			exceptions: [exception("deploy", "allow")],
		});
		expect(policy.action_classes.deploy).toEqual({
			irreversible: true,
			verdict: "ask",
		});
		expect(policy.loosened).toEqual([]);
	});

	test("never tightens", async () => {
		const policy = await load({
			classes: { "deps.install": { verdict: "allow" } },
			exceptions: [exception("deps.install", "ask")],
		});
		expect(verdictOf(policy, "deps.install")).toBe("allow");
	});

	test("the loosest of two running exceptions counts", async () => {
		const policy = await load({
			classes: { "deps.install": { verdict: "deny" } },
			exceptions: [
				exception("deps.install", "allow"),
				exception("deps.install", "ask"),
			],
		});
		expect(verdictOf(policy, "deps.install")).toBe("allow");
	});

	test("an ask exception is still a floor: a user layer or allow rule can't go below it", async () => {
		const policy = await load({
			classes: { "deps.install": { verdict: "deny" } },
			exceptions: [exception("deps.install", "ask")],
			user: { action_classes: { "deps.install": { verdict: "allow" } } },
		});
		expect(verdictOf(policy, "deps.install")).toBe("ask");
		expect(policy.managed?.askFloor).toEqual(["deps.install"]);
	});

	test("doesn't undo what the user or the repo tightened", async () => {
		const deny = { action_classes: { "deps.install": { verdict: "deny" } } };
		const setup = {
			classes: { "deps.install": { verdict: "ask" } },
			exceptions: [exception("deps.install", "allow")],
		};
		const byUser = await load({ ...setup, user: deny });
		const byRepo = await load({ ...setup, repo: deny });
		expect(verdictOf(byUser, "deps.install")).toBe("deny");
		expect(verdictOf(byRepo, "deps.install")).toBe("deny");
	});

	test("never loosens a locked class", async () => {
		const policy = await load({
			exceptions: [exception("gate.self_override", "allow")],
		});
		expect(verdictOf(policy, "gate.self_override")).toBe("deny");
		expect(policy.managed?.exceptions).toEqual([]);
	});

	test("an unsigned bundle's exceptions count for nothing", async () => {
		const policy = await load({
			classes: { "deps.install": { verdict: "deny" } },
			exceptions: [exception("deps.install", "allow")],
			signature: "unsigned",
		});
		expect(verdictOf(policy, "deps.install")).toBe("deny");
		expect(policy.managed?.exceptions).toEqual([]);
	});
});

describe("activeExceptions", () => {
	const all = [exception("deps.install", "allow")];

	test("an exception runs until its time, and not at it", () => {
		expect(activeExceptions(all, BEFORE)).toEqual(all);
		expect(activeExceptions(all, AFTER)).toEqual([]);
	});

	test("one whose time can't be read has ended (fail closed)", () => {
		const broken = [exception("deps.install", "allow", { expiresAt: "soon" })];
		expect(activeExceptions(broken, BEFORE)).toEqual([]);
	});
});

describe("endExceptions, for a policy held longer than an exception", () => {
	test("returns the same policy while every exception runs", async () => {
		const policy = await load({
			classes: { "deps.install": { verdict: "deny" } },
			exceptions: [exception("deps.install", "allow")],
		});
		expect(endExceptions(policy, BEFORE)).toBe(policy);
	});

	test("puts the org's floor back once it ends", async () => {
		const policy = endExceptions(
			await load({
				classes: { "deps.install": { verdict: "deny" } },
				exceptions: [exception("deps.install", "allow")],
			}),
			AFTER,
		);
		expect(verdictOf(policy, "deps.install")).toBe("deny");
		expect(policy.managed?.exceptions).toEqual([]);
	});

	test("an org ask put back is a floor again", async () => {
		const policy = endExceptions(
			await load({
				classes: { "deps.install": { verdict: "ask" } },
				exceptions: [exception("deps.install", "allow")],
			}),
			AFTER,
		);
		expect(verdictOf(policy, "deps.install")).toBe("ask");
		expect(policy.managed?.askFloor).toEqual(["deps.install"]);
	});

	test("falls back to one that still runs", async () => {
		const policy = endExceptions(
			await load({
				classes: { "deps.install": { verdict: "deny" } },
				exceptions: [
					exception("deps.install", "allow"),
					exception("deps.install", "ask", {
						expiresAt: "2026-09-29T00:00:00.000Z",
					}),
				],
			}),
			AFTER,
		);
		expect(verdictOf(policy, "deps.install")).toBe("ask");
	});

	test("keeps what a later layer tightened", async () => {
		const policy = endExceptions(
			await load({
				classes: { "deps.install": { verdict: "ask" } },
				exceptions: [exception("deps.install", "allow")],
				user: { action_classes: { "deps.install": { verdict: "deny" } } },
			}),
			AFTER,
		);
		expect(verdictOf(policy, "deps.install")).toBe("deny");
	});

	test("gives each class exactly what loading the layers then would", async () => {
		const layers = [
			{ "deps.install": { verdict: "allow" } },
			{ "deps.install": { verdict: "ask" } },
			{ deploy: { verdict: "ask" } },
			{},
		];
		for (const classes of [{}, { "deps.install": { verdict: "ask" } }]) {
			for (const user of layers) {
				for (const repo of layers) {
					const setup = {
						classes: { ...classes, deploy: { verdict: "deny" } },
						user: { action_classes: user },
						repo: { action_classes: repo },
					};
					const held = await load({
						...setup,
						exceptions: [
							exception("deps.install", "allow"),
							exception("deploy", "ask"),
						],
					});
					expect(endExceptions(held, AFTER)).toEqual(
						await load({ ...setup, exceptions: [] }),
					);
				}
			}
		}
	});

	test("survives the JSON a run keeps its policy in", async () => {
		const held = await load({
			classes: { "deps.install": { verdict: "deny" } },
			exceptions: [exception("deps.install", "allow")],
		});
		const read: Policy = JSON.parse(JSON.stringify(held));
		expect(verdictOf(endExceptions(read, AFTER), "deps.install")).toBe("deny");
	});

	test("a policy without a managed layer is returned as it is", async () => {
		const policy = await loadPolicy(
			{ fs: createMemoryFs({}) },
			ROOT,
			undefined,
		);
		if (!policy.ok) throw new Error("no policy");
		expect(endExceptions(policy.value, AFTER)).toBe(policy.value);
	});
});
