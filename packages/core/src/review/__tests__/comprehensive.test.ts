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

	test("reports incomplete when pipelineFindings are empty without semgrep or AI, and ready when securityChecked", () => {
		const diff = [
			"diff --git a/src/hello.ts b/src/hello.ts",
			"--- a/src/hello.ts",
			"+++ b/src/hello.ts",
			"@@ -0,0 +1,1 @@",
			'+export const greeting = "hello";',
		].join("\n");

		const incomplete = comprehensiveReview({
			diff,
			files: ["/repo/src/hello.ts"],
			repoRoot: "/repo",
			pipelineFindings: [],
		});
		expect(incomplete.verdict).toBe("incomplete");
		expect(incomplete.verdictReason).toContain("semgrep");
		expect(incomplete.verdictReason).not.toContain("maina verify");

		const ready = comprehensiveReview({
			diff,
			files: ["/repo/src/hello.ts"],
			repoRoot: "/repo",
			securityChecked: true,
		});
		expect(ready.verdict).toBe("ready");
		expect(ready.strengths).toEqual([]);
	});

	test("skips parameterized tagged templates and non-SQL prose while still flagging raw uppercase SQL", () => {
		const diff = [
			"diff --git a/src/queries.ts b/src/queries.ts",
			"--- a/src/queries.ts",
			"+++ b/src/queries.ts",
			"@@ -0,0 +1,4 @@",
			`+export const tagged = sql\`SELECT * FROM users WHERE id = \${id}\`;`,
			`+export const prismaTagged = await prisma.$queryRaw\`SELECT * FROM users WHERE id = \${id}\`;`,
			`+export const prose = \`Select a file from \${folder}\`;`,
			'+export const safeConcat = "Select a file from " + folder;',
		].join("\n");

		const safeResult = comprehensiveReview({
			diff,
			files: ["/repo/src/queries.ts"],
			repoRoot: "/repo",
			securityChecked: true,
		});

		expect(safeResult.verdict).toBe("ready");
		expect(
			safeResult.findings.some((f) => f.issue.includes("SQL injection")),
		).toBe(false);

		const unsafeDiff = [
			"diff --git a/src/unsafe.ts b/src/unsafe.ts",
			"--- a/src/unsafe.ts",
			"+++ b/src/unsafe.ts",
			"@@ -0,0 +1,3 @@",
			`+export const unsafe = \`DELETE FROM users WHERE id = \${id}\`;`,
			'+export const concat = "INSERT INTO audit VALUES (" + entry;',
			`+export const quotedSql = "SELECT * FROM users WHERE id = '" + id + "'";`,
		].join("\n");

		const unsafeResult = comprehensiveReview({
			diff: unsafeDiff,
			files: ["/repo/src/unsafe.ts"],
			repoRoot: "/repo",
			securityChecked: true,
		});

		expect(unsafeResult.verdict).toBe("with-fixes");
		expect(
			unsafeResult.findings.filter((f) => f.issue.includes("SQL injection"))
				.length,
		).toBe(3);
	});
});
