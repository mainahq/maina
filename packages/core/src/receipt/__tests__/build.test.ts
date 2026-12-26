import { describe, expect, test } from "bun:test";
import { createFakeEnv, createFakeGit } from "../../ports/testing";
import type { Finding } from "../../verify/diff-filter";
import type { PipelineResult } from "../../verify/pipeline";
import { buildReceipt, receiptSummary } from "../build";
import { renderReceiptHtml } from "../render";
import { verifyReceipt } from "../verify";

function stubPipeline(overrides: Partial<PipelineResult> = {}): PipelineResult {
	return {
		status: "passed",
		passed: true,
		scope: { kind: "working-tree", files: ["src/foo.ts"] },
		syntaxPassed: true,
		tools: [
			{
				tool: "builtin",
				findings: [],
				skipped: false,
				duration: 100,
			},
			{
				tool: "slop",
				findings: [],
				skipped: false,
				duration: 50,
			},
			{
				tool: "typecheck",
				findings: [],
				skipped: false,
				duration: 200,
			},
		],
		findings: [],
		hiddenCount: 0,
		detectedTools: [],
		duration: 350,
		cacheHits: 0,
		cacheMisses: 0,
		...overrides,
	};
}

describe("buildReceipt", () => {
	test("maps pipeline tools into v1 Check shape", async () => {
		const result = await buildReceipt({
			prTitle: "test PR",
			pipeline: stubPipeline(),
			constitutionHash: "a".repeat(64),
			promptsHash: "b".repeat(64),
			cwd: process.cwd(),
			env: createFakeEnv(),
		});
		expect(result.ok).toBe(true);
		if (!result.ok) return;

		// builtin → biome, slop → slop; typecheck dropped (not in v1 enum)
		expect(result.data.checks).toHaveLength(2);
		expect(result.data.checks.map((c) => c.tool).sort()).toEqual([
			"biome",
			"slop",
		]);
	});

	test("produces a receipt that round-trips through verifyReceipt", async () => {
		const result = await buildReceipt({
			prTitle: "round-trip PR",
			pipeline: stubPipeline(),
			constitutionHash: "a".repeat(64),
			promptsHash: "b".repeat(64),
			cwd: process.cwd(),
			env: createFakeEnv(),
		});
		expect(result.ok).toBe(true);
		if (!result.ok) return;

		const verified = verifyReceipt(result.data);
		expect(verified.ok).toBe(true);
	});

	test("retries cap forces partial status (C3)", async () => {
		const result = await buildReceipt({
			prTitle: "capped PR",
			pipeline: stubPipeline(),
			constitutionHash: "a".repeat(64),
			promptsHash: "b".repeat(64),
			cwd: process.cwd(),
			env: createFakeEnv(),
			retries: 3,
		});
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.data.status).toBe("partial");
		expect(result.data.retries).toBe(3);
	});

	test("failed tool findings mark the check failed", async () => {
		const finding: Finding = {
			tool: "semgrep",
			file: "src/a.ts",
			line: 10,
			message: "dangerous pattern",
			severity: "error",
		};
		const pipeline = stubPipeline({
			passed: false,
			tools: [
				{
					tool: "semgrep",
					findings: [finding],
					skipped: false,
					duration: 100,
				},
			],
			findings: [finding],
		});
		const result = await buildReceipt({
			prTitle: "failing PR",
			pipeline,
			constitutionHash: "a".repeat(64),
			promptsHash: "b".repeat(64),
			cwd: process.cwd(),
			env: createFakeEnv(),
		});
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.data.checks[0]?.status).toBe("failed");
		expect(result.data.status).toBe("failed");
	});

	describe("only the change's findings (#729)", () => {
		const ROOT = "/Users/someone/repo";
		const finding = (tool: string, file: string, line: number): Finding => ({
			tool,
			file,
			line,
			message: `${tool} problem in ${file}`,
			severity: "error",
		});
		const report = (tool: string, findings: Finding[]) => ({
			tool,
			findings,
			skipped: false,
			duration: 1,
		});
		const receiptFor = async (pipeline: PipelineResult) => {
			const result = await buildReceipt({
				prTitle: "scoped PR",
				pipeline,
				constitutionHash: "a".repeat(64),
				promptsHash: "b".repeat(64),
				cwd: ROOT,
				env: createFakeEnv(),
				git: createFakeGit(),
			});
			if (!result.ok) throw new Error(result.message);
			return result.data;
		};

		test("a failed receipt leaves out findings the diff filter hid", async () => {
			const shown = finding("typecheck", "src/a.ts", 1);
			const receipt = await receiptFor(
				stubPipeline({
					status: "failed",
					passed: false,
					tools: [
						report("typecheck", [shown, finding("typecheck", "src/b.ts", 9)]),
						report("wiki-lint", [
							finding("wiki-lint", `${ROOT}/src/old.ts`, 0),
						]),
					],
					findings: [shown],
					hiddenCount: 2,
				}),
			);
			expect(receipt.status).toBe("failed");
			expect(receipt.checks.flatMap((c) => c.findings)).toEqual([
				{
					severity: "error",
					file: "src/a.ts",
					line: 1,
					message: "typecheck: typecheck problem in src/a.ts",
				},
			]);
		});

		test("an old error off the changed lines does not fail its check", async () => {
			const receipt = await receiptFor(
				stubPipeline({
					tools: [report("semgrep", [finding("semgrep", "src/old.ts", 4)])],
					hiddenCount: 1,
				}),
			);
			expect(receipt.status).toBe("passed");
			expect(receipt.checks[0]?.status).toBe("passed");
			expect(receipt.checks[0]?.findings).toEqual([]);
		});

		test("paths under the repo root are written relative to it", async () => {
			const semgrep = finding("semgrep", `${ROOT}/src/a.ts`, 1);
			const mapped = await receiptFor(
				stubPipeline({
					status: "failed",
					passed: false,
					tools: [report("semgrep", [semgrep])],
					findings: [semgrep],
				}),
			);
			const wiki = finding("wiki-lint", `${ROOT}/src/a.ts`, 0);
			const internal = await receiptFor(
				stubPipeline({
					status: "failed",
					passed: false,
					tools: [report("wiki-lint", [wiki])],
					findings: [wiki],
				}),
			);
			const syntax = await receiptFor(
				stubPipeline({
					status: "failed",
					passed: false,
					syntaxPassed: false,
					syntaxErrors: [
						{
							file: `${ROOT}/src/a.ts`,
							line: 1,
							column: 1,
							message: "Unexpected token",
							severity: "error",
						},
					],
					tools: [],
				}),
			);
			for (const receipt of [mapped, internal, syntax]) {
				expect(receipt.checks.flatMap((c) => c.findings)[0]?.file).toBe(
					"src/a.ts",
				);
				expect(JSON.stringify(receipt)).not.toContain(ROOT);
			}
		});
	});

	test("skipped tools produce a skipped check", async () => {
		const pipeline = stubPipeline({
			tools: [
				{
					tool: "stryker",
					findings: [],
					skipped: true,
					duration: 0,
				},
			],
		});
		const result = await buildReceipt({
			prTitle: "skipped PR",
			pipeline,
			constitutionHash: "a".repeat(64),
			promptsHash: "b".repeat(64),
			cwd: process.cwd(),
			env: createFakeEnv(),
		});
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.data.checks[0]?.status).toBe("skipped");
	});
});

describe("receiptSummary (#591)", () => {
	async function built(overrides: Partial<PipelineResult> = {}) {
		const result = await buildReceipt({
			prTitle: "fix /Users/alice/acme/src/pay.ts and clean build",
			pipeline: stubPipeline(overrides),
			constitutionHash: "a".repeat(64),
			promptsHash: "b".repeat(64),
			cwd: process.cwd(),
			env: createFakeEnv(),
		});
		if (!result.ok) throw new Error(result.message);
		return result.data;
	}

	test("is the receipt's hash and whether it passed, nothing else", async () => {
		const receipt = await built();
		expect(receiptSummary(receipt)).toEqual({
			receiptHash: `sha256:${receipt.hash}`,
			passed: true,
		});
	});

	test("a receipt that did not pass says so", async () => {
		const receipt = await built({ passed: false, status: "failed" });
		expect(receipt.status).not.toBe("passed");
		expect(receiptSummary(receipt).passed).toBe(false);
	});
});

describe("renderReceiptHtml", () => {
	test("renders valid HTML that contains the affirmative framing", async () => {
		const result = await buildReceipt({
			prTitle: "render PR",
			pipeline: stubPipeline(),
			constitutionHash: "a".repeat(64),
			promptsHash: "b".repeat(64),
			cwd: process.cwd(),
			env: createFakeEnv(),
		});
		if (!result.ok) throw new Error("build failed");
		const html = renderReceiptHtml(result.data);

		expect(html).toContain("<!DOCTYPE html>");
		expect(html).toContain("render PR");
		expect(html).toMatch(/passed \d+ of \d+ checks/);
		// C2 — never "0 findings" / "no issues" framing
		expect(html).not.toMatch(/\b(0 findings?|no issues? found)\b/);
	});

	test("escapes user-controlled strings", async () => {
		const result = await buildReceipt({
			prTitle: "<script>alert('xss')</script>",
			pipeline: stubPipeline(),
			constitutionHash: "a".repeat(64),
			promptsHash: "b".repeat(64),
			cwd: process.cwd(),
			env: createFakeEnv(),
		});
		if (!result.ok) throw new Error("build failed");
		const html = renderReceiptHtml(result.data);
		expect(html).not.toContain("<script>alert");
		expect(html).toContain("&lt;script&gt;");
	});

	test("includes a footer backlink to the receipts index", async () => {
		const result = await buildReceipt({
			prTitle: "linked PR",
			pipeline: stubPipeline(),
			constitutionHash: "a".repeat(64),
			promptsHash: "b".repeat(64),
			cwd: process.cwd(),
			env: createFakeEnv(),
		});
		if (!result.ok) throw new Error("build failed");
		const html = renderReceiptHtml(result.data);
		// Per-receipt URLs are at /receipts/<hash>/, so "../" lands on the
		// listing page. Avoids dead-end navigation when users land on a
		// receipt link directly.
		expect(html).toMatch(/<a href="\.\.\/"[^>]*>[^<]*receipts[^<]*<\/a>/i);
	});

	test("shows a retry badge when retries > 0", async () => {
		const result = await buildReceipt({
			prTitle: "retried PR",
			pipeline: stubPipeline(),
			constitutionHash: "a".repeat(64),
			promptsHash: "b".repeat(64),
			cwd: process.cwd(),
			env: createFakeEnv(),
			retries: 2,
		});
		if (!result.ok) throw new Error("build failed");
		const html = renderReceiptHtml(result.data);
		expect(html).toContain("retried 2 times");
	});
});
