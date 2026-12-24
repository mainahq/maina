/**
 * Issue #420: the built-in type checker spawns through an injected
 * `ProcessPort`, so it can be exercised without a real `tsc` binary.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeProcess, type FakeProcess } from "../../ports/testing";
import { runTypecheck } from "../typecheck";

describe("runTypecheck over an injected ProcessPort", () => {
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "maina-typecheck-port-"));
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	test("per-project tsc runs through the port with NO_COLOR on the env", async () => {
		mkdirSync(join(root, "packages", "a"), { recursive: true });
		writeFileSync(join(root, "packages", "a", "tsconfig.json"), "{}");
		const proc = createFakeProcess({
			"tsc -p . --noEmit --pretty false": {
				exitCode: 2,
				stdout: "src/x.ts(3,5): error TS2322: bad type",
			},
		});

		const result = await runTypecheck(["packages/a/src/x.ts"], root, {
			env: { PATH: "/bin" },
			process: proc,
		});

		expect(result.skipped).toBe(false);
		expect(result.findings).toEqual([
			{
				tool: "tsc",
				file: "packages/a/src/x.ts",
				line: 3,
				column: 5,
				message: "TS2322: bad type",
				severity: "error",
				ruleId: "TS2322",
			},
		]);
		expect(proc.calls()).toEqual([
			{
				argv: ["tsc", "-p", ".", "--noEmit", "--pretty", "false"],
				options: {
					cwd: join(root, "packages", "a"),
					env: { PATH: "/bin", NO_COLOR: "1" },
				},
			},
		]);
	});

	test("a checker that cannot spawn marks the run skipped", async () => {
		writeFileSync(join(root, "tsconfig.json"), "{}");
		const result = await runTypecheck(["src/a.ts"], root, {
			process: createFakeProcess(),
		});
		expect(result.skipped).toBe(true);
		expect(result.findings).toEqual([]);
	});

	test("Go, Rust, C# and Java turn a non-zero exit into one finding", async () => {
		const proc = createFakeProcess({
			"go vet ./...": { exitCode: 1, stderr: "./a.go:3:2: nope\nmore" },
		});
		const result = await runTypecheck(["a.go"], root, {
			language: "go",
			process: proc,
		});
		expect(result.skipped).toBe(false);
		expect(result.findings).toEqual([
			{
				tool: "go-vet",
				file: "a.go",
				line: 1,
				message: "./a.go:3:2: nope",
				severity: "error",
			},
		]);
		expect(proc.calls()[0]?.options).toEqual({ cwd: root });
	});

	describe("mypy (#723)", () => {
		const MYPY =
			"mypy --no-color-output --no-error-summary --no-pretty --hide-error-context --show-column-numbers --show-error-codes --hide-absolute-path --";
		const python = (files: string[], proc: FakeProcess) =>
			runTypecheck(files, root, { language: "python", process: proc });

		beforeEach(() => {
			for (const f of ["one.py", "two.py", "stub.pyi", "notes.md"])
				writeFileSync(join(root, f), "");
		});

		test("checks the Python files in scope, and only those still on disk", async () => {
			const proc = createFakeProcess({ [`${MYPY} one.py stub.pyi`]: {} });
			const result = await python(
				["one.py", "notes.md", "stub.pyi", "deleted.py"],
				proc,
			);
			expect(result.skipped).toBe(false);
			expect(result.findings).toEqual([]);
			expect(proc.calls()).toHaveLength(1);
		});

		test("reports each error at mypy's own file and line", async () => {
			const proc = createFakeProcess({
				[`${MYPY} one.py two.py`]: {
					exitCode: 1,
					stdout: [
						'two.py:4:3: error: Argument 1 to "f" has incompatible type "str"; expected "int"  [arg-type]',
						"two.py:4:3: note: a hint",
						'one.py:2: error: Name "x" is not defined  [name-defined]',
					].join("\n"),
				},
			});
			const result = await python(["one.py", "two.py"], proc);
			expect(result.skipped).toBe(false);
			expect(result.findings).toEqual([
				{
					tool: "mypy",
					file: "two.py",
					line: 4,
					column: 3,
					message:
						'Argument 1 to "f" has incompatible type "str"; expected "int"',
					severity: "error",
					ruleId: "arg-type",
				},
				{
					tool: "mypy",
					file: "one.py",
					line: 2,
					message: 'Name "x" is not defined',
					severity: "error",
					ruleId: "name-defined",
				},
			]);
		});

		test("a run that failed without checking anything is skipped, not a finding", async () => {
			for (const stderr of [
				"usage: mypy [-h] [-v] [-V] [more options; see below]\nmypy: error: Missing target module, package, files, or command.",
				'b/m.py: error: Duplicate module named "m" (also at "a/m.py")',
			]) {
				const proc = createFakeProcess({
					[`${MYPY} one.py`]: { exitCode: 2, stderr },
				});
				const result = await python(["one.py"], proc);
				expect(result.skipped).toBe(true);
				expect(result.findings).toEqual([]);
				expect(result.notice).toContain("mypy could not check");
				expect(result.notice).toContain(
					stderr.startsWith("usage") ? "Missing target" : "Duplicate module",
				);
			}
		});

		test("does not start mypy when no Python file is in scope", async () => {
			const proc = createFakeProcess();
			const result = await python(["notes.md"], proc);
			expect(result.skipped).toBe(true);
			expect(proc.calls()).toEqual([]);
		});
	});
});
