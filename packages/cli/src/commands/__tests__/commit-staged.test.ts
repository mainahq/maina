import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProcessPort, runPipeline } from "@mainahq/core";
import { prepareStagedWorkspace } from "../staged-workspace";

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
	const dir = mkdtempSync(join(tmpdir(), "maina-staged-verify-"));
	dirs.push(dir);
	git(dir, "init", "-q", "-b", "main");
	return dir;
}

const noExternalTools: ProcessPort = {
	spawn: async () => ({
		ok: false,
		error: { kind: "spawn_failed", message: "test" },
	}),
};

describe("prepareStagedWorkspace", () => {
	test("uses cwd directly when staged files match working tree", async () => {
		const dir = initRepo();
		mkdirSync(join(dir, "src"), { recursive: true });
		writeFileSync(join(dir, "src", "a.ts"), "export const a = 1;\n");
		git(dir, "add", "src/a.ts");

		const ws = await prepareStagedWorkspace(dir, ["src/a.ts"]);
		expect(ws.ok).toBe(true);
		if (!ws.ok) return;
		expect(ws.cwd).toBe(dir);
		await ws.cleanup();
	});

	test("verifies staged index contents when broken code is hidden behind clean disk file", async () => {
		const dir = initRepo();
		mkdirSync(join(dir, "src"), { recursive: true });
		const diskFile = join(dir, "src", "a.ts");
		writeFileSync(diskFile, "export const a = 1;\n");
		git(dir, "add", "src/a.ts");
		git(dir, "commit", "-qm", "init");

		// Stage broken code, then overwrite disk with clean code without staging.
		writeFileSync(diskFile, "export const = ;\n");
		git(dir, "add", "src/a.ts");
		writeFileSync(diskFile, "export const a = 2;\n");

		const ws = await prepareStagedWorkspace(dir, ["src/a.ts"]);
		expect(ws.ok).toBe(true);
		if (!ws.ok) return;
		expect(ws.cwd).not.toBe(dir);

		try {
			expect(
				readFileSync(join(ws.cwd, "src", "a.ts"), "utf-8").replace(
					/\r\n/g,
					"\n",
				),
			).toBe("export const = ;\n");
			const result = await runPipeline({
				files: ["src/a.ts"],
				cwd: ws.cwd,
				mainaDir: join(dir, ".maina"),
				process: noExternalTools,
			});
			expect(result.syntaxPassed).toBe(false);
			expect(result.passed).toBe(false);
		} finally {
			const stagedPath = ws.cwd;
			await ws.cleanup();
			expect(existsSync(stagedPath)).toBe(false);
		}

		// Working tree copy on disk remains untouched and worktree list is clean.
		expect(readFileSync(diskFile, "utf-8")).toBe("export const a = 2;\n");
		expect(
			git(dir, "worktree", "list", "--porcelain").split("worktree ").length,
		).toBe(2);
	});

	test("allows valid staged code even when unstaged disk edits are broken", async () => {
		const dir = initRepo();
		mkdirSync(join(dir, "src"), { recursive: true });
		const diskFile = join(dir, "src", "a.ts");
		writeFileSync(diskFile, "export const a = 1;\n");
		git(dir, "add", "src/a.ts");
		git(dir, "commit", "-qm", "init");

		writeFileSync(diskFile, "export const a = 2;\n");
		git(dir, "add", "src/a.ts");
		writeFileSync(diskFile, "export const = ;\n");

		const ws = await prepareStagedWorkspace(dir, ["src/a.ts"]);
		expect(ws.ok).toBe(true);
		if (!ws.ok) return;

		try {
			const result = await runPipeline({
				files: ["src/a.ts"],
				cwd: ws.cwd,
				mainaDir: join(dir, ".maina"),
				process: noExternalTools,
			});
			expect(result.syntaxPassed).toBe(true);
			expect(result.passed).toBe(true);
		} finally {
			await ws.cleanup();
		}
	});

	test("handles unborn repositories before the initial commit", async () => {
		const dir = initRepo();
		mkdirSync(join(dir, "src"), { recursive: true });
		const diskFile = join(dir, "src", "a.ts");
		writeFileSync(diskFile, "export const = ;\n");
		git(dir, "add", "src/a.ts");
		writeFileSync(diskFile, "export const a = 1;\n");

		const ws = await prepareStagedWorkspace(dir, ["src/a.ts"]);
		expect(ws.ok).toBe(true);
		if (!ws.ok) return;

		try {
			expect(
				readFileSync(join(ws.cwd, "src", "a.ts"), "utf-8").replace(
					/\r\n/g,
					"\n",
				),
			).toBe("export const = ;\n");
			const result = await runPipeline({
				files: ["src/a.ts"],
				cwd: ws.cwd,
				mainaDir: join(dir, ".maina"),
				process: noExternalTools,
			});
			expect(result.syntaxPassed).toBe(false);
		} finally {
			await ws.cleanup();
		}
	});

	test("links workspace package node_modules so package dependencies resolve in staged worktree", async () => {
		const dir = initRepo();
		mkdirSync(join(dir, "node_modules"), { recursive: true });
		mkdirSync(join(dir, "packages", "app", "src"), { recursive: true });
		mkdirSync(join(dir, "packages", "app", "node_modules", "app-only-dep"), {
			recursive: true,
		});
		writeFileSync(
			join(dir, "package.json"),
			JSON.stringify({
				name: "ws-root",
				private: true,
				workspaces: ["packages/*"],
			}),
		);
		writeFileSync(
			join(dir, "packages", "app", "package.json"),
			JSON.stringify({ name: "@ws/app", version: "1.0.0" }),
		);
		writeFileSync(
			join(
				dir,
				"packages",
				"app",
				"node_modules",
				"app-only-dep",
				"package.json",
			),
			JSON.stringify({
				name: "app-only-dep",
				version: "1.0.0",
				main: "./index.js",
			}),
		);
		writeFileSync(
			join(dir, "packages", "app", "node_modules", "app-only-dep", "index.js"),
			"export const depValue = 42;\n",
		);
		const diskFile = join(dir, "packages", "app", "src", "index.ts");
		writeFileSync(
			diskFile,
			'import { depValue } from "app-only-dep";\nexport const n = depValue;\n',
		);
		git(
			dir,
			"add",
			"package.json",
			"packages/app/package.json",
			"packages/app/src/index.ts",
		);
		git(dir, "commit", "-qm", "init workspace");

		// Stage a valid edit, then add an unstaged comment on disk.
		writeFileSync(
			diskFile,
			'import { depValue } from "app-only-dep";\nexport const n = depValue + 1;\n',
		);
		git(dir, "add", "packages/app/src/index.ts");
		writeFileSync(
			diskFile,
			'import { depValue } from "app-only-dep";\nexport const n = depValue + 1;\n// unstaged comment\n',
		);

		const ws = await prepareStagedWorkspace(dir, ["packages/app/src/index.ts"]);
		expect(ws.ok).toBe(true);
		if (!ws.ok) return;
		expect(ws.cwd).not.toBe(dir);

		try {
			expect(
				existsSync(
					join(
						ws.cwd,
						"packages",
						"app",
						"node_modules",
						"app-only-dep",
						"index.js",
					),
				),
			).toBe(true);
			expect(
				Bun.resolveSync("app-only-dep", join(ws.cwd, "packages", "app", "src")),
			).toContain("app-only-dep");
		} finally {
			const stagedPath = ws.cwd;
			await ws.cleanup();
			expect(existsSync(stagedPath)).toBe(false);
		}

		// Original workspace node_modules in repo remains untouched and worktree is clean.
		expect(
			existsSync(
				join(
					dir,
					"packages",
					"app",
					"node_modules",
					"app-only-dep",
					"index.js",
				),
			),
		).toBe(true);
		expect(
			git(dir, "worktree", "list", "--porcelain").split("worktree ").length,
		).toBe(2);
	});

	test("uses temporary staged copy when another tracked file has unstaged edits or untracked files exist", async () => {
		const dir = initRepo();
		mkdirSync(join(dir, "src"), { recursive: true });
		const fileA = join(dir, "src", "a.ts");
		const fileB = join(dir, "src", "b.ts");
		writeFileSync(fileB, "export const x = 1;\n");
		writeFileSync(fileA, 'import { x } from "./b";\nexport const y = x;\n');
		git(dir, "add", "src/a.ts", "src/b.ts");
		git(dir, "commit", "-qm", "init");

		// Edit b.ts WITHOUT staging it, and import the new export in staged a.ts.
		writeFileSync(
			fileB,
			"export const x = 1;\nexport const unStagedExport = 2;\n",
		);
		writeFileSync(
			fileA,
			'import { unStagedExport } from "./b";\nexport const y = unStagedExport;\n',
		);
		git(dir, "add", "src/a.ts");

		const ws = await prepareStagedWorkspace(dir, ["src/a.ts"]);
		expect(ws.ok).toBe(true);
		if (!ws.ok) return;
		expect(ws.cwd).not.toBe(dir);

		try {
			expect(
				readFileSync(join(ws.cwd, "src", "b.ts"), "utf-8").replace(
					/\r\n/g,
					"\n",
				),
			).toBe("export const x = 1;\n");
		} finally {
			await ws.cleanup();
		}

		// Commit a.ts, then leave an untracked helper file on disk while staging a change.
		git(dir, "add", "src/b.ts");
		git(dir, "commit", "-qm", "sync");
		writeFileSync(join(dir, "src", "helper.ts"), "export const h = 1;\n");
		writeFileSync(
			fileA,
			'import { h } from "./helper";\nexport const y = h;\n',
		);
		git(dir, "add", "src/a.ts");

		const wsUntracked = await prepareStagedWorkspace(dir, ["src/a.ts"]);
		expect(wsUntracked.ok).toBe(true);
		if (!wsUntracked.ok) return;
		expect(wsUntracked.cwd).not.toBe(dir);

		try {
			expect(existsSync(join(wsUntracked.cwd, "src", "helper.ts"))).toBe(false);
		} finally {
			await wsUntracked.cleanup();
		}
	});

	test("does not follow cyclic symlinked folders when scanning for node_modules", async () => {
		const dir = initRepo();
		mkdirSync(join(dir, "src"), { recursive: true });
		mkdirSync(join(dir, "node_modules"), { recursive: true });
		const fileA = join(dir, "src", "a.ts");
		writeFileSync(fileA, "export const a = 1;\n");
		let createdCycle = false;
		if (process.platform !== "win32") {
			symlinkSync("..", join(dir, "src", "x"), "dir");
			symlinkSync("..", join(dir, "src", "y"), "dir");
			createdCycle = true;
		} else {
			try {
				symlinkSync("..", join(dir, "src", "x"), "dir");
				symlinkSync("..", join(dir, "src", "y"), "dir");
				createdCycle = true;
			} catch {
				// Windows without symlink privilege restricts directory symlinks
			}
		}
		if (createdCycle) {
			git(dir, "add", "src/a.ts", "src/x", "src/y");
		} else {
			git(dir, "add", "src/a.ts");
		}
		git(dir, "commit", "-qm", "init");

		writeFileSync(fileA, "export const a = 2;\n");
		git(dir, "add", "src/a.ts");
		writeFileSync(fileA, "export const a = 3;\n");

		const started = Date.now();
		const ws = await prepareStagedWorkspace(dir, ["src/a.ts"]);
		expect(Date.now() - started).toBeLessThan(10_000);
		expect(ws.ok).toBe(true);
		if (!ws.ok) return;
		try {
			expect(existsSync(join(ws.cwd, "node_modules"))).toBe(true);
		} finally {
			await ws.cleanup();
		}
	});

	test("fails closed inside a git repo when index-vs-disk comparison fails", async () => {
		const dir = initRepo();
		const failingPort: ProcessPort = {
			spawn: async () => ({
				ok: false,
				error: { kind: "spawn_failed", message: "git missing" },
			}),
		};
		const ws = await prepareStagedWorkspace(dir, ["src/a.ts"], failingPort);
		expect(ws.ok).toBe(false);
	});
});
