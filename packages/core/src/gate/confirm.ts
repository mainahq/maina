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
	/** Options before the subcommand that take the next word as a value. */
	values?: readonly string[];
}>;

const SYSTEM: Manager = {
	installs: ["install", "reinstall", "upgrade"],
	values: [
		...["-o", "--option", "-c", "--config", "-t", "--target-release"],
		...["--enablerepo", "--disablerepo", "--repo", "--installroot"],
		...["--releasever", "--setopt"],
	],
};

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
		values: [
			...["--prefix", "-C", "--workspace", "-w", "--registry", "--cache"],
			...["--userconfig", "--globalconfig", "--loglevel", "--location"],
			...["--omit", "--include", "--tag", "--otp", "--script-shell"],
		],
	},
	pnpm: {
		installs: ["install", "i", "add", "update", "up", "upgrade"],
		locked: ["--frozen-lockfile"],
		values: [
			...["-C", "--dir", "--filter", "-F", "--filter-prod", "--registry"],
			...["--reporter", "--loglevel", "--store-dir"],
			"--workspace-concurrency",
		],
	},
	yarn: {
		installs: ["install", "add", "up", "upgrade"],
		locked: ["--frozen-lockfile", "--immutable"],
		values: [
			...["--cwd", "--registry", "--cache-folder", "--modules-folder"],
			...["--global-folder", "--link-folder", "--mutex", "--use-yarnrc"],
			...["--network-timeout", "--network-concurrency"],
		],
	},
	bun: {
		installs: ["install", "i", "add", "a", "update"],
		locked: ["--frozen-lockfile"],
		values: [
			...["--cwd", "--config", "-c", "--registry", "--cache-dir"],
			...["--filter", "--backend", "--env-file"],
		],
	},
	deno: {
		installs: ["install", "i", "add"],
		locked: ["--frozen"],
		values: ["-L", "--log-level", "--config", "-c"],
	},
	pip: {
		installs: ["install"],
		values: [
			...["--python", "--log", "--proxy", "--timeout", "--retries"],
			...["--cache-dir", "--cert", "--client-cert", "--trusted-host"],
			...["--exists-action", "--keyring-provider"],
		],
	},
	pipx: { installs: ["install", "upgrade", "inject"] },
	pipenv: {
		installs: ["install", "update"],
		locked: ["--deploy"],
		values: ["--python", "--pypi-mirror"],
	},
	poetry: {
		installs: ["add", "update"],
		values: ["-C", "--directory", "-P", "--project"],
	},
	uv: {
		installs: ["add"],
		values: [
			...["--directory", "--project", "--config-file", "--cache-dir"],
			...["--python", "-p", "--color"],
		],
	},
	conda: { installs: ["install", "update", "upgrade"] },
	cargo: {
		installs: ["add", "install", "binstall"],
		values: ["-C", "--config", "--color", "-Z"],
	},
	go: { installs: ["get", "install"], values: ["-C"] },
	gem: { installs: ["install", "update"], values: ["--config-file"] },
	bundle: {
		installs: ["install", "add", "update"],
		locked: ["--frozen", "--deployment"],
	},
	composer: {
		installs: ["require", "update"],
		values: ["-d", "--working-dir"],
	},
	brew: SYSTEM,
	apt: SYSTEM,
	dnf: SYSTEM,
	apk: {
		installs: ["add", "upgrade"],
		values: ["-X", "--repository", "-p", "--root", "--arch", "--wait"],
	},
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
	const own = beforeEnd(words);
	if (own.some((w) => w === "--help" || w === "-h")) return false;
	if (spec.locked?.some((flag) => own.includes(flag))) return false;
	// `npm -- install zod` installs too; `npm run x -- install` is a `run`.
	const { sub, rest } = subcommand(
		words.filter((w) => w !== "--"),
		spec.values,
	);
	// `yarn` on its own installs, options or not; `yarn --version` does not.
	if (sub === null) return true;
	if (sub === undefined)
		return name === "yarn" && !own.some((w) => w === "--version" || w === "-v");
	if (name === "yarn" && sub === "workspace")
		return rest.length > 1 && installsPackages("yarn", rest.slice(1));
	if (GROUPS[name]?.includes(sub)) {
		const inner = subcommand(rest, spec.values).sub;
		return inner === null || /^(install|add|upgrade|sync)$/.test(inner ?? "");
	}
	if (!spec.installs.includes(sub)) return false;
	// Building and installing this repo's own code brings nothing in.
	if (name === "go" && sub === "install")
		return rest.some((w) => w === null || w.includes("@"));
	return !(name === "cargo" && rest.includes("--path"));
}

/** The words before `--`, where a command reads its own options. */
function beforeEnd(words: readonly Word[]): readonly Word[] {
	const end = words.indexOf("--");
	return end < 0 ? words : words.slice(0, end);
}

/**
 * The first word that is neither an option nor the value of one in `values`
 * (nor cargo's `+toolchain`), and the words after it: `add` in `pnpm
 * --filter web add zod`, `run` in `npm --silent run install`. `null` when the
 * gate cannot resolve that word, which may then be an install.
 */
function subcommand(
	words: readonly Word[],
	values: readonly string[] = [],
): Readonly<{ sub: Word | undefined; rest: readonly Word[] }> {
	const at = words.findIndex(
		(w, i) =>
			!/^[-+]/.test(w ?? "") && !(i > 0 && values.includes(words[i - 1] ?? "")),
	);
	return at < 0
		? { sub: undefined, rest: [] }
		: { sub: words[at], rest: words.slice(at + 1) };
}

// ── Permissions (`fs.permissions`) ──────────────────────────────────────────

/**
 * Whether a `chmod`, `chown` or `chgrp` is a broad change: a whole tree at
 * once, or a mode that lets everyone write, or one the gate cannot read.
 * `chmod +x build.sh` is not, and neither is an owner that looks like a mode.
 */
export function broadensPermissions(
	command: string,
	words: readonly Word[],
): boolean {
	const own = beforeEnd(words);
	if (own.some((w) => w !== null && /^(-[a-zA-Z]*R|--rec)/.test(w)))
		return true;
	if (command !== "chmod" || own.some((w) => w?.startsWith("--ref")))
		return false;
	const mode = words.find(
		(w) => w === null || !w.startsWith("-") || /^-[rwxXstugo]+$/.test(w),
	);
	return mode === null || (mode !== undefined && worldWritable(mode));
}

/**
 * `777`, `2`, `o+w`, `a=rw`, `o=u`. Without a letter for who (`+w`) the
 * umask decides, which keeps others out unless it was set not to.
 */
function worldWritable(mode: string): boolean {
	if (/^[+=]?[0-7]+$/.test(mode)) return /[2367]$/.test(mode);
	return mode
		.split(",")
		.some((clause) => /^[ugoa]*[oa].*[+=]([rxXst]*w|[ug])/.test(clause));
}

// ── Processes (`process.stop`) ──────────────────────────────────────────────

/** Each command's forms that only look: signal 0, and the signal list. */
const LOOKS: Readonly<Record<string, RegExp>> = {
	kill: /^(-0|-l|-L|--list.*|--table|--help)$/,
	pkill: /^(-0|--signal=0|--help|-V|--version)$/,
	killall: /^(-0|--signal=0|-l|--list|--help|-V|--version)$/,
};

/** Options that take a signal as the next word. `pkill -s` takes a session. */
const SIGNAL: Readonly<Record<string, RegExp>> = {
	kill: /^(-s|-n|--signal)$/,
	pkill: /^--signal$/,
	killall: /^(-s|--signal)$/,
};

/**
 * Whether `kill`, `pkill` or `killall` stops something other than the
 * shell's own background job (`kill %1`, `kill $!`). Without a target it
 * still does: `… | xargs kill` passes them in.
 */
export function stopsProcess(
	command: string,
	args: readonly Readonly<{ text: Word; raw: string }>[],
): boolean {
	const takesSignal = (at: number): boolean =>
		SIGNAL[command]?.test(args[at]?.text ?? "") === true;
	// `kill` reads options up to its first target (`kill 123 -l` stops 123);
	// the other two read them anywhere before `--`.
	const end = args.findIndex(
		(a, i) =>
			a.text === "--" ||
			(command === "kill" && !a.text?.startsWith("-") && !takesSignal(i - 1)),
	);
	const options = end < 0 ? args : args.slice(0, end);
	// After another option it may be that one's value (`pkill -F --help`).
	const leads = (i: number): boolean =>
		i <= 0 || options[i - 1]?.text?.startsWith("-") === false;
	// The last signal wins (`pkill -0 --signal TERM x`), so two of them ask.
	const signals = options.filter((a) =>
		/^(-s|-n|--signal(=.*)?|-\d+|-[A-Z]{2}\S*)$/.test(a.text ?? ""),
	);
	if (signals.length > 1) return true;
	if (options.some((a, i) => leads(i) && LOOKS[command]?.test(a.text ?? "")))
		return false;
	if (
		options.some((a, i) => a.text === "0" && takesSignal(i - 1) && leads(i - 1))
	)
		return false;
	if (command !== "kill") return true;
	const targets = end < 0 ? [] : args.slice(end).filter((a) => a.text !== "--");
	const isOwnJob = (a: (typeof args)[number]): boolean =>
		/^%/.test(a.text ?? "") || /^"?\$(!|\{!\})"?$/.test(a.raw);
	return targets.length === 0 || !targets.every(isOwnJob);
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

/** A dir that holds CI workflows: taking or replacing it whole changes CI. */
const CI_TREE =
	/(^|\/)\.(github(\/(workflows|actions))?|circleci|buildkite|woodpecker)$/i;

/** Whether `path` is a directory that holds what CI runs. */
export const holdsCiWorkflows = (path: string): boolean =>
	CI_TREE.test(path.replaceAll("\\", "/").replace(/\/(\.\/?)*$/, ""));
