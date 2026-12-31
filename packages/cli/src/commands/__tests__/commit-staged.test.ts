import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
	existsSync,
	lstatSync,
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

	test("links gitignored files and folders into temporary staged copy while omitting non-ignored untracked files", async () => {
		const dir = initRepo();
		mkdirSync(join(dir, "src", "generated"), { recursive: true });
		mkdirSync(join(dir, ".maina"), { recursive: true });
		writeFileSync(
			join(dir, ".gitignore"),
			"src/generated/\nsrc/*.secret.ts\n.maina/\n",
		);
		writeFileSync(
			join(dir, "src", "generated", "client.ts"),
			"export const clientId = 'gen';\n",
		);
		writeFileSync(
			join(dir, "src", "local.secret.ts"),
			"export const localOnly = true;\n",
		);
		writeFileSync(join(dir, ".maina", "state.json"), "{}\n");
		const fileA = join(dir, "src", "a.ts");
		writeFileSync(
			fileA,
			'import { clientId } from "./generated/client";\nimport { localOnly } from "./local.secret";\nexport const out = [clientId, localOnly].join(":");\n',
		);
		git(dir, "add", ".gitignore", "src/a.ts");
		git(dir, "commit", "-qm", "init");

		// Edit and stage src/a.ts, and leave an untracked non-ignored file so the temp workspace is used.
		writeFileSync(
			fileA,
			'import { clientId } from "./generated/client";\nimport { localOnly } from "./local.secret";\nexport const out = [clientId, localOnly, "v2"].join(":");\n',
		);
		git(dir, "add", "src/a.ts");
		writeFileSync(join(dir, "notes.txt"), "untracked note\n");

		const ws = await prepareStagedWorkspace(dir, ["src/a.ts"]);
		expect(ws.ok).toBe(true);
		if (!ws.ok) return;
		expect(ws.cwd).not.toBe(dir);

		try {
			expect(existsSync(join(ws.cwd, "src", "generated", "client.ts"))).toBe(
				true,
			);
			expect(existsSync(join(ws.cwd, "src", "local.secret.ts"))).toBe(true);
			expect(existsSync(join(ws.cwd, "notes.txt"))).toBe(false);
			expect(existsSync(join(ws.cwd, ".maina", "state.json"))).toBe(false);
		} finally {
			await ws.cleanup();
		}

		// Ignored files on disk must still exist after temporary workspace cleanup.
		expect(existsSync(join(dir, "src", "generated", "client.ts"))).toBe(true);
		expect(existsSync(join(dir, "src", "local.secret.ts"))).toBe(true);
		expect(lstatSync(join(dir, "src", "generated")).isDirectory()).toBe(true);
	});

	test("links submodule folders into temporary staged copy when untracked files trigger copy", async () => {
		const sub = initRepo();
		writeFileSync(join(sub, "index.ts"), "export const subValue = 99;\n");
		git(sub, "add", "index.ts");
		git(sub, "commit", "-qm", "init sub");

		const dir = initRepo();
		mkdirSync(join(dir, "src"), { recursive: true });
		git(
			dir,
			"-c",
			"protocol.file.allow=always",
			"submodule",
			"add",
			sub,
			"vendor/sub",
		);
		const fileA = join(dir, "src", "a.ts");
		writeFileSync(
			fileA,
			'import { subValue } from "../vendor/sub/index";\nexport const v = subValue;\n',
		);
		git(dir, "add", ".gitmodules", "vendor/sub", "src/a.ts");
		git(dir, "commit", "-qm", "init with submodule");

		writeFileSync(
			fileA,
			'import { subValue } from "../vendor/sub/index";\nexport const v = subValue + 1;\n',
		);
		git(dir, "add", "src/a.ts");
		writeFileSync(join(dir, "notes.txt"), "untracked note\n");

		const ws = await prepareStagedWorkspace(dir, ["src/a.ts"]);
		expect(ws.ok).toBe(true);
		if (!ws.ok) return;
		expect(ws.cwd).not.toBe(dir);

		try {
			expect(existsSync(join(ws.cwd, "vendor", "sub", "index.ts"))).toBe(true);
			expect(
				readFileSync(
					join(ws.cwd, "vendor", "sub", "index.ts"),
					"utf-8",
				).replace(/\r\n/g, "\n"),
			).toBe("export const subValue = 99;\n");
			expect(existsSync(join(ws.cwd, "notes.txt"))).toBe(false);
		} finally {
			await ws.cleanup();
		}

		expect(existsSync(join(dir, "vendor", "sub", "index.ts"))).toBe(true);
	});

	test("re-points workspace package symlinks in node_modules to staged copy instead of unstaged working tree", async () => {
		const dir = initRepo();
		mkdirSync(join(dir, "node_modules", "@w"), { recursive: true });
		mkdirSync(join(dir, "node_modules", "third-party-dep"), {
			recursive: true,
		});
		mkdirSync(join(dir, "packages", "core", "src"), { recursive: true });
		mkdirSync(join(dir, "packages", "app", "src"), { recursive: true });

		writeFileSync(
			join(dir, "package.json"),
			JSON.stringify({
				name: "ws-root",
				private: true,
				workspaces: ["packages/*"],
			}),
		);
		writeFileSync(
			join(dir, "node_modules", "third-party-dep", "package.json"),
			JSON.stringify({ name: "third-party-dep", version: "1.0.0" }),
		);
		writeFileSync(
			join(dir, "packages", "core", "package.json"),
			JSON.stringify({
				name: "@w/core",
				version: "1.0.0",
				main: "./src/i.ts",
			}),
		);
		writeFileSync(
			join(dir, "packages", "app", "package.json"),
			JSON.stringify({ name: "@w/app", version: "1.0.0" }),
		);
		const coreFile = join(dir, "packages", "core", "src", "i.ts");
		const appFile = join(dir, "packages", "app", "src", "i.ts");
		writeFileSync(coreFile, "export const initial = 1;\n");
		writeFileSync(
			appFile,
			'import { initial } from "@w/core";\nexport const out = initial;\n',
		);

		symlinkSync(
			join(dir, "packages", "core"),
			join(dir, "node_modules", "@w", "core"),
			process.platform === "win32" ? "junction" : "dir",
		);
		symlinkSync(
			join(dir, "packages", "core"),
			join(dir, "node_modules", "w-core-unscoped"),
			process.platform === "win32" ? "junction" : "dir",
		);

		git(
			dir,
			"add",
			"package.json",
			"packages/core/package.json",
			"packages/app/package.json",
			"packages/core/src/i.ts",
			"packages/app/src/i.ts",
		);
		git(dir, "commit", "-qm", "init monorepo");

		// Add an UNSTAGED export in packages/core, then import it in staged packages/app.
		writeFileSync(
			coreFile,
			"export const initial = 1;\nexport const unstagedOnly = 2;\n",
		);
		writeFileSync(
			appFile,
			'import { unstagedOnly } from "@w/core";\nexport const out = unstagedOnly;\n',
		);
		git(dir, "add", "packages/app/src/i.ts");

		const ws = await prepareStagedWorkspace(dir, ["packages/app/src/i.ts"]);
		expect(ws.ok).toBe(true);
		if (!ws.ok) return;
		expect(ws.cwd).not.toBe(dir);

		try {
			const resolvedCore = join(
				ws.cwd,
				"node_modules",
				"@w",
				"core",
				"src",
				"i.ts",
			);
			const resolvedUnscoped = join(
				ws.cwd,
				"node_modules",
				"w-core-unscoped",
				"src",
				"i.ts",
			);
			expect(readFileSync(resolvedCore, "utf-8").replace(/\r\n/g, "\n")).toBe(
				"export const initial = 1;\n",
			);
			expect(
				readFileSync(resolvedUnscoped, "utf-8").replace(/\r\n/g, "\n"),
			).toBe("export const initial = 1;\n");
			expect(
				existsSync(
					join(ws.cwd, "node_modules", "third-party-dep", "package.json"),
				),
			).toBe(true);
		} finally {
			const stagedPath = ws.cwd;
			await ws.cleanup();
			expect(existsSync(stagedPath)).toBe(false);
		}

		// Working tree files and original symlinks stay intact.
		expect(readFileSync(coreFile, "utf-8").replace(/\r\n/g, "\n")).toContain(
			"unstagedOnly",
		);
		expect(
			existsSync(join(dir, "node_modules", "@w", "core", "src", "i.ts")),
		).toBe(true);
	});

	test("resolves gitignored workspace packages via staged node_modules while leaving untracked workspace packages missing", async () => {
		const dir = initRepo();
		mkdirSync(join(dir, "node_modules", "@w"), { recursive: true });
		mkdirSync(join(dir, "packages", "client", "src"), { recursive: true });
		mkdirSync(join(dir, "packages", "app", "src"), { recursive: true });

		writeFileSync(
			join(dir, ".gitignore"),
			"node_modules/\npackages/client/\n.maina/\n",
		);
		writeFileSync(
			join(dir, "package.json"),
			JSON.stringify({
				name: "ws-root",
				private: true,
				workspaces: ["packages/*"],
			}),
		);
		writeFileSync(
			join(dir, "packages", "client", "package.json"),
			JSON.stringify({
				name: "@w/client",
				version: "1.0.0",
				main: "./src/index.ts",
			}),
		);
		writeFileSync(
			join(dir, "packages", "client", "src", "index.ts"),
			"export const clientReady = true;\n",
		);
		writeFileSync(
			join(dir, "packages", "app", "package.json"),
			JSON.stringify({
				name: "@w/app",
				version: "1.0.0",
				dependencies: { "@w/client": "workspace:*" },
			}),
		);
		const appFile = join(dir, "packages", "app", "src", "i.ts");
		writeFileSync(
			appFile,
			'import { clientReady } from "@w/client";\nexport const ready = clientReady;\n',
		);

		symlinkSync(
			join(dir, "packages", "client"),
			join(dir, "node_modules", "@w", "client"),
			process.platform === "win32" ? "junction" : "dir",
		);

		git(
			dir,
			"add",
			".gitignore",
			"package.json",
			"packages/app/package.json",
			"packages/app/src/i.ts",
		);
		git(dir, "commit", "-qm", "init app");

		// Stage an edit in app, leave an untracked non-ignored file and an untracked non-ignored workspace package.
		writeFileSync(
			appFile,
			'import { clientReady } from "@w/client";\nexport const ready = !clientReady;\n',
		);
		git(dir, "add", "packages/app/src/i.ts");
		writeFileSync(join(dir, "notes.txt"), "untracked note\n");
		mkdirSync(join(dir, "packages", "untracked-pkg", "src"), {
			recursive: true,
		});
		writeFileSync(
			join(dir, "packages", "untracked-pkg", "package.json"),
			JSON.stringify({ name: "@w/untracked", version: "1.0.0" }),
		);
		writeFileSync(
			join(dir, "packages", "untracked-pkg", "src", "index.ts"),
			"export const nope = 1;\n",
		);
		symlinkSync(
			join(dir, "packages", "untracked-pkg"),
			join(dir, "node_modules", "@w", "untracked"),
			process.platform === "win32" ? "junction" : "dir",
		);

		const ws = await prepareStagedWorkspace(dir, ["packages/app/src/i.ts"]);
		expect(ws.ok).toBe(true);
		if (!ws.ok) return;
		expect(ws.cwd).not.toBe(dir);

		try {
			expect(
				existsSync(
					join(ws.cwd, "node_modules", "@w", "client", "src", "index.ts"),
				),
			).toBe(true);
			expect(
				existsSync(
					join(ws.cwd, "node_modules", "@w", "untracked", "src", "index.ts"),
				),
			).toBe(false);
			expect(existsSync(join(ws.cwd, "notes.txt"))).toBe(false);
		} finally {
			await ws.cleanup();
		}

		expect(existsSync(join(dir, "packages", "client", "src", "index.ts"))).toBe(
			true,
		);
	});
});
