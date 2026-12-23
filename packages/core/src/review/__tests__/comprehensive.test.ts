import { describe, expect, test } from "bun:test";
import { comprehensiveReview } from "../comprehensive";

describe("comprehensiveReview (#713)", () => {
	test("catches hardcoded API keys and SQL string interpolation instead of reporting READY", () => {
		const diff = [
			"diff --git a/src/db.ts b/src/db.ts",
			"--- a/src/db.ts",
			"+++ b/src/db.ts",
			"@@ -0,0 +1,3 @@",
			'+const API_KEY = "sk-live-secretvalue123456";',
			`+export function findUser(id: string) { return \`SELECT * FROM users WHERE id = '\${id}'\`; }`,
		].join("\n");

		const result = comprehensiveReview({
			diff,
			files: ["/repo/src/db.ts"],
			repoRoot: "/repo",
		});

		expect(result.verdict).toBe("not-ready");
		expect(
			result.findings.some(
				(f) => f.category === "security" && f.severity === "critical",
			),
		).toBe(true);
		expect(
			result.findings.some(
				(f) =>
					f.category === "security" &&
					f.severity === "important" &&
					f.issue.includes("SQL injection"),
			),
		).toBe(true);
	});

	test("drops default architecture praise on clean single-package diffs and reports incomplete when no AI or security scan ran", () => {
		const diff = [
			"diff --git a/src/hello.ts b/src/hello.ts",
			"--- a/src/hello.ts",
			"+++ b/src/hello.ts",
			"@@ -0,0 +1,1 @@",
			'+export const greeting = "hello";',
		].join("\n");

		const result = comprehensiveReview({
			diff,
			files: ["/repo/src/hello.ts"],
			repoRoot: "/repo",
		});

		expect(result.strengths).toEqual([]);
		expect(result.verdict).toBe("incomplete");
		expect(result.verdictReason).toContain("Only fixed pattern checks ran");
	});

	test("reports ready when AI or security checks ran with no critical or important findings", () => {
		const diff = [
			"diff --git a/src/hello.ts b/src/hello.ts",
			"--- a/src/hello.ts",
			"+++ b/src/hello.ts",
			"@@ -0,0 +1,1 @@",
			'+export const greeting = "hello";',
		].join("\n");

		const result = comprehensiveReview({
			diff,
			files: ["/repo/src/hello.ts"],
			repoRoot: "/repo",
			pipelineFindings: [],
		});

		expect(result.verdict).toBe("ready");
		expect(result.strengths).toEqual([]);
	});
});
