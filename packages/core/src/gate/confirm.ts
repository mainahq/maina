/**
 * Actions that can be undone but still ask first by default (#716):
 * installing packages, starting containers (`docker.ts`), broad permission
 * changes, stopping processes and editing CI workflows. Each has its own
 * class, so a policy can allow one without the others.
 *
 * Pure readers of a command's words (`null` where the gate cannot resolve
 * one) or a path; `classify.ts` turns their answers into classes.
 */

type Word = string | null;

// ── Package installs (`deps.install`) ───────────────────────────────────────

type Manager = Readonly<{
	/** Subcommands that bring packages in. */
	installs: readonly string[];
	/** Flags that install exactly what the committed lockfile pins. */
	locked?: readonly string[];
}>;

const SYSTEM: Manager = { installs: ["install", "reinstall", "upgrade"] };

/**
 * Installs that only follow the lockfile (`npm ci`, `--frozen-lockfile`,
 * `poetry install`, `uv sync`) are left out: the packages were agreed when
 * the lockfile changed.
 */
const MANAGERS: Readonly<Record<string, Manager>> = {
	npm: {
		installs: [
			...["install", "i", "in", "ins", "inst", "add"],
			...["install-test", "it", "update", "up", "upgrade"],
		],
	},
	pnpm: {
		installs: ["install", "i", "add", "update", "up", "upgrade"],
		locked: ["--frozen-lockfile"],
	},
	yarn: {
		installs: ["install", "add", "up", "upgrade"],
		locked: ["--frozen-lockfile", "--immutable"],
	},
	bun: {
		installs: ["install", "i", "add", "a", "update"],
		locked: ["--frozen-lockfile"],
	},
	deno: { installs: ["install", "i", "add"], locked: ["--frozen"] },
	pip: { installs: ["install"] },
	pipx: { installs: ["install", "upgrade", "inject"] },
	pipenv: { installs: ["install", "update"], locked: ["--deploy"] },
	poetry: { installs: ["add", "update"] },
	uv: { installs: ["add"] },
	conda: { installs: ["install", "update", "upgrade"] },
	cargo: { installs: ["add", "install", "binstall"] },
	go: { installs: ["get", "install"] },
	gem: { installs: ["install", "update"] },
	bundle: {
		installs: ["install", "add", "update"],
		locked: ["--frozen", "--deployment"],
	},
	composer: { installs: ["require", "update"] },
	brew: SYSTEM,
	apt: SYSTEM,
	dnf: SYSTEM,
	apk: { installs: ["add", "upgrade"] },
	choco: SYSTEM,
	winget: SYSTEM,
};

const ALIASES: Readonly<Record<string, string>> = {
	pip3: "pip",
	mamba: "conda",
	micromamba: "conda",
	"apt-get": "apt",
	yum: "dnf",
	zypper: "dnf",
	scoop: "choco",
};

/** Words that put another subcommand first (`uv pip install`). */
const GROUPS: Readonly<Record<string, readonly string[]>> = {
	uv: ["pip", "tool"],
	yarn: ["global"],
};

/** Whether `manager …` brings packages in, given the words after it. */
export function installsPackages(
	manager: string,
	words: readonly Word[],
): boolean {
	const name = ALIASES[manager] ?? manager;
	const spec = Object.hasOwn(MANAGERS, name) ? MANAGERS[name] : undefined;
	if (spec === undefined) return false;
	const end = words.indexOf("--");
	const literals = (end < 0 ? words : words.slice(0, end)).filter(
		(w): w is string => w !== null,
	);
	if (literals.includes("--help") || literals.includes("-h")) return false;
	if (spec.locked?.some((flag) => literals.includes(flag))) return false;
	// `yarn` on its own installs; `yarn --version` does not.
	if (name === "yarn" && words.length === 0) return true;
	const group = subcommand(literals, GROUPS[name] ?? []);
	if (group !== undefined) {
		return subcommand(group.rest, ["install", "add", "upgrade"]) !== undefined;
	}
	const workspace = name === "yarn" && subcommand(literals, ["workspace"]);
	if (workspace) return installsPackages("yarn", workspace.rest.slice(1));
	const found = subcommand(literals, spec.installs);
	if (found === undefined) return false;
	// Building and installing this repo's own code brings nothing in.
	if (name === "go" && found.sub === "install")
		return found.rest.some((w) => w.includes("@"));
	return !(name === "cargo" && found.rest.includes("--path"));
}

/**
 * The first of `subs` with only options and their values before it, so
 * `pnpm --filter web add zod` is an `add` and `bun test add` is not.
 */
function subcommand(
	words: readonly string[],
	subs: readonly string[],
): Readonly<{ sub: string; rest: readonly string[] }> | undefined {
	const at = words.findIndex(
		(w, i) => subs.includes(w) && onlyOptions(words.slice(0, i)),
	);
	const sub = words[at];
	return sub === undefined ? undefined : { sub, rest: words.slice(at + 1) };
}

/** Every token is a flag, or the value right after a value-taking flag. */
export function onlyOptions(tokens: readonly string[]): boolean {
	return tokens.every((t, i) => {
		const prev = tokens[i - 1] ?? "";
		return t.startsWith("-") || (prev.startsWith("-") && !prev.includes("="));
	});
}

// ── Permissions (`fs.permissions`) ──────────────────────────────────────────

/** A mode that lets every user write: `777`, `o+w`, `a=rw`. */
const WORLD_WRITABLE =
	/^[0-7]{0,2}[0-7]{2}[2367]$|(^|,)[ugoa]*[oa][ugoa]*[+=][rxXst]*w/;

/**
 * Whether a `chmod`, `chown` or `chgrp` is a broad change: a whole tree at
 * once, or a mode that lets everyone write. `chmod +x build.sh` is not.
 */
export function broadensPermissions(words: readonly Word[]): boolean {
	return words.some(
		(w) =>
			w !== null &&
			(w === "--recursive" ||
				/^-[a-zA-Z]*R/.test(w) ||
				(!w.startsWith("-") && WORLD_WRITABLE.test(w))),
	);
}

// ── Processes (`process.stop`) ──────────────────────────────────────────────

/** Forms that only look: `kill -0 PID` and the signal list. */
const LOOKS: ReadonlySet<string> = new Set([
	"-0",
	"-l",
	"-L",
	"--list",
	"--table",
	"--help",
]);

/**
 * Whether `kill`, `pkill` or `killall` stops something other than the
 * shell's own background job (`kill %1`, `kill $!`). Without a target it
 * still does: `… | xargs kill` passes them in.
 */
export function stopsProcess(
	args: readonly Readonly<{ text: Word; raw: string }>[],
): boolean {
	if (args.some((a) => a.text !== null && LOOKS.has(a.text))) return false;
	const signal = args.findIndex((a) => a.text === "-s" || a.text === "-n");
	if (signal >= 0 && args[signal + 1]?.text === "0") return false;
	const targets = args.filter(
		(a, i) => !a.text?.startsWith("-") && (signal < 0 || i !== signal + 1),
	);
	const own = targets.filter(
		(a) => /^%/.test(a.text ?? "") || /^"?\$!"?$/.test(a.raw),
	);
	return targets.length === 0 || own.length < targets.length;
}

// ── CI workflows (`ci.write`) ───────────────────────────────────────────────

/** Files and dirs that say what CI runs, with the repo's secrets at hand. */
const CI_PATH = new RegExp(
	[
		String.raw`(^|/)\.github/(workflows|actions)/.`,
		String.raw`(^|/)\.(circleci|buildkite|woodpecker)/.`,
		String.raw`(^|/)\.(gitlab-ci|travis|drone|woodpecker)\.ya?ml$`,
		String.raw`(^|/)(azure|bitbucket)-pipelines\.ya?ml$`,
		"(^|/)jenkinsfile$",
	].join("|"),
	"i",
);

/** Whether a write to `path` changes what CI runs. */
export const isCiWorkflow = (path: string): boolean =>
	CI_PATH.test(path.replaceAll("\\", "/"));
