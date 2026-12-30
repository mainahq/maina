/**
 * Reads a command line that runs one of the project's own scripts
 * (`python scripts/x.py`, `./bin/x.sh`, `npm run x`, `make x`). The gate
 * cannot see what the script does, but its name and flags often say so:
 *
 * - pointed at production (`--prod`, `--env production`), it works on live
 *   data. A build or a server started in production mode does not;
 * - named for wiping a database (`db:reset`, `scripts/drop_db.py`), it does
 *   what `rails db:reset` does.
 */

import { isInside, resolvePath } from "./paths";

/** A word of the command line; `null` when the gate cannot resolve it. */
type Word = string | null;

type ScriptTraits = Readonly<{
	/** The script is told to run against production. */
	production: boolean;
	/** The script's name says it drops or resets a database. */
	wipesDatabase: boolean;
}>;

type Where = Readonly<{ cwd: string | null; root: string; home?: string }>;

type ScriptRun = Readonly<{
	/** The script's file or name; a task runner may be given several. */
	names: readonly string[];
	args: readonly Word[];
	/**
	 * The name may be the package manager's own command, whose `--production`
	 * is about dependencies (`npm prune --production`).
	 */
	maybeBuiltin?: boolean;
}>;

const NONE: ScriptTraits = { production: false, wipesDatabase: false };

export function scriptTraits(
	exe: string,
	args: readonly Word[],
	where: Where,
): ScriptTraits {
	const run = scriptRun(exe, args, where);
	if (run === undefined || run.args.includes("--help")) return NONE;
	const names = run.names.map(nameWords);
	return {
		production:
			run.maybeBuiltin !== true &&
			names.some((words) => !MODE_NAMES.has(words[0] ?? "")) &&
			targetsProduction(run.args),
		wipesDatabase: names.some(namesDatabaseWipe),
	};
}

// ── Finding the script ──────────────────────────────────────────────────────

const INTERPRETER =
	/^(python[\d.]*|node|nodejs|deno|tsx|ts-node|ruby|perl|php|(ba|z|da|k)?sh)$/;

const SCRIPT_FILE = /\.(py|[cm]?[jt]sx?|rb|pl|php|(ba|z|k)?sh)$/;

/** Programs that run another program after `run` (`uv run scripts/x.py`). */
const RUN_PREFIX: ReadonlySet<string> = new Set([
	"uv",
	"poetry",
	"pipenv",
	"pdm",
	"rye",
	"hatch",
]);

const PACKAGE_RUNNERS: ReadonlySet<string> = new Set(["npx", "bunx", "pnpx"]);

const PACKAGE_MANAGERS: ReadonlySet<string> = new Set([
	"npm",
	"pnpm",
	"yarn",
	"bun",
]);

/** Task runners whose operands are names a project file defines. */
const TASK_RUNNERS: ReadonlySet<string> = new Set([
	"make",
	"gmake",
	"just",
	"task",
	"rake",
]);

const base = (path: string): string => path.split("/").at(-1) ?? path;

/** A target, not an option or a `NAME=value` variable. */
const isTaskName = (word: Word): word is string =>
	word !== null && !word.startsWith("-") && !word.includes("=");

function scriptRun(
	exe: string,
	args: readonly Word[],
	where: Where,
): ScriptRun | undefined {
	const cmd = base(exe);
	if (RUN_PREFIX.has(cmd)) {
		const at = args.indexOf("run");
		return at < 0 ? undefined : nested(args.slice(at + 1), where);
	}
	if (PACKAGE_RUNNERS.has(cmd)) return nested(args, where);
	if (TASK_RUNNERS.has(cmd)) return { names: args.filter(isTaskName), args };
	if (PACKAGE_MANAGERS.has(cmd)) {
		const at = args.findIndex((a) => a === "run" || a === "run-script");
		if (at >= 0) return firstOperand(args.slice(at + 1));
		const run = firstOperand(args);
		return run === undefined || SCRIPT_FILE.test(run.names[0] ?? "")
			? run
			: { ...run, maybeBuiltin: true };
	}
	if (INTERPRETER.test(cmd)) {
		// `python -m scripts.purge` names a module; otherwise the first file.
		const at = args[0] === "-m" ? 1 : args.findIndex(isScriptFile);
		const name = args[at];
		return name === undefined || name === null
			? undefined
			: { names: [name], args: args.slice(at + 1) };
	}
	return exe.includes("/") && isProjectFile(exe, where)
		? { names: [exe], args }
		: undefined;
}

const isScriptFile = (word: Word): boolean =>
	word !== null && SCRIPT_FILE.test(word);

/** The command after a runner's own options: a script file, or a program. */
function nested(words: readonly Word[], where: Where): ScriptRun | undefined {
	const run = firstOperand(words);
	const exe = run?.names[0];
	if (run === undefined || exe === undefined || SCRIPT_FILE.test(exe))
		return run;
	return scriptRun(exe, run.args, where);
}

function firstOperand(words: readonly Word[]): ScriptRun | undefined {
	const at = words.findIndex((w) => w === null || !w.startsWith("-"));
	const name = words[at];
	return name === undefined || name === null
		? undefined
		: { names: [name], args: words.slice(at + 1) };
}

/** A file of this project, not a tool installed in it. */
function isProjectFile(exe: string, where: Where): boolean {
	const path = resolvePath(exe, where.cwd, where.home);
	return (
		path !== null &&
		isInside(path, where.root) &&
		!/\/(node_modules|\.venv|venv)\//.test(path)
	);
}

// ── Reading its name and flags ──────────────────────────────────────────────

/** `scripts/resetDb.ts`, `db:reset`, `reset_db.py` → `reset`, `db`. */
const nameWords = (name: string): readonly string[] =>
	base(name)
		.replace(SCRIPT_FILE, "")
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((w) => w !== "");

/** Names for which production is a build or run mode, not a target. */
const MODE_NAMES: ReadonlySet<string> = new Set([
	"build",
	"bundle",
	"compile",
	"dev",
	"install",
	"ci",
	"lint",
	"preview",
	"serve",
	"server",
	"start",
	"test",
	"typecheck",
	"webpack",
	"vite",
	"next",
	"esbuild",
	"rollup",
]);

const PRODUCTION = /^(prod|production|live)$/i;
/** `--env production`, or a task runner's `ENV=production`. */
const TARGET_OPTION =
	/^(-e|--(env|environment|stage|target)|ENV|ENVIRONMENT|STAGE)$/;

function targetsProduction(args: readonly Word[]): boolean {
	return args.some((a, i) => {
		if (a === null) return false;
		if (/^--(prod|production)(=(true|1|yes))?$/i.test(a)) return true;
		const eq = a.indexOf("=");
		if (eq > 0)
			return (
				TARGET_OPTION.test(a.slice(0, eq)) && PRODUCTION.test(a.slice(eq + 1))
			);
		return TARGET_OPTION.test(a) && PRODUCTION.test(args[i + 1] ?? "");
	});
}

const DATABASE_WORDS: ReadonlySet<string> = new Set([
	"db",
	"database",
	"databases",
	"schema",
	"migrate",
	"migration",
	"migrations",
	"prisma",
	"drizzle",
	"postgres",
	"mysql",
	"mongo",
	"sqlite",
]);

const WIPE_WORDS: ReadonlySet<string> = new Set([
	"reset",
	"drop",
	"wipe",
	"nuke",
	"purge",
	"truncate",
	"destroy",
	"fresh",
]);

/** A wipe of the test database is part of running the tests. */
const namesDatabaseWipe = (words: readonly string[]): boolean =>
	words.some((w) => DATABASE_WORDS.has(w)) &&
	words.some((w) => WIPE_WORDS.has(w)) &&
	!words.includes("test");
