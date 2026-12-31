import {
	copyFileSync,
	type Dirent,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	rmdirSync,
	rmSync,
	symlinkSync,
	unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { type ProcessPort, systemProcess } from "@mainahq/core";

type StagedWorkspaceResult =
	| Readonly<{
			ok: true;
			cwd: string;
			cleanup: () => Promise<void>;
	  }>
	| Readonly<{
			ok: false;
			reason: string;
	  }>;

async function runGit(
	processPort: ProcessPort,
	cwd: string,
	args: readonly string[],
): Promise<{ ok: true; stdout: string } | { ok: false; detail: string }> {
	const res = await processPort.spawn(["git", ...args], { cwd });
	if (!res.ok) {
		const detail =
			res.error.kind === "timeout"
				? `timed out after ${res.error.timeoutMs}ms`
				: res.error.message;
		return {
			ok: false,
			detail,
		};
	}
	if (res.value.exitCode !== 0) {
		return {
			ok: false,
			detail:
				res.value.stderr.trim() ||
				res.value.stdout.trim() ||
				`exit code ${res.value.exitCode}`,
		};
	}
	return { ok: true, stdout: res.value.stdout };
}

const SKIP_SCAN_DIRS: ReadonlySet<string> = new Set([
	".git",
	".maina",
	".next",
	".turbo",
	".cache",
	"dist",
	"build",
	"coverage",
]);

function resolveWorkspaceLinkRel(
	entryPath: string,
	repoRootReal: string,
): string | null {
	try {
		if (!lstatSync(entryPath).isSymbolicLink()) return null;
		const targetReal = realpathSync.native(entryPath);
		const rel = relative(repoRootReal, targetReal);
		if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
		if (rel.split(/[\\/]/).includes("node_modules")) return null;
		return rel;
	} catch {
		return null;
	}
}

function hasWorkspaceLinks(
	sourceModules: string,
	repoRootReal: string,
): boolean {
	let entries: Dirent[];
	try {
		entries = readdirSync(sourceModules, { withFileTypes: true });
	} catch {
		return false;
	}
	for (const entry of entries) {
		const entryPath = join(sourceModules, entry.name);
		if (entry.isSymbolicLink()) {
			if (resolveWorkspaceLinkRel(entryPath, repoRootReal) !== null) {
				return true;
			}
			continue;
		}
		if (entry.name.startsWith("@") && entry.isDirectory()) {
			let scoped: Dirent[];
			try {
				scoped = readdirSync(entryPath, { withFileTypes: true });
			} catch {
				continue;
			}
			for (const pkg of scoped) {
				if (
					pkg.isSymbolicLink() &&
					resolveWorkspaceLinkRel(join(entryPath, pkg.name), repoRootReal) !==
						null
				) {
					return true;
				}
			}
		}
	}
	return false;
}

function linkNodeModulesPackage(
	sourcePkg: string,
	targetPkg: string,
	repoRootReal: string,
	tempRoot: string,
	linked: string[],
): void {
	const workspaceRel = resolveWorkspaceLinkRel(sourcePkg, repoRootReal);
	if (workspaceRel !== null) {
		// Point workspace package links to the staged copy in `tempRoot` even when
		// `stagedTarget` will be linked right afterward (gitignored or submodule
		// workspace packages), and never fall back to the working tree.
		const stagedTarget = join(tempRoot, workspaceRel);
		mkdirSync(dirname(targetPkg), { recursive: true });
		try {
			lstatSync(targetPkg);
			return;
		} catch {
			// targetPkg does not exist yet
		}
		try {
			symlinkSync(
				stagedTarget,
				targetPkg,
				process.platform === "win32" ? "junction" : "dir",
			);
			linked.push(targetPkg);
		} catch {
			// best effort
		}
		return;
	}
	try {
		const sourceTarget = lstatSync(sourcePkg).isSymbolicLink()
			? realpathSync(sourcePkg)
			: sourcePkg;
		linkWorkspaceEntry(sourceTarget, targetPkg, linked);
	} catch {
		// skip broken symlinks
	}
}

function linkSingleNodeModules(
	sourceModules: string,
	targetModules: string,
	repoRootReal: string,
	tempRoot: string,
	linked: string[],
): void {
	if (!existsSync(sourceModules) || existsSync(targetModules)) return;
	if (!existsSync(dirname(targetModules))) return;

	if (!hasWorkspaceLinks(sourceModules, repoRootReal)) {
		linkWorkspaceEntry(sourceModules, targetModules, linked);
		return;
	}

	let entries: Dirent[];
	try {
		entries = readdirSync(sourceModules, { withFileTypes: true });
	} catch {
		return;
	}
	mkdirSync(targetModules, { recursive: true });
	for (const entry of entries) {
		const sourceEntry = join(sourceModules, entry.name);
		const targetEntry = join(targetModules, entry.name);
		if (
			entry.name.startsWith("@") &&
			entry.isDirectory() &&
			!entry.isSymbolicLink()
		) {
			let scoped: Dirent[];
			try {
				scoped = readdirSync(sourceEntry, { withFileTypes: true });
			} catch {
				continue;
			}
			mkdirSync(targetEntry, { recursive: true });
			for (const pkg of scoped) {
				linkNodeModulesPackage(
					join(sourceEntry, pkg.name),
					join(targetEntry, pkg.name),
					repoRootReal,
					tempRoot,
					linked,
				);
			}
			continue;
		}
		linkNodeModulesPackage(
			sourceEntry,
			targetEntry,
			repoRootReal,
			tempRoot,
			linked,
		);
	}
}

function linkAllNodeModules(
	repoRoot: string,
	tempRoot: string,
): readonly string[] {
	const repoRootReal = realpathSync.native(repoRoot);
	const linked: string[] = [];
	const visit = (dir: string, rel: string): void => {
		let entries: Dirent[];
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (entry.name === "node_modules") {
				if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
				const sourceModules = join(dir, "node_modules");
				const targetModules = rel
					? join(tempRoot, rel, "node_modules")
					: join(tempRoot, "node_modules");
				linkSingleNodeModules(
					sourceModules,
					targetModules,
					repoRootReal,
					tempRoot,
					linked,
				);
				continue;
			}
			// Never follow symlinked directories (such as links pointing to `..`).
			if (
				entry.isSymbolicLink() ||
				!entry.isDirectory() ||
				SKIP_SCAN_DIRS.has(entry.name)
			) {
				continue;
			}
			const nextDir = join(dir, entry.name);
			const nextRel = rel ? join(rel, entry.name) : entry.name;
			if (existsSync(join(tempRoot, nextRel))) {
				visit(nextDir, nextRel);
			}
		}
	};
	visit(repoRoot, "");
	return linked;
}

function removeEmptyDir(path: string): boolean {
	try {
		const stat = lstatSync(path);
		if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
		if (readdirSync(path).length > 0) return false;
		rmdirSync(path);
		return true;
	} catch {
		return false;
	}
}

function linkWorkspaceEntry(
	sourcePath: string,
	targetPath: string,
	linked: string[],
	replaceEmptyDir = false,
): void {
	if (!existsSync(sourcePath)) return;
	if (existsSync(targetPath)) {
		if (!replaceEmptyDir || !removeEmptyDir(targetPath)) return;
	}
	mkdirSync(dirname(targetPath), { recursive: true });
	try {
		const stat = lstatSync(sourcePath);
		if (stat.isDirectory()) {
			symlinkSync(
				sourcePath,
				targetPath,
				process.platform === "win32" ? "junction" : "dir",
			);
			linked.push(targetPath);
			return;
		}
		if (stat.isFile()) {
			try {
				symlinkSync(sourcePath, targetPath, "file");
				linked.push(targetPath);
				return;
			} catch {
				// Windows without Developer Mode restricts file symlinks; fall back
				// to a hardlink or copy inside the ephemeral temp workspace.
				try {
					linkSync(sourcePath, targetPath);
				} catch {
					copyFileSync(sourcePath, targetPath);
				}
			}
		}
	} catch {
		// best effort
	}
}

async function listSubmodulePaths(
	repoRoot: string,
	processPort: ProcessPort,
): Promise<readonly string[]> {
	const stageRes = await runGit(processPort, repoRoot, [
		"ls-files",
		"--stage",
		"-z",
	]);
	if (!stageRes.ok) return [];
	const paths: string[] = [];
	for (const entry of stageRes.stdout.split("\0")) {
		if (!entry.startsWith("160000 ")) continue;
		const tab = entry.indexOf("\t");
		if (tab === -1) continue;
		const rel = entry.slice(tab + 1).replace(/\/+$/, "");
		if (rel.length > 0) paths.push(rel);
	}
	return paths;
}

async function listIgnoredPaths(
	repoRoot: string,
	processPort: ProcessPort,
): Promise<readonly string[]> {
	const ignoredRes = await runGit(processPort, repoRoot, [
		"ls-files",
		"--others",
		"--ignored",
		"--exclude-standard",
		"--directory",
		"-z",
	]);
	if (!ignoredRes.ok) return [];
	const paths: string[] = [];
	for (const raw of ignoredRes.stdout.split("\0")) {
		const rel = raw.replace(/\/+$/, "");
		if (
			!rel ||
			rel === ".maina" ||
			rel.startsWith(".maina/") ||
			rel === ".git" ||
			rel.startsWith(".git/")
		) {
			continue;
		}
		paths.push(rel);
	}
	return paths;
}

async function linkSubmodulesAndIgnored(
	repoRoot: string,
	tempRoot: string,
	processPort: ProcessPort,
): Promise<readonly string[]> {
	const linked: string[] = [];
	for (const rel of await listSubmodulePaths(repoRoot, processPort)) {
		// `git checkout-index` leaves an empty directory placeholder for gitlinks;
		// replace it with a link to the real populated submodule folder.
		linkWorkspaceEntry(join(repoRoot, rel), join(tempRoot, rel), linked, true);
	}
	for (const rel of await listIgnoredPaths(repoRoot, processPort)) {
		linkWorkspaceEntry(join(repoRoot, rel), join(tempRoot, rel), linked);
	}
	return linked;
}

function unlinkIfPresent(path: string | null): void {
	if (!path) return;
	try {
		const stat = lstatSync(path);
		if (stat.isSymbolicLink()) {
			unlinkSync(path);
		}
	} catch {
		// best effort
	}
}

/**
 * Ensures verification inspects staged index contents rather than divergent
 * working-tree files. When the working tree matches the staged index (no
 * unstaged tracked changes and no untracked files), returns `cwd` directly;
 * otherwise checks out the staged index into a temporary directory/worktree
 * for the duration of verification.
 */
export async function prepareStagedWorkspace(
	cwd: string,
	_stagedFiles: readonly string[],
	processPort: ProcessPort = systemProcess,
): Promise<StagedWorkspaceResult> {
	const diff = await runGit(processPort, cwd, ["diff", "--name-only", "-z"]);
	if (!diff.ok) {
		return {
			ok: false,
			reason: `Cannot compare staged and working-tree files: ${diff.detail}`,
		};
	}

	const topRes = await runGit(processPort, cwd, [
		"rev-parse",
		"--show-toplevel",
	]);
	if (!topRes.ok) {
		return {
			ok: false,
			reason: `Cannot resolve repository root for staged verification: ${topRes.detail}`,
		};
	}
	const repoRoot = topRes.stdout.trim();

	const dirty = diff.stdout.split("\0").filter((p) => p.length > 0);
	let hasDrift = dirty.length > 0;
	if (!hasDrift) {
		const untrackedRes = await runGit(processPort, repoRoot, [
			"ls-files",
			"--others",
			"--exclude-standard",
			"-z",
		]);
		if (!untrackedRes.ok) {
			return {
				ok: false,
				reason: `Cannot list untracked files for staged verification: ${untrackedRes.detail}`,
			};
		}
		const untracked = untrackedRes.stdout
			.split("\0")
			.filter(
				(p) => p.length > 0 && p !== ".maina" && !p.startsWith(".maina/"),
			);
		hasDrift = untracked.length > 0;
	}
	if (!hasDrift) {
		return { ok: true, cwd, cleanup: async () => {} };
	}

	const treeRes = await runGit(processPort, cwd, ["write-tree"]);
	if (!treeRes.ok) {
		return {
			ok: false,
			reason: `Cannot snapshot staged index for verification: ${treeRes.detail}`,
		};
	}
	const treeSha = treeRes.stdout.trim();

	const rawTemp = mkdtempSync(join(tmpdir(), "maina-staged-"));
	const tempRoot = realpathSync(rawTemp);
	const headRes = await runGit(processPort, repoRoot, [
		"rev-parse",
		"--verify",
		"HEAD",
	]);
	const hasHead = headRes.ok;

	let linkedModules: readonly string[] = [];
	let worktreeAdded = false;

	const cleanup = async (): Promise<void> => {
		for (const modPath of linkedModules) {
			unlinkIfPresent(modPath);
		}
		if (worktreeAdded) {
			await runGit(processPort, repoRoot, [
				"worktree",
				"remove",
				"--force",
				tempRoot,
			]);
		}
		try {
			rmSync(tempRoot, { recursive: true, force: true });
		} catch {
			// best effort on Windows temp locks
		}
	};

	try {
		if (hasHead) {
			const wtAdd = await runGit(processPort, repoRoot, [
				"worktree",
				"add",
				"--detach",
				"--no-checkout",
				tempRoot,
				"HEAD",
			]);
			if (!wtAdd.ok) {
				await cleanup();
				return {
					ok: false,
					reason: `Cannot create temporary staged worktree: ${wtAdd.detail}`,
				};
			}
			worktreeAdded = true;

			const readTree = await runGit(processPort, tempRoot, [
				"read-tree",
				treeSha,
			]);
			if (!readTree.ok) {
				await cleanup();
				return {
					ok: false,
					reason: `Cannot populate staged tree for verification: ${readTree.detail}`,
				};
			}

			const checkout = await runGit(processPort, tempRoot, [
				"checkout-index",
				"--all",
				"--force",
			]);
			if (!checkout.ok) {
				await cleanup();
				return {
					ok: false,
					reason: `Cannot check out staged files for verification: ${checkout.detail}`,
				};
			}
		} else {
			// Unborn repository (no HEAD yet): extract the staged index directly.
			const checkout = await runGit(processPort, repoRoot, [
				"--work-tree",
				tempRoot,
				"checkout-index",
				"--all",
				"--force",
			]);
			if (!checkout.ok) {
				await cleanup();
				return {
					ok: false,
					reason: `Cannot check out staged files for verification: ${checkout.detail}`,
				};
			}
		}

		linkedModules = [
			...linkAllNodeModules(repoRoot, tempRoot),
			...(await linkSubmodulesAndIgnored(repoRoot, tempRoot, processPort)),
		];
		const sub = relative(realpathSync(repoRoot), realpathSync(cwd));
		const verifyCwd =
			sub && !sub.startsWith("..") ? join(tempRoot, sub) : tempRoot;

		return {
			ok: true,
			cwd: verifyCwd,
			cleanup,
		};
	} catch (err) {
		await cleanup();
		return {
			ok: false,
			reason: `Cannot prepare staged verification workspace: ${err instanceof Error ? err.message : String(err)}`,
		};
	}
}
