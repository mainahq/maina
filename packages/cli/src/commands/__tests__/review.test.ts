import { describe, expect, test } from "bun:test";
import { comprehensiveReview, type ToolReport } from "@mainahq/core";
import { type ReviewDeps, reviewAction } from "../review";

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
