import { describe, expect, test } from "bun:test";
import { comprehensiveReview } from "@mainahq/core";
import { type ReviewDeps, reviewAction } from "../review";

const CLEAN_DIFF = [
	"diff --git a/src/hello.ts b/src/hello.ts",
	"--- a/src/hello.ts",
	"+++ b/src/hello.ts",
	"@@ -0,0 +1,1 @@",
	'+export const greeting = "hello";',
].join("\n");

function makeDeps(
	status: "passed" | "failed" | "skipped",
	overrides: {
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
			tools: [],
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
	test("reaches READY on clean changes when verify pipeline passes", async () => {
		const res = await reviewAction(
			{ cwd: "/repo" },
			makeDeps("passed", { findings: [] }),
		);
		expect(res.reviewed).toBe(true);
		expect(res.result?.verdict).toBe("ready");
	});

	test("marks NOT READY when verify pipeline finds errors or syntax fails", async () => {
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
				findings: [
					{
						file: "src/hello.ts",
						line: 1,
						severity: "error",
						tool: "semgrep",
						message: "Unsafe call",
					},
				],
			}),
		);
		expect(lintFail.result?.verdict).toBe("not-ready");
	});

	test("stays INCOMPLETE when verify pipeline skips without findings", async () => {
		const res = await reviewAction(
			{ cwd: "/repo" },
			makeDeps("skipped", { findings: [] }),
		);
		expect(res.reviewed).toBe(true);
		expect(res.result?.verdict).toBe("incomplete");
	});
});
