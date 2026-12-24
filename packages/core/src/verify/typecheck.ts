/**
 * Built-in Type Checking — runs language-native type checkers as a verify step.
 *
 * Zero external tool install required for TypeScript projects (uses project's tsc).
 * For other languages: mypy (Python), go vet (Go), cargo check (Rust),
 * dotnet build (C#), javac (Java).
 */

import { existsSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import type { LanguageId } from "../language/profile";
import type { ProcessEnv, ProcessPort } from "../ports/process";
import { systemProcess } from "../process/index";
import type { Finding } from "./diff-filter";

// ─── Types ────────────────────────────────────────────────────────────────

export interface TypecheckResult {
	findings: Finding[];
	duration: number;
	tool: string;
	skipped: boolean;
	/** Why a checker that is installed could not check anything. */
	notice?: string;
}

/**
 * Environment for spawned checkers, injected by the caller (for example the
 * CLI passes its process environment). Core never reads `process.env`.
 */
export type SpawnEnv = ProcessEnv;

interface TypecheckCommand {
	tool: string;
	command: string;
	args: string[];
	configFile?: string;
}

// ─── Language-specific commands ───────────────────────────────────────────

const TYPECHECK_COMMANDS: Record<LanguageId, TypecheckCommand> = {
	typescript: {
		tool: "tsc",
		command: "tsc",
		args: ["--noEmit", "--pretty", "false"],
		configFile: "tsconfig.json",
	},
	python: {
		tool: "mypy",
		command: "mypy",
		// One `file:line:col: severity: message  [code]` line per finding, whatever
		// the project's own config says about output.
		args: [
			"--no-color-output",
			"--no-error-summary",
			"--no-pretty",
			"--hide-error-context",
			"--show-column-numbers",
			"--show-error-codes",
			"--hide-absolute-path",
		],
	},
	go: {
		tool: "go-vet",
		command: "go",
		args: ["vet", "./..."],
	},
	rust: {
		tool: "cargo-check",
		command: "cargo",
		args: ["check", "--message-format=short"],
	},
	csharp: {
		tool: "dotnet-build",
		command: "dotnet",
		args: ["build", "--no-restore", "--verbosity", "quiet"],
	},
	java: {
		tool: "javac",
		command: "javac",
		args: ["-Xlint:all"],
	},
	php: {
		tool: "phpstan",
		command: "phpstan",
		args: ["analyse", "--error-format=json", "--no-progress"],
	},
};

/** The `tool` every type checker's findings carry (`tsc`, `mypy`, ...). */
export const TYPECHECK_TOOLS: ReadonlySet<string> = new Set(
	Object.values(TYPECHECK_COMMANDS).map((c) => c.tool),
);

export function getTypecheckCommand(language: LanguageId): TypecheckCommand {
	return TYPECHECK_COMMANDS[language];
}

// ─── TSC Output Parser ───────────────────────────────────────────────────

/**
 * Parse tsc --noEmit --pretty false output into Finding[].
 *
 * Format: file(line,col): error TSxxxx: message
 */
export function parseTscOutput(output: string): Finding[] {
	if (!output.trim()) return [];

	const findings: Finding[] = [];
	const pattern =
		/^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s+(.+)$/gm;

	for (const match of output.matchAll(pattern)) {
		findings.push({
			tool: "tsc",
			file: match[1] ?? "",
			line: Number.parseInt(match[2] ?? "0", 10),
			column: Number.parseInt(match[3] ?? "0", 10),
			message: `${match[5] ?? ""}: ${match[6] ?? ""}`,
			severity: match[4] === "error" ? "error" : "warning",
			ruleId: match[5] ?? "",
		});
	}

	return findings;
}

// ─── mypy ─────────────────────────────────────────────────────────────────

const PYTHON_FILE = /\.pyi?$/;

/**
 * Parse mypy output into Finding[]. Notes are dropped: they explain the error
 * above them. So is any line without a line number (usage errors, a duplicate
 * module), which says mypy could not run, not that a file is wrong.
 *
 * Format: file:line[:col[:endLine:endCol]]: error: message  [code]
 */
function parseMypyOutput(output: string): Finding[] {
	const findings: Finding[] = [];
	const pattern =
		/^(.+?):(\d+)(?::(\d+))?(?::\d+:\d+)?: error: (.+?)(?:\s+\[([a-z][a-z0-9-]*)\])?\r?$/gm;
	for (const [, file, line, column, message, code] of output.matchAll(
		pattern,
	)) {
		findings.push({
			tool: "mypy",
			// Repo-relative paths are forward-slash, matching git diff keys.
			file: (file ?? "").replaceAll("\\", "/"),
			line: Number(line),
			...(column ? { column: Number(column) } : {}),
			message: message ?? "",
			severity: "error",
			...(code ? { ruleId: code } : {}),
		});
	}
	return findings;
}

/** The line that says why mypy stopped; argparse prints its usage first. */
function mypyFailureReason(output: string): string {
	const lines = output.split("\n").map((l) => l.trim());
	return (
		lines.find((l) => l.includes("error: ")) ??
		lines.find((l) => l !== "") ??
		"no output"
	);
}

/**
 * Check the Python files in scope that still exist. mypy needs its targets
 * named: without them, and with no `files` setting, it only prints its usage
 * (#723).
 */
async function runMypy(
	files: readonly string[],
	cwd: string,
	command: string,
	env: SpawnEnv | undefined,
	processPort: ProcessPort,
): Promise<Omit<TypecheckResult, "duration" | "tool">> {
	const targets = files.filter(
		(f) => PYTHON_FILE.test(f) && existsSync(resolve(cwd, f)),
	);
	if (targets.length === 0) return { findings: [], skipped: true };

	const result = await processPort.spawn(
		[command, ...TYPECHECK_COMMANDS.python.args, "--", ...targets],
		{ cwd, ...(env ? { env } : {}) },
	);
	if (!result.ok) return { findings: [], skipped: true };

	const { exitCode, stdout, stderr } = result.value;
	const output = `${stdout}\n${stderr}`;
	const findings = parseMypyOutput(output);
	if (exitCode !== 0 && findings.length === 0) {
		return {
			findings: [],
			skipped: true,
			notice: `mypy could not check the changed files: ${mypyFailureReason(output)}`,
		};
	}
	return { findings, skipped: false };
}

// ─── Workspace projects (#374) ───────────────────────────────────────────

const TS_FILE = /\.(c|m)?tsx?$/;

/**
 * Group repo-relative TypeScript files by the directory of their nearest
 * `tsconfig.json` (walking up to, and including, `root`). "" is the root
 * project. Files with no tsconfig are dropped. Pure given `exists`.
 */
export function groupFilesByProject(
	files: readonly string[],
	root: string,
	exists: (absPath: string) => boolean,
): Map<string, string[]> {
	const groups = new Map<string, string[]>();
	for (const file of files) {
		if (!TS_FILE.test(file)) continue;
		let dir = posix.dirname(file);
		for (;;) {
			const rel = dir === "." ? "" : dir;
			if (exists(join(root, rel, "tsconfig.json"))) {
				groups.set(rel, [...(groups.get(rel) ?? []), file]);
				break;
			}
			if (rel === "") break;
			dir = posix.dirname(dir);
		}
	}
	return groups;
}

/** Prefix project-relative finding paths with the project directory. */
export function rebaseFindings(
	findings: readonly Finding[],
	projectDir: string,
): Finding[] {
	if (projectDir === "") return [...findings];
	// Repo-relative paths are forward-slash, matching git diff keys.
	return findings.map((f) => ({
		...f,
		file: posix.join(projectDir, f.file.replaceAll("\\", "/")),
	}));
}

/** Nearest node_modules/.bin/<command> from `dir` up to `root`, else the bare command. */
function resolveLocalBin(command: string, dir: string, root: string): string {
	let current = dir;
	for (;;) {
		const bin = join(current, "node_modules", ".bin", command);
		if (existsSync(bin)) return bin;
		if (current === root || dirname(current) === current) return command;
		current = dirname(current);
	}
}

/**
 * Spawn env for a checker: the injected env with `NO_COLOR` forced on top, or
 * `undefined` (inherit the parent environment) when none was injected.
 */
function withNoColor(env: SpawnEnv | undefined): SpawnEnv | undefined {
	return env ? { ...env, NO_COLOR: "1" } : undefined;
}

async function runTscProject(
	projectDir: string,
	root: string,
	env: SpawnEnv | undefined,
	processPort: ProcessPort,
): Promise<{ findings: Finding[]; ran: boolean }> {
	const cwd = join(root, projectDir);
	const command = resolveLocalBin("tsc", cwd, root);
	const spawnEnv = withNoColor(env);
	const result = await processPort.spawn(
		[command, "-p", ".", "--noEmit", "--pretty", "false"],
		{ cwd, ...(spawnEnv ? { env: spawnEnv } : {}) },
	);
	if (!result.ok) return { findings: [], ran: false };
	const output = result.value.stdout + result.value.stderr;
	return {
		findings: rebaseFindings(parseTscOutput(output), projectDir),
		ran: true,
	};
}

// ─── Runner ──────────────────────────────────────────────────────────────

export async function runTypecheck(
	files: string[],
	cwd: string,
	options?: {
		command?: string;
		language?: LanguageId;
		env?: SpawnEnv;
		/** Spawns the checker; the system adapter by default. */
		process?: ProcessPort;
	},
): Promise<TypecheckResult> {
	const language = options?.language ?? "typescript";
	const processPort = options?.process ?? systemProcess;
	const cmd = TYPECHECK_COMMANDS[language];
	const start = performance.now();

	// Workspace-aware TypeScript: one `tsc -p` per nearest tsconfig of the
	// changed files, so package-local types and deps resolve (#374).
	if (language === "typescript" && !options?.command && files.length > 0) {
		const groups = groupFilesByProject(files, cwd, existsSync);
		if (groups.size > 0) {
			const runs = await Promise.all(
				[...groups.keys()].map((dir) =>
					runTscProject(dir, cwd, options?.env, processPort),
				),
			);
			return {
				findings: runs.flatMap((r) => r.findings),
				duration: performance.now() - start,
				tool: cmd.tool,
				skipped: !runs.some((r) => r.ran),
			};
		}
	}

	// Check config file exists (e.g., tsconfig.json for TS)
	if (cmd.configFile && !existsSync(join(cwd, cmd.configFile))) {
		return {
			findings: [],
			duration: performance.now() - start,
			tool: cmd.tool,
			skipped: true,
		};
	}

	// Resolve command: check node_modules/.bin first (for tsc, mypy, etc.)
	const localBin = join(cwd, "node_modules", ".bin", cmd.command);
	const command =
		options?.command ?? (existsSync(localBin) ? localBin : cmd.command);

	// With an injected env, force NO_COLOR on top of it; without one the
	// checker inherits the parent environment and relies on its no-colour
	// flags (piped output is not a TTY either).
	const env = withNoColor(options?.env);
	if (language === "python") {
		const run = await runMypy(files, cwd, command, env, processPort);
		return { ...run, duration: performance.now() - start, tool: cmd.tool };
	}
	const result = await processPort.spawn([command, ...cmd.args], {
		cwd,
		...(env ? { env } : {}),
	});
	if (!result.ok) {
		// Command not found or other spawn error
		return {
			findings: [],
			duration: performance.now() - start,
			tool: cmd.tool,
			skipped: true,
		};
	}

	const { exitCode, stdout, stderr } = result.value;
	const output = stdout + stderr;
	// For other languages, treat any non-zero exit as a generic finding
	const findings: Finding[] =
		language === "typescript"
			? parseTscOutput(output)
			: exitCode !== 0 && output.trim()
				? [
						{
							tool: cmd.tool,
							file: files[0] ?? "unknown",
							line: 1,
							message: output.trim().split("\n")[0] ?? "Type check failed",
							severity: "error" as const,
						},
					]
				: [];

	return {
		findings,
		duration: performance.now() - start,
		tool: cmd.tool,
		skipped: false,
	};
}
