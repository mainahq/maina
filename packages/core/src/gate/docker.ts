/**
 * Reads a `docker`, `podman`, `nerdctl` or `docker-compose` command line for
 * the actions the gate classifies (#614): publishing an image, deploying a
 * stack, deleting data that no rebuild brings back, and running a command
 * inside a container (#622).
 *
 * Volumes hold databases and uploads, so pruning or removing them is
 * `system.destructive`, as is `system prune --all`/`image prune --all`,
 * which drop every image no container uses, `podman system reset`, and
 * `rm -v`, which takes a container's anonymous volumes with it. A plain
 * `system prune` only clears dangling images, stopped containers and build
 * cache, so it stays clear.
 *
 * `exec` runs a command in a live container, whose files and services the
 * gate cannot see, so it is `remote.exec`, like `ssh host cmd`.
 *
 * Starting one (`run`, `create`, `start`, `compose up`) is `container.run`
 * (#716): its image is code from elsewhere, and its mounts and ports reach
 * this machine.
 */

import type { ActionClass } from "../policy/defaults";

/** A word of the command line; `null` when the gate cannot resolve it. */
type Word = string | null;

type DockerClass = Extract<
	ActionClass,
	| "package.publish"
	| "deploy"
	| "system.destructive"
	| "shell.opaque"
	| "remote.exec"
	| "container.run"
>;

/** Global options of `docker`/`podman` that take the next word as a value. */
const GLOBAL_VALUE: ReadonlySet<string> = new Set([
	"-H",
	"--host",
	"-c",
	"--context",
	"--config",
	"-l",
	"--log-level",
	"--tlscacert",
	"--tlscert",
	"--tlskey",
	"--url",
	"--connection",
	"--identity",
	"--root",
	"--runroot",
	"--storage-driver",
	"--storage-opt",
	"--tmpdir",
	// Podman only.
	"--cdi-spec-dir",
	"--cgroup-manager",
	"--conmon",
	"--db-backend",
	"--events-backend",
	"--hooks-dir",
	"--imagestore",
	"--module",
	"--network-cmd-path",
	"--network-config-dir",
	"--out",
	"--registries-conf",
	"--runtime",
	"--runtime-flag",
	"--ssh",
	"--volumepath",
	// nerdctl only.
	"-n",
	"--namespace",
	"-a",
	"--address",
	"--snapshotter",
	"--data-root",
	"--cni-path",
	"--cni-netconfpath",
	"--hosts-dir",
]);

/** `docker compose` / `docker-compose` options that take the next word as a value. */
const COMPOSE_VALUE: ReadonlySet<string> = new Set([
	"-f",
	"--file",
	"-p",
	"--project-name",
	"--project-directory",
	"--env-file",
	"--profile",
	"--ansi",
	"--progress",
	"--parallel",
	// docker-compose v1 connection options.
	"-H",
	"--host",
	"-c",
	"--context",
	"--log-level",
	"--tlscacert",
	"--tlscert",
	"--tlskey",
]);

/** Groups whose action decides whether data is deleted. */
const DATA_GROUPS: ReadonlySet<string> = new Set(["volume", "system", "image"]);

/** Subcommands that start a container, or make one to start. */
const STARTS: ReadonlySet<string> = new Set([
	"run",
	"create",
	"start",
	"restart",
]);

/** The classes of `docker …`, `podman …` or `nerdctl …`, given the words after the program. */
export function classifyDocker(words: readonly Word[]): readonly DockerClass[] {
	const [group, ...rest] = afterOptions(words, GLOBAL_VALUE);
	if (group === undefined) return [];
	// An unresolved subcommand could be any of them, a prune included.
	if (group === null) return ["shell.opaque"];
	if (group === "push") return ["package.publish"];
	if (group === "compose") return classifyCompose(rest);
	if (group === "exec") return execs(rest);
	if (STARTS.has(group)) return starts(rest);
	if (group === "rm") return removesVolumes(rest);
	const [action, ...args] = rest;
	if (group === "container" && action === null) return ["shell.opaque"];
	if (group === "stack" && action === "deploy") return ["deploy"];
	if (group === "container" && action === "exec") return execs(args);
	if (group === "container" && STARTS.has(action ?? "")) return starts(args);
	if (group === "container" && (action === "rm" || action === "remove"))
		return removesVolumes(args);
	if (asksForHelp(args)) return [];
	if (action === null && DATA_GROUPS.has(group)) return ["shell.opaque"];
	if (group === "volume" && (action === "rm" || action === "remove"))
		return ["system.destructive"];
	if (group === "volume" && action === "prune") return ["system.destructive"];
	if (group === "system" && action === "reset") return ["system.destructive"];
	if (group === "system" && action === "prune")
		return dropsData(args, /^-[a-z]*a/, ["--all", "--volumes"]);
	if (group === "image" && action === "prune")
		return dropsData(args, /^-[a-z]*a/, ["--all"]);
	return [];
}

/** The classes of `docker-compose …` or `docker compose …`, given the words after `compose`. */
export function classifyCompose(
	words: readonly Word[],
): readonly DockerClass[] {
	const [action, ...args] = afterOptions(words, COMPOSE_VALUE);
	if (action === "exec") return execs(args);
	if (action === "up" || STARTS.has(action ?? "")) return starts(args);
	if (asksForHelp(args)) return [];
	if (action === null) return ["shell.opaque"];
	if (action === "rm") return removesVolumes(args);
	if (action !== "down") return [];
	// `down -v` removes the named volumes the project declares.
	return dropsData(args, /^-[a-z]*v/, ["--volumes"]);
}

/**
 * The words from the first operand on, past the leading options (and the
 * values of those in `withValue`). An unresolved word ends the scan, since
 * it could be an option or the operand.
 */
function afterOptions(
	words: readonly Word[],
	withValue: ReadonlySet<string>,
): readonly Word[] {
	let i = 0;
	while (i < words.length) {
		const w = words[i];
		if (w === null || w === undefined || !w.startsWith("-")) break;
		i += withValue.has(w) ? 2 : 1;
	}
	return words.slice(i);
}

/**
 * `system.destructive` when an option before `--` asks for the data-losing
 * variant (a short cluster matching `short`, or a long flag in `long`, bare
 * or `=true`), `shell.opaque` when an unresolved word might, else nothing.
 */
function dropsData(
	args: readonly Word[],
	short: RegExp,
	long: readonly string[],
): readonly DockerClass[] {
	const end = args.indexOf("--");
	const options = end < 0 ? args : args.slice(0, end);
	const drops = options.some(
		(a) =>
			a !== null &&
			(short.test(a) ||
				long.some((flag) => a === flag || a === `${flag}=true`)),
	);
	if (drops) return ["system.destructive"];
	return options.includes(null) ? ["shell.opaque"] : [];
}

const asksForHelp = (args: readonly Word[]): boolean =>
	args.some((a) => a === "--help" || a === "-h");

/**
 * `exec [options] CONTAINER CMD…`: `remote.exec`, unless `--help` comes
 * before the container (after it, it belongs to the command run inside).
 */
const execs = (args: readonly Word[]): readonly DockerClass[] =>
	leadsWithHelp(args) ? [] : ["remote.exec"];

/** `run [options] IMAGE CMD…` and the like: `container.run`, `--help` apart. */
const starts = (args: readonly Word[]): readonly DockerClass[] =>
	leadsWithHelp(args) ? [] : ["container.run"];

/**
 * Docker's own `--help`. Only as the first word: further on it can be an
 * option's value (`run --label --help IMAGE`) or the container's.
 */
const leadsWithHelp = (args: readonly Word[]): boolean => args[0] === "--help";

/**
 * `rm -v`/`--volumes` also deletes the container's anonymous volumes. An
 * unresolved word is most often the container (`docker rm $(docker ps -aq)`),
 * so only a literal flag counts.
 */
function removesVolumes(args: readonly Word[]): readonly DockerClass[] {
	const end = args.indexOf("--");
	const options = end < 0 ? args : args.slice(0, end);
	const drops = options.some(
		(a) =>
			a !== null &&
			(/^-[a-z]*v(?!=false$)/.test(a) ||
				a === "--volumes" ||
				a === "--volumes=true"),
	);
	return drops ? ["system.destructive"] : [];
}
