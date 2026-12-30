/**
 * Syntax Guard — the first gate in the Verify Engine pipeline.
 *
 * Runs Biome check on the provided files and returns structured errors.
 * If syntax fails, the pipeline rejects immediately — no tests, no coverage,
 * no slop detection. This must complete in <500ms for 10 files.
 *
 * Uses `--reporter=json` for machine-parseable output.
 */

import { existsSync, readFileSync, realpathSync } from "node:fs";
import {
	dirname,
	extname,
	isAbsolute,
	join,
	relative,
	resolve,
} from "node:path";
import type { Result } from "../db/index";
import type { LanguageProfile } from "../language/profile";
import { TYPESCRIPT_PROFILE } from "../language/profile";
import type { ProcessError, ProcessPort } from "../ports/process";
import { systemProcess } from "../process/index";
import { isMainaManagedFile } from "./ignore";
import { parseCheckstyleOutput } from "./linters/checkstyle";
import { parseClippyOutput } from "./linters/clippy";
import { parseDotnetFormatOutput } from "./linters/dotnet-format";
import { parseGoVetOutput } from "./linters/go-vet";
import { parseRuffOutput } from "./linters/ruff";

export interface SyntaxDiagnostic {
	file: string;
	line: number;
	column: number;
	message: string;
	severity: "error" | "warning";
	/**
	 * Set on lint and format results: the file parses, so the pipeline counts
	 * them on changed lines only (#722). Absent when the code doesn't parse.
	 */
	lint?: true;
}

export type SyntaxGuardResult = Result<void, SyntaxDiagnostic[]>;

/** Shape of a single diagnostic in Biome's JSON reporter output. */
interface BiomeDiagnostic {
	severity: string;
	message: string;
	category: string;
	location: {
		path: string;
		start: { line: number; column: number };
		end: { line: number; column: number };
	};
	advices: unknown[];
}

/** Shape of Biome's JSON reporter output. */
interface BiomeJsonOutput {
	summary: {
		changed: number;
		unchanged: number;
		errors: number;
		warnings: number;
	};
	diagnostics: BiomeDiagnostic[];
	command: string;
}

/**
 * Find the biome binary — prefer local node_modules/.bin, fall back to global.
 */
function findBiomeBinary(cwd: string): string {
	const localBin = join(cwd, "node_modules", ".bin", "biome");
	if (existsSync(localBin)) {
		return localBin;
	}

	// Walk up to find node_modules/.bin
	let dir = cwd;
	const root = "/";
	while (dir !== root) {
		const binPath = join(dir, "node_modules", ".bin", "biome");
		if (existsSync(binPath)) {
			return binPath;
		}
		const parent = join(dir, "..");
		if (parent === dir) break;
		dir = parent;
	}

	// Fall back to bare "biome" (assumes it's on PATH)
	return "biome";
}

const NON_SYNTAX_BIOME_CATEGORIES: ReadonlySet<string> = new Set(["format"]);

function isNonSyntaxBiomeCategory(
	category: string | undefined,
	ignoreLintRules = false,
): boolean {
	if (!category) return false;
	return (
		NON_SYNTAX_BIOME_CATEGORIES.has(category) ||
		category.startsWith("lint/style/") ||
		category.startsWith("assist/") ||
		(ignoreLintRules && category.startsWith("lint/"))
	);
}

/** Biome results about code that parses, whatever their severity. */
function isBiomeLintCategory(category: string | undefined): boolean {
	return (
		category !== undefined &&
		(category === "format" ||
			category.startsWith("lint/") ||
			category.startsWith("assist/"))
	);
}

const BIOME_CONFIG_NAMES: readonly string[] = [
	"biome.json",
	"biome.jsonc",
	".biome.json",
	".biome.jsonc",
];

/**
 * Walk upward from a file's folder (stopping at the repository root `.git`)
 * to check whether Biome is explicitly configured for that file.
 */
function hasBiomeConfigForFile(
	file: string,
	workDir: string,
	cache: Map<string, boolean>,
): boolean {
	let dir = dirname(resolve(workDir, file));
	const visited: string[] = [];
	for (;;) {
		const cached = cache.get(dir);
		if (cached !== undefined) {
			for (const v of visited) cache.set(v, cached);
			return cached;
		}
		visited.push(dir);
		if (BIOME_CONFIG_NAMES.some((name) => existsSync(join(dir, name)))) {
			for (const v of visited) cache.set(v, true);
			return true;
		}
		if (existsSync(join(dir, ".git"))) {
			for (const v of visited) cache.set(v, false);
			return false;
		}
		const parent = dirname(dir);
		if (parent === dir) {
			for (const v of visited) cache.set(v, false);
			return false;
		}
		dir = parent;
	}
}

export type SyntaxToolUnavailable = Readonly<{
	tool: string;
	reason: string;
}>;

/**
 * Returns the unavailable tool name and real failure reason when `syntaxGuard`
 * failed solely because the checker executable could not be started.
 */
export function parseUnavailableSyntaxTool(
	diagnostics: readonly SyntaxDiagnostic[],
): SyntaxToolUnavailable | null {
	if (diagnostics.length !== 1) return null;
	const only = diagnostics[0];
	if (!only || only.file !== "" || only.line !== 0) return null;
	const match = /^Failed to run ([^:]+): (.+)$/.exec(only.message);
	if (!match?.[1] || !match[2]) return null;
	if (/^timed out after \d+ms$/.test(match[2])) return null;
	return { tool: match[1], reason: match[2] };
}

/**
 * Returns the missing tool name when `syntaxGuard` failed solely because the
 * checker executable could not be started (for example Biome missing on PATH).
 */
export function isMissingToolDiagnostic(
	diagnostics: readonly SyntaxDiagnostic[],
): string | null {
	return parseUnavailableSyntaxTool(diagnostics)?.tool ?? null;
}

const BUN_LOADERS: Readonly<Record<string, "ts" | "tsx" | "js" | "jsx">> = {
	".ts": "ts",
	".mts": "ts",
	".cts": "ts",
	".tsx": "tsx",
	".js": "jsx",
	".mjs": "js",
	".cjs": "js",
	".jsx": "jsx",
};

/** Parses a JSON or JSONC document after stripping any leading UTF-8 BOM. */
function parseJsonDocument(source: string): unknown {
	const stripped = source.replace(/^\uFEFF/, "");
	if (typeof Bun !== "undefined" && typeof Bun.JSONC?.parse === "function") {
		return Bun.JSONC.parse(stripped);
	}
	return JSON.parse(stripped);
}

/**
 * Fallback syntax parser using Bun's native transpiler / JSON parser when
 * Biome cannot run, so syntax errors still reject instead of falsely passing.
 */
export function parseFallbackSyntax(
	files: readonly string[],
	cwd: string,
): { readonly parsedCount: number; readonly errors: SyntaxDiagnostic[] } {
	let parsedCount = 0;
	const errors: SyntaxDiagnostic[] = [];
	const transpilers = new Map<string, Bun.Transpiler>();

	for (const file of files) {
		const ext = extname(file).toLowerCase();
		const loader = BUN_LOADERS[ext];
		if (!loader && ext !== ".json") continue;
		const fullPath = join(cwd, file);
		if (!existsSync(fullPath)) continue;
		let source: string;
		try {
			source = readFileSync(fullPath, "utf-8");
		} catch {
			continue;
		}
		parsedCount++;
		if (ext === ".json") {
			try {
				parseJsonDocument(source);
			} catch (err) {
				errors.push({
					file,
					line: 1,
					column: 1,
					message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
					severity: "error",
				});
			}
			continue;
		}
		if (!loader) continue;
		let transpiler = transpilers.get(loader);
		if (!transpiler) {
			transpiler = new Bun.Transpiler({ loader });
			transpilers.set(loader, transpiler);
		}
		try {
			transpiler.transformSync(source);
		} catch (err) {
			const e = err as {
				message?: string;
				line?: number;
				column?: number;
				position?: { line?: number; column?: number };
			};
			const rawLine = e.position?.line ?? e.line;
			errors.push({
				file,
				line: typeof rawLine === "number" && rawLine > 0 ? rawLine : 1,
				column: e.position?.column ?? e.column ?? 1,
				message: e.message ?? "Syntax error",
				severity: "error",
			});
		}
	}
	return { parsedCount, errors };
}

/**
 * Parse errors (`parse`, or fatal errors with no category) are kept for
 * Maina-managed files while formatting and lint notes from generated files are
 * dropped (#711 / #720).
 */
function keepManagedDiagnostic(d: BiomeDiagnostic): boolean {
	if (!isMainaManagedFile(d.location.path)) return true;
	if (d.category === "parse") return true;
	return d.category === undefined && d.severity === "error";
}

function validateManagedJsonFiles(
	files: readonly string[],
	cwd: string,
): SyntaxDiagnostic[] {
	const errors: SyntaxDiagnostic[] = [];
	for (const file of files) {
		if (!isMainaManagedFile(file) || !file.toLowerCase().endsWith(".json")) {
			continue;
		}
		const fullPath = join(cwd, file);
		if (!existsSync(fullPath)) continue;
		try {
			parseJsonDocument(readFileSync(fullPath, "utf-8"));
		} catch (err) {
			errors.push({
				file,
				line: 1,
				column: 1,
				message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
				severity: "error",
			});
		}
	}
	return errors;
}

function parseBiomeJsonText(output: string): BiomeJsonOutput | null {
	try {
		return JSON.parse(output) as BiomeJsonOutput;
	} catch {
		if (!output.includes('"diagnostics"')) return null;
		// Biome on Windows can emit unescaped path separators inside `"path":"..."`.
		const repaired = output.replace(
			/"path":"([^"\r\n]*)"/g,
			(_, p: string) => `"path":"${p.replace(/\\/g, "\\\\")}"`,
		);
		try {
			return JSON.parse(repaired) as BiomeJsonOutput;
		} catch {
			return null;
		}
	}
}

interface ParseBiomeOptions {
	readonly ignoreLintRules?: boolean | ((filePath: string) => boolean);
}

function shouldIgnoreLintForFile(
	ignoreLintRules: ParseBiomeOptions["ignoreLintRules"],
	filePath: string,
): boolean {
	if (typeof ignoreLintRules === "function") return ignoreLintRules(filePath);
	return ignoreLintRules ?? false;
}

/**
 * Parse Biome's JSON reporter output into structured diagnostics, or signal
 * `{ ok: false }` when the output is missing or malformed JSON.
 */
function parseBiomeResult(
	output: string,
	options?: ParseBiomeOptions,
): { ok: true; diagnostics: SyntaxDiagnostic[] } | { ok: false } {
	const parsed = parseBiomeJsonText(output);
	if (!parsed || !Array.isArray(parsed.diagnostics)) {
		return { ok: false };
	}

	return {
		ok: true,
		diagnostics: parsed.diagnostics
			.filter(
				(d) =>
					d.location?.path &&
					d.location?.start &&
					typeof d.location.start.line === "number" &&
					keepManagedDiagnostic(d),
			)
			.map((d) => ({
				file: d.location.path,
				line: d.location.start.line,
				column: d.location.start.column,
				message: d.message,
				severity:
					d.severity === "error" &&
					!isNonSyntaxBiomeCategory(
						d.category,
						shouldIgnoreLintForFile(options?.ignoreLintRules, d.location.path),
					)
						? ("error" as const)
						: ("warning" as const),
				...(isBiomeLintCategory(d.category) ? { lint: true as const } : {}),
			})),
	};
}

/**
 * Parse Biome's JSON reporter output into structured SyntaxDiagnostic[].
 * Returns an empty array if the output cannot be parsed.
 */
export function parseBiomeOutput(
	output: string,
	options?: ParseBiomeOptions,
): SyntaxDiagnostic[] {
	const parsed = parseBiomeResult(output, options);
	return parsed.ok ? parsed.diagnostics : [];
}

function firstNonEmptyLine(text: string): string | undefined {
	return text
		.split(/\r?\n/)
		.map((l) => l.trim())
		.find((l) => l.length > 0);
}

function failedToRunMessage(tool: string, reason: string): SyntaxGuardResult {
	return {
		ok: false,
		error: [
			{
				file: "",
				line: 0,
				column: 0,
				message: `Failed to run ${tool}: ${reason}`,
				severity: "error",
			},
		],
	};
}

/** The single error diagnostic reported when a checker cannot run. */
function failedToRun(tool: string, error: ProcessError): SyntaxGuardResult {
	const reason =
		error.kind === "timeout"
			? `timed out after ${error.timeoutMs}ms`
			: error.message;
	return failedToRunMessage(tool, reason);
}

/**
 * Run Biome check on the provided files and return a Result.
 *
 * - If no files are provided, returns Ok immediately.
 * - If Biome exits with code 0, returns Ok.
 * - If Biome exits non-zero, parses errors and returns Err if any errors exist.
 * - Only errors (not warnings) trigger a rejection.
 */
export async function syntaxGuard(
	files: string[],
	cwd: string,
	profile?: LanguageProfile,
	processPort: ProcessPort = systemProcess,
): Promise<SyntaxGuardResult> {
	if (files.length === 0) {
		return { ok: true, value: undefined };
	}

	const lang = profile ?? TYPESCRIPT_PROFILE;
	const workDir = cwd;

	const jsonErrors = validateManagedJsonFiles(files, workDir);

	// Route to language-specific linter for non-TypeScript
	if (lang.id !== "typescript") {
		const lintResult = await runLanguageLinter(
			files,
			workDir,
			lang,
			processPort,
		);
		if (jsonErrors.length === 0) return lintResult;
		return {
			ok: false,
			error: lintResult.ok ? jsonErrors : [...jsonErrors, ...lintResult.error],
		};
	}
	const biomeBin = findBiomeBinary(workDir);

	const result = await processPort.spawn(
		[
			biomeBin,
			"check",
			"--reporter=json",
			"--no-errors-on-unmatched",
			"--colors=off",
			...files,
		],
		{ cwd: workDir },
	);
	// Biome not found or spawn failure
	if (!result.ok) {
		if (jsonErrors.length > 0) {
			return { ok: false, error: jsonErrors };
		}
		return failedToRun("biome", result.error);
	}

	// Parse diagnostics from JSON output; a non-zero exit without valid JSON
	// means Biome crashed before producing a report, not a clean pass.
	// Without a Biome config covering a file, skip Biome's default lint rules (#721).
	const configCache = new Map<string, boolean>();
	let biomeDiagnostics: SyntaxDiagnostic[] = [];
	if (result.value.exitCode !== 0) {
		const parsed = parseBiomeResult(result.value.stdout, {
			ignoreLintRules: (filePath) =>
				!hasBiomeConfigForFile(filePath, workDir, configCache),
		});
		if (!parsed.ok) {
			if (jsonErrors.length > 0) {
				return { ok: false, error: jsonErrors };
			}
			const detail =
				firstNonEmptyLine(result.value.stderr) ??
				firstNonEmptyLine(result.value.stdout) ??
				`exited with status ${result.value.exitCode}`;
			return failedToRunMessage("biome", detail);
		}
		biomeDiagnostics = parsed.diagnostics;
	}

	const allDiagnostics = [...jsonErrors, ...biomeDiagnostics];

	// Only reject on errors, not warnings
	const errors = allDiagnostics.filter((d) => d.severity === "error");

	if (errors.length === 0) {
		// Only warnings — pass
		return { ok: true, value: undefined };
	}

	// Return all diagnostics (errors + warnings) for context,
	// but the presence of errors triggers the rejection.
	return { ok: false, error: allDiagnostics };
}

/**
 * `file` relative to `cwd`. Tools can report the resolved path when `cwd` goes
 * through a symlink (macOS temp folders), so both spellings are tried.
 */
function relativeToRoot(file: string, cwd: string): string {
	if (!isAbsolute(file)) return file;
	const roots = existsSync(cwd) ? [cwd, realpathSync(cwd)] : [cwd];
	for (const root of roots) {
		const path = relative(root, file);
		if (!path.startsWith("..") && !isAbsolute(path)) return path;
	}
	return file;
}

/**
 * Run a language-specific linter and return structured diagnostics.
 * Gracefully handles tool-not-found by returning an error diagnostic.
 */
async function runLanguageLinter(
	files: string[],
	cwd: string,
	profile: LanguageProfile,
	processPort: ProcessPort,
): Promise<SyntaxGuardResult> {
	const args = profile.syntaxArgs(files, cwd);

	const result = await processPort.spawn(args, { cwd });
	if (!result.ok) return failedToRun(profile.syntaxTool, result.error);
	const { stdout, stderr } = result.value;

	let diagnostics: SyntaxDiagnostic[] = [];

	switch (profile.id) {
		case "python":
			// Ruff reports absolute paths; git and the receipt use relative ones.
			diagnostics = parseRuffOutput(stdout).map((d) => ({
				...d,
				file: relativeToRoot(d.file, cwd),
			}));
			break;
		case "go":
			diagnostics = parseGoVetOutput(stderr);
			break;
		case "rust":
			diagnostics = parseClippyOutput(stdout);
			break;
		case "csharp":
			diagnostics = parseDotnetFormatOutput(stdout);
			break;
		case "java":
			diagnostics = parseCheckstyleOutput(stdout);
			break;
	}

	const errors = diagnostics.filter((d) => d.severity === "error");
	if (errors.length === 0) {
		return { ok: true, value: undefined };
	}

	return { ok: false, error: diagnostics };
}
