import {
	afterEach,
	describe,
	expect,
	setDefaultTimeout,
	spyOn,
	test,
} from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { comprehensiveReview, type ToolReport } from "@mainahq/core";
import { type ReviewDeps, reviewAction, reviewCommand } from "../review";

setDefaultTimeout(30_000);

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) {
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {
			// best effort on Windows temp locks
		}
	}
});

function git(cwd: string, ...args: string[]): string {
	const res = Bun.spawnSync(
		[
			"git",
			"-c",
			"user.name=tester",
			"-c",
			"user.email=tester@example.com",
			"-c",
			"core.hooksPath=/dev/null",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{ cwd },
	);
	expect(res.exitCode, `git ${args.join(" ")}: ${res.stderr.toString()}`).toBe(
		0,
	);
	return res.stdout.toString().trim();
}

function initRepo(): string {
	const dir = mkdtempSync(join(tmpdir(), "maina-review-test-"));
	dirs.push(dir);
	git(dir, "init", "-q", "-b", "main");
	return dir;
}

const CLEAN_DIFF = [
	"diff --git a/src/hello.ts b/src/hello.ts",
	"--- a/src/hello.ts",
	"+++ b/src/hello.ts",
	"@@ -0,0 +1,1 @@",
	'+export const greeting = "hello";',
].join("\n");

function tool(name: string, skipped: boolean): ToolReport {
	return {
		tool: name,
		skipped,
		findings: [],
		duration: 1,
	};
}

function makeDeps(
	status: "passed" | "failed" | "skipped",
	overrides: {
		tools?: ToolReport[];
		findings?: Array<{
			file: string;
			line: number;
			column?: number;
			severity: "error" | "warning" | "info";
			tool: string;
			message: string;
		}>;
		syntaxPassed?: boolean;
		syntaxErrors?: Array<{
			file: string;
			line: number;
			column: number;
			message: string;
			severity: "error" | "warning";
		}>;
	} = {},
): ReviewDeps {
	return {
		refExists: async () => true,
		getDiff: async () => CLEAN_DIFF,
		getChangedFiles: async () => ["src/hello.ts"],
		comprehensiveReview,
		runPipeline: async () => ({
			status,
			passed: status === "passed",
			scope: { kind: "files", files: ["src/hello.ts"] },
			syntaxPassed: overrides.syntaxPassed ?? true,
			...(overrides.syntaxErrors
				? { syntaxErrors: overrides.syntaxErrors }
				: {}),
			tools: overrides.tools ?? [],
			findings: overrides.findings ?? [],
			hiddenCount: 0,
			detectedTools: [],
			duration: 5,
			cacheHits: 0,
			cacheMisses: 0,
		}),
	};
}

describe("reviewAction verify pipeline wiring (#735)", () => {
	test("reaches READY when non-skipped semgrep or ai-review ran cleanly", async () => {
		for (const tools of [
			[tool("biome", false), tool("semgrep", false), tool("ai-review", true)],
			[tool("biome", false), tool("semgrep", true), tool("ai-review", false)],
		]) {
			const res = await reviewAction(
				{ cwd: "/repo" },
				makeDeps("passed", { tools, findings: [] }),
			);
			expect(res.reviewed).toBe(true);
			expect(res.result?.verdict).toBe("ready");
		}
	});

	test("stays INCOMPLETE when biome passes but semgrep and ai-review are skipped or absent", async () => {
		for (const [status, tools] of [
			[
				"passed",
				[tool("biome", false), tool("semgrep", true), tool("ai-review", true)],
			],
			["skipped", [tool("ruff", true)]],
		] as const) {
			const res = await reviewAction(
				{ cwd: "/repo" },
				makeDeps(status, { tools: [...tools], findings: [] }),
			);
			expect(res.reviewed).toBe(true);
			expect(res.result?.verdict).toBe("incomplete");
			expect(res.result?.verdictReason).toContain("semgrep");
			expect(res.result?.verdictReason).not.toContain("maina verify");
		}
	});

	test("marks NOT READY when verify pipeline finds errors or syntax fails even with scanners skipped", async () => {
		const syntaxFail = await reviewAction(
			{ cwd: "/repo" },
			makeDeps("failed", {
				syntaxPassed: false,
				syntaxErrors: [
					{
						file: "src/hello.ts",
						line: 1,
						column: 1,
						message: "Unexpected token",
						severity: "error",
					},
				],
			}),
		);
		expect(syntaxFail.result?.verdict).toBe("not-ready");

		const lintFail = await reviewAction(
			{ cwd: "/repo" },
			makeDeps("failed", {
				tools: [tool("biome", false), tool("semgrep", true)],
				findings: [
					{
						file: "src/hello.ts",
						line: 1,
						severity: "error",
						tool: "biome",
						message: "Unsafe call",
					},
				],
			}),
		);
		expect(lintFail.result?.verdict).toBe("not-ready");
	});
});

describe("reviewAction missing base handling", () => {
	test("returns error naming missing base when ref does not exist", async () => {
		let diffCalled = false;
		const res = await reviewAction(
			{ base: "nosuchbranch", cwd: "/repo" },
			{
				...makeDeps("passed"),
				refExists: async () => false,
				getDiff: async () => {
					diffCalled = true;
					return "";
				},
			},
		);
		expect(diffCalled).toBe(false);
		expect(res.reviewed).toBe(false);
		expect(res.error).toContain("nosuchbranch");
	});

	test("keeps empty-diff behavior without error when base exists and diff is empty", async () => {
		const res = await reviewAction(
			{ base: "main", cwd: "/repo" },
			{
				...makeDeps("passed"),
				refExists: async () => true,
				getDiff: async () => "",
			},
		);
		expect(res.reviewed).toBe(false);
		expect(res.error).toBeUndefined();
		expect(res.reason).toBe("No changes to review");
	});

	test("fails with error in real single-commit repo for default HEAD~1 or missing --base, while passing valid empty base", async () => {
		const repo = initRepo();
		writeFileSync(join(repo, "app.ts"), "export const x = 1;\n");
		git(repo, "add", "app.ts");
		git(repo, "commit", "-qm", "initial");

		// Default base HEAD~1 does not exist on a single-commit repo
		const missingDefault = await reviewAction({ cwd: repo });
		expect(missingDefault.reviewed).toBe(false);
		expect(missingDefault.error).toContain("HEAD~1");

		// Explicit missing base ref
		const missingBranch = await reviewAction({
			base: "nosuchbranch",
			cwd: repo,
		});
		expect(missingBranch.reviewed).toBe(false);
		expect(missingBranch.error).toContain("nosuchbranch");

		// Existing base ref with no changes returns clean no-changes reason
		const validEmpty = await reviewAction({ base: "main", cwd: repo });
		expect(validEmpty.reviewed).toBe(false);
		expect(validEmpty.error).toBeUndefined();
		expect(validEmpty.reason).toBe("No changes to review");
	});

	test("supports two-dot and three-dot ranges when both ends exist and rejects missing ends", async () => {
		const repo = initRepo();
		writeFileSync(join(repo, "app.ts"), "export const x = 1;\n");
		git(repo, "add", "app.ts");
		git(repo, "commit", "-qm", "base");
		git(repo, "tag", "v1.0.0");
		git(repo, "checkout", "-qb", "feature");
		writeFileSync(join(repo, "app.ts"), "export const x = 2;\n");
		git(repo, "add", "app.ts");
		git(repo, "commit", "-qm", "feature change");
		git(repo, "tag", "v2.0.0");

		const core = await import("@mainahq/core");
		const realGitDeps: ReviewDeps = {
			...makeDeps("passed"),
			refExists: (ref, dir) => core.refExists(ref, dir),
			hasMergeBase: (left, right, dir) => core.hasMergeBase(left, right, dir),
			getDiff: (r1, r2, dir) => core.getDiff(r1, r2, dir),
			getChangedFiles: (since, dir) => core.getChangedFiles(since, dir),
		};

		for (const base of ["main..feature", "main...feature", "v1.0.0..v2.0.0"]) {
			const res = await reviewAction({ base, cwd: repo }, realGitDeps);
			expect(res.reviewed, base).toBe(true);
			expect(res.error, base).toBeUndefined();
		}

		for (const base of ["nosuch..feature", "main..nosuch", "a..b..c", ".."]) {
			const res = await reviewAction({ base, cwd: repo }, realGitDeps);
			expect(res.reviewed, base).toBe(false);
			expect(res.error, base).toContain(base);
		}
	});

	test("fails with exit code 3 when a three-dot range has no shared commit in shallow clone", async () => {
		const upstream = initRepo();
		writeFileSync(join(upstream, "app.ts"), "export const x = 1;\n");
		git(upstream, "add", "app.ts");
		git(upstream, "commit", "-qm", "base");
		git(upstream, "checkout", "-qb", "feature");
		writeFileSync(join(upstream, "app.ts"), "export const x = 2;\n");
		git(upstream, "add", "app.ts");
		git(upstream, "commit", "-qm", "feature commit");

		const shallow = mkdtempSync(join(tmpdir(), "maina-review-shallow-"));
		dirs.push(shallow);
		const url = pathToFileURL(upstream).href;
		git(
			shallow,
			"-c",
			"protocol.file.allow=always",
			"clone",
			"--depth",
			"1",
			"--branch",
			"feature",
			url,
			".",
		);
		git(
			shallow,
			"-c",
			"protocol.file.allow=always",
			"fetch",
			"--depth",
			"1",
			"origin",
			"main:refs/remotes/origin/main",
		);

		const actionRes = await reviewAction({
			base: "origin/main...HEAD",
			cwd: shallow,
		});
		expect(actionRes.reviewed).toBe(false);
		expect(actionRes.error).toContain("no shared commit");
		expect(actionRes.error).toContain("fetch");

		const origCwd = process.cwd();
		const origExitCode = process.exitCode;
		const chunks: string[] = [];
		const writeSpy = spyOn(process.stdout, "write").mockImplementation(((
			chunk: string | Uint8Array,
		) => {
			chunks.push(typeof chunk === "string" ? chunk : chunk.toString());
			return true;
		}) as typeof process.stdout.write);

		try {
			process.chdir(shallow);
			await reviewCommand().parseAsync(
				["--base", "origin/main...HEAD", "--json"],
				{ from: "user" },
			);
			expect(process.exitCode).toBe(3);
			const payload = JSON.parse(chunks.join("")) as {
				passed: boolean;
				error?: string;
			};
			expect(payload.passed).toBe(false);
			expect(payload.error).toContain("no shared commit");
		} finally {
			writeSpy.mockRestore();
			process.exitCode = origExitCode ?? 0;
			process.chdir(origCwd);
		}
	});

	test("reviewCommand --json outputs passed:false and non-zero exit when base does not exist", async () => {
		const repo = initRepo();
		writeFileSync(join(repo, "app.ts"), "export const ok = true;\n");
		git(repo, "add", "app.ts");
		git(repo, "commit", "-qm", "init");

		const origCwd = process.cwd();
		const origExitCode = process.exitCode;
		const chunks: string[] = [];
		const writeSpy = spyOn(process.stdout, "write").mockImplementation(((
			chunk: string | Uint8Array,
		) => {
			chunks.push(typeof chunk === "string" ? chunk : chunk.toString());
			return true;
		}) as typeof process.stdout.write);

		try {
			process.chdir(repo);
			await reviewCommand().parseAsync(["--base", "nosuchbranch", "--json"], {
				from: "user",
			});
			expect(process.exitCode).toBe(3);
			const payload = JSON.parse(chunks.join("")) as {
				passed: boolean;
				error?: string;
				stage1: unknown;
				stage2: unknown;
				findings: unknown[];
			};
			expect(payload.passed).toBe(false);
			expect(payload.error).toContain("nosuchbranch");
			expect(payload.stage1).toBeNull();
			expect(payload.stage2).toBeNull();
			expect(payload.findings).toEqual([]);
		} finally {
			writeSpy.mockRestore();
			process.exitCode = origExitCode ?? 0;
			process.chdir(origCwd);
		}
	});
});
