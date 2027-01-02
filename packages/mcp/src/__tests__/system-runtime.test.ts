/**
 * The system runtime works from an explicit root: its default root (the
 * `cwd` it is built with) is not a repository, so every call below proves
 * the tools never fall back to a working directory (FR-MCP-4).
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentSpendTask, parseManagedLayer } from "@mainahq/core";
import type { McpRuntime } from "../runtime";
import { guard, systemRuntime } from "../system-runtime";
import { call, connect, expectEnvelope } from "./fixtures";

describe("systemRuntime works from an explicit root, not the process cwd", () => {
	let repo: string;
	let elsewhere: string;
	let runtime: McpRuntime;

	beforeAll(() => {
		repo = mkdtempSync(join(tmpdir(), "maina-mcp-repo-"));
		elsewhere = mkdtempSync(join(tmpdir(), "maina-mcp-elsewhere-"));
		spawnSync("git", ["init", "-q"], { cwd: repo });
		const feature = join(repo, ".maina", "features", "001-demo");
		mkdirSync(feature, { recursive: true });
		writeFileSync(
			join(feature, "spec.md"),
			"# Feature: demo\n\n## Acceptance Criteria\n\n- [ ] It works\n",
		);
		writeFileSync(join(repo, "receipt.json"), '{"not":"a receipt"}');
		// The default root would be `elsewhere`, which is not a repository:
		// every call below must use the explicit root instead.
		runtime = systemRuntime({ cwd: elsewhere, env: {} });
	});

	afterAll(() => {
		rmSync(repo, { recursive: true, force: true });
		rmSync(elsewhere, { recursive: true, force: true });
	});

	test("status", async () => {
		const client = await connect(runtime);
		const result = await call(client, "status", { root: repo });
		expectEnvelope(result, "status", repo);
	});

	test("decide holds the user's policy to the org's managed one (#636)", async () => {
		const ask = {
			root: repo,
			type: "action.risk",
			state: { trusted: { actionClass: "deps.install" }, untrusted: {} },
			questions: [
				{ kind: "choice", id: "verdict", options: ["allow", "ask", "deny"] },
			],
		};
		const layer = parseManagedLayer({
			policy: {
				version: 1,
				action_classes: { "deps.install": { verdict: "deny" } },
			},
			version: 4,
			etag: `sha256:${"c".repeat(64)}`,
			signature: "signed",
			keyId: "key_policy_1",
			issuedAt: "2026-09-28T08:00:00.000Z",
			budgetDirectives: [],
			exceptions: [],
		});
		const answer = async (options: { managed?: () => typeof layer }) => {
			const client = await connect(
				systemRuntime({ cwd: elsewhere, env: {}, ...options }),
			);
			const result = await call(client, "decide", ask);
			return JSON.stringify(result.structuredContent?.data);
		};
		expect(await answer({ managed: () => layer })).toContain('"deny"');
		expect(await answer({})).not.toBe(await answer({ managed: () => layer }));
	});

	test("spec_check", async () => {
		const client = await connect(runtime);
		const result = await call(client, "spec_check", {
			root: repo,
			paths: [".maina/features/001-demo"],
		});
		expectEnvelope(result, "spec_check", repo);
		const data = result.structuredContent?.data as {
			reports: Array<{ path: string }>;
		};
		expect(data.reports[0]?.path).toBe(".maina/features/001-demo");
	});

	test("receipt", async () => {
		const client = await connect(runtime);
		const result = await call(client, "receipt", {
			root: repo,
			paths: ["receipt.json"],
		});
		expectEnvelope(result, "receipt", repo);
		const data = result.structuredContent?.data as {
			receipts: Array<{ verified: boolean; code?: string }>;
		};
		expect(data.receipts[0]?.verified).toBe(false);
	});

	test("verify with an empty file list is skipped, never passed (#328)", async () => {
		const client = await connect(runtime);
		const result = await call(client, "verify", { root: repo, files: [] });
		expectEnvelope(result, "verify", repo);
		expect(result.structuredContent?.data).toMatchObject({
			status: "skipped",
			passed: false,
			scope: { kind: "files", files: [] },
			tools: [],
		});
	});

	test("an omitted root with a non-repo default is a structured error", async () => {
		const client = await connect(runtime);
		const result = await call(client, "status", {});
		expect(result.isError).toBe(true);
		expect(result.structuredContent?.error?.kind).toBe("no_root");
	});
});

// #463: the MCP server is one long-lived process, so the per-task budget
// cap must see one tool call's spend, not the whole session's.
describe("each capability call is its own spend task", () => {
	test("calls get distinct task ids, none of them the process's", async () => {
		const outside = currentSpendTask();
		const seen: string[] = [];
		const record = async () => {
			seen.push(currentSpendTask());
			await Promise.resolve();
			seen.push(currentSpendTask());
			return { ok: true as const, value: undefined };
		};
		await guard(record);
		await guard(record);
		expect(seen[0]).toBe(seen[1]);
		expect(seen[2]).toBe(seen[3]);
		expect(seen[0]).not.toBe(seen[2]);
		expect(seen).not.toContain(outside);
	});
});
