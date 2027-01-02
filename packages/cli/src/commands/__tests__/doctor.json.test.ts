/**
 * W2: doctor --json exposes `mcpHealth.integrations` so CI can assert on scope + fix.
 */

import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	mock,
	test,
} from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const actual = await import("@mainahq/core");

mock.module("@mainahq/core", () => ({
	...actual,
	detectTools: async () => [],
	createCacheManager: () => ({
		stats: () => ({
			l1Hits: 0,
			l2Hits: 0,
			misses: 0,
			totalQueries: 0,
			entriesL1: 0,
			entriesL2: 0,
		}),
		get: () => null,
		set: () => {},
		has: () => false,
		invalidate: () => {},
		clear: () => {},
	}),
	getApiKey: () => null,
	isHostMode: () => false,
	openFeedbackStore: () => ({ ok: false, error: "no db" }),
}));

mock.module("@clack/prompts", () => ({
	intro: () => {},
	outro: () => {},
	log: {
		info: () => {},
		error: () => {},
		warning: () => {},
		success: () => {},
		message: () => {},
		step: () => {},
	},
	spinner: () => ({ start: () => {}, stop: () => {} }),
	confirm: async () => true,
}));

afterAll(() => {
	mock.restore();
});

const { doctorAction, doctorPassed } = await import("../doctor");

let savedHome: string | undefined;
let home: string;
let cwd: string;

beforeEach(() => {
	savedHome = process.env.HOME;
	home = join(
		tmpdir(),
		`maina-doctor-json-home-${Date.now()}-${Math.random().toString(36).slice(2)}`,
	);
	cwd = join(
		tmpdir(),
		`maina-doctor-json-cwd-${Date.now()}-${Math.random().toString(36).slice(2)}`,
	);
	mkdirSync(home, { recursive: true });
	mkdirSync(cwd, { recursive: true });
	process.env.HOME = home;
});

afterEach(() => {
	rmSync(home, { recursive: true, force: true });
	rmSync(cwd, { recursive: true, force: true });
	if (savedHome === undefined) delete process.env.HOME;
	else process.env.HOME = savedHome;
});

describe("doctor JSON output", () => {
	test("mcpHealth.integrations is an array with scope + client fields", async () => {
		const result = await doctorAction({ cwd, home, json: true });
		expect(Array.isArray(result.mcpHealth.integrations)).toBe(true);
		expect(result.mcpHealth.integrations?.length ?? 0).toBeGreaterThan(0);
		for (const row of result.mcpHealth.integrations ?? []) {
			expect(typeof row.client).toBe("string");
			expect(["project", "global", "both", "missing"]).toContain(row.scope);
			if (row.scope === "missing") {
				expect(typeof row.fix).toBe("string");
			}
		}
	});

	test("reports the OpenCode adapter where OpenCode is installed (#664)", async () => {
		const none = await doctorAction({ cwd, home, json: true });
		expect(none.opencode).toBeNull();
		const dir = join(home, ".config", "opencode");
		mkdirSync(dir, { recursive: true });
		const missing = await doctorAction({ cwd, home, json: true });
		expect(missing.opencode).toMatchObject({ dir, gate: "missing" });
		expect(doctorPassed(missing)).toBe(missing.hostHealth.ok);
		mkdirSync(join(dir, "plugins"));
		writeFileSync(join(dir, "plugins", "maina.js"), "");
		const changed = await doctorAction({ cwd, home, json: true });
		expect(changed.opencode?.gate).toBe("changed");
		expect(doctorPassed(changed)).toBe(false);
	});
});
