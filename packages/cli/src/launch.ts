/**
 * Which runtime runs the CLI, for the `maina` bin (`maina.ts`).
 *
 * Kept free of `@mainahq/*` imports: it runs before the CLI is loaded, on
 * every `maina` command.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { posix, win32 } from "node:path";

interface BunLookup {
	/** The `PATH` variable. */
	readonly path: string | undefined;
	readonly platform: NodeJS.Platform;
	/** Whether an absolute path is a file this user may execute. */
	readonly canRun: (file: string) => boolean;
}

/**
 * The first Bun executable on `PATH`, or null. Relative entries are skipped:
 * they would run a `bun` that the current repository ships.
 */
export function findBun({ path, platform, canRun }: BunLookup): string | null {
	const { delimiter, isAbsolute, join } = platform === "win32" ? win32 : posix;
	// `npm install -g bun` puts only launcher scripts on a Windows PATH, which
	// cannot be spawned without a shell; the executable sits beside them.
	const names =
		platform === "win32"
			? ["bun.exe", join("node_modules", "bun", "bin", "bun.exe")]
			: ["bun"];
	return (
		(path ?? "")
			.split(delimiter)
			.filter((dir) => isAbsolute(dir))
			.flatMap((dir) => names.map((name) => join(dir, name)))
			.find(canRun) ?? null
	);
}

/** What the CLI can still do with no Bun: print its version or help. */
const NO_BUN_ARGS = new Set(["--version", "-V", "--help", "-h"]);

/**
 * True when Node alone can run these arguments. Every command uses Bun's
 * APIs, so without Bun the bin stops with {@link NEEDS_BUN} instead of
 * crashing part way (or reporting a clean result it never checked).
 */
export function runsWithoutBun(args: readonly string[]): boolean {
	return args.length > 0 && args.every((arg) => NO_BUN_ARGS.has(arg));
}

export const NEEDS_BUN =
	"Maina needs Bun 1.0 or later. Install it from https://bun.sh, then run this again.\n";

/** Node >= 22.15, not on Windows. Older type packages do not declare it. */
type Execve = (
	file: string,
	args: readonly string[],
	env: NodeJS.ProcessEnv,
) => never;

/**
 * Hand this process over to `command`. Resolves to false when it could not
 * be started; otherwise the process ends with the command's own exit.
 */
export function handOver(
	command: string,
	args: readonly string[],
): Promise<boolean> {
	const { execve } = process as unknown as { readonly execve?: Execve };
	if (process.platform !== "win32" && execve !== undefined) {
		// The same process, as with `exec` in a shell: nothing to relay.
		execve.call(process, command, [command, ...args], process.env);
	}
	return new Promise((resolve) => {
		const child = spawn(command, [...args], { stdio: "inherit" });
		child.once("error", () => resolve(false));
		child.once("spawn", () => relaySignals(child));
		child.once("exit", (code, signal) => {
			if (signal === null) process.exit(code ?? 1);
			process.removeAllListeners(signal);
			process.kill(process.pid, signal);
		});
	});
}

function relaySignals(child: ChildProcess): void {
	// Listening keeps this process alive until the child has finished, so the
	// caller sees the child's exit. On Windows, Ctrl-C reaches the child by
	// itself and a relayed signal would kill it outright.
	process.on("SIGINT", () => {
		if (process.platform !== "win32") child.kill("SIGINT");
	});
	process.on("SIGTERM", () => child.kill("SIGTERM"));
	process.on("SIGHUP", () => child.kill("SIGHUP"));
}
