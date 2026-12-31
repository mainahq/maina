/**
 * Lint results from the syntax guard count on changed lines only; code that
 * doesn't parse blocks wherever it is (#722).
 */

import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeProcess } from "../../ports/testing";
import { runPipeline } from "../pipeline";

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
	const run = Bun.spawnSync(
		[
			"git",
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.com",
			"-c",
			"core.hooksPath=/dev/null",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{ cwd },
	);
	expect(run.exitCode).toBe(0);
}

/** A repo whose committed `file` has an old problem on line 1; line 2 is new. */
function repo(file: string): string {
	const root = mkdtempSync(join(tmpdir(), "maina-722-"));
	dirs.push(root);
	git(root, "init", "-q", "-b", "main");
	writeFileSync(join(root, file), "old\n");
	// Without a Biome config its lint rules don't count at all (#721).
	writeFileSync(join(root, "biome.json"), "{}\n");
	git(root, "add", "-A");
	git(root, "commit", "-qm", "init");
	writeFileSync(join(root, file), "old\nnew\n");
	git(root, "add", "-A");
	return root;
}

const biome = (
	file: string,
	line: number,
	category = "lint/suspicious/noDoubleEquals",
) =>
	JSON.stringify({
		diagnostics: [
			{
				severity: "error",
				message: "problem",
				category,
				location: { path: file, start: { line, column: 1 } },
				advices: [],
			},
		],
	});

const ruff = (filename: string, row: number, code: string) =>
	JSON.stringify([
		{ code, message: "problem", filename, location: { row, column: 1 } },
	]);

function verify(
	root: string,
	file: string,
	stdout: string,
	diffOnly = true,
): ReturnType<typeof runPipeline> {
	return runPipeline({
		cwd: root,
		files: [file],
		baseBranch: "main",
		diffOnly,
		languages: [file.endsWith(".py") ? "python" : "typescript"],
		process: createFakeProcess((argv) => {
			const lints =
				argv.includes("--reporter=json") ||
				(argv[0] === "ruff" && argv[1] === "check");
			return {
				ok: true,
				value: {
					exitCode: lints ? 1 : 0,
					stdout: lints ? stdout : "",
					stderr: "",
				},
			};
		}),
	});
}

describe("syntax guard on changed lines (#722)", () => {
	test("an old lint error is hidden and counted, and the checks still run", async () => {
		const result = await verify(repo("a.ts"), "a.ts", biome("a.ts", 1));
		expect(result.syntaxPassed).toBe(true);
		expect(result.passed).toBe(true);
		expect(result.hiddenCount).toBeGreaterThanOrEqual(1);
		expect(result.tools.length).toBeGreaterThan(0);
	});

	test("a lint error on a changed line blocks", async () => {
		const result = await verify(repo("a.ts"), "a.ts", biome("a.ts", 2));
		expect(result.status).toBe("failed");
		expect(result.syntaxErrors).toEqual([
			{
				file: "a.ts",
				line: 2,
				column: 1,
				message: "problem",
				severity: "error",
			},
		]);
	});

	test("code that doesn't parse blocks from an unchanged line", async () => {
		const result = await verify(
			repo("a.ts"),
			"a.ts",
			biome("a.ts", 1, "parse"),
		);
		expect(result.syntaxPassed).toBe(false);
	});

	test("without the diff filter an old lint error blocks", async () => {
		const result = await verify(repo("a.ts"), "a.ts", biome("a.ts", 1), false);
		expect(result.syntaxPassed).toBe(false);
	});

	test("a lint error in an untracked file blocks", async () => {
		const root = repo("a.ts");
		writeFileSync(join(root, "b.ts"), "new\n");
		const result = await verify(root, "b.ts", biome("b.ts", 1));
		expect(result.syntaxPassed).toBe(false);
	});

	test("ruff's absolute paths are matched against the diff", async () => {
		const root = repo("a.py");
		const old = await verify(root, "a.py", ruff(join(root, "a.py"), 1, "F401"));
		expect(old.syntaxPassed).toBe(true);

		const fresh = await verify(
			root,
			"a.py",
			ruff(join(root, "a.py"), 2, "F401"),
		);
		expect(fresh.syntaxErrors?.[0]?.file).toBe("a.py");
	});

	test("a ruff path resolved through a symlinked root still blocks", async () => {
		const root = repo("a.py");
		const holder = mkdtempSync(join(tmpdir(), "maina-722-link-"));
		dirs.push(holder);
		mkdirSync(join(holder, "x"));
		const link = join(holder, "x", "repo");
		symlinkSync(root, link);
		const result = await verify(
			link,
			"a.py",
			ruff(join(root, "a.py"), 2, "F401"),
		);
		expect(result.syntaxErrors?.[0]?.file).toBe("a.py");
	});

	test("Python that doesn't parse blocks from an unchanged line", async () => {
		const root = repo("a.py");
		const result = await verify(
			root,
			"a.py",
			ruff(join(root, "a.py"), 1, "invalid-syntax"),
		);
		expect(result.syntaxPassed).toBe(false);
	});
});
