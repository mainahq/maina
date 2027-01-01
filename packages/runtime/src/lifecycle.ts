/**
 * Runtime lifecycle (FR-GATE-1, FR-S1-5; ADR 0044): the idle clock that ends
 * a resident runtime, the spawner that starts the daemon, and the
 * single-flight `ensureRuntime` a client runs when no runtime answers.
 */

import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { Result } from "@mainahq/core";
import { createRequest, sendRequest } from "./ipc";
import {
	acquireSpawnLock,
	type Endpoint,
	ensureEndpointDirs,
	releaseSpawnLock,
} from "./registry";

type IdleTimer = Readonly<{
	/** A request started: the clock stops while any request is in flight. */
	begin: () => void;
	/** A request finished: the clock restarts once none is in flight. */
	end: () => void;
	cancel: () => void;
}>;

/** Calls `onIdle` once `ttlMs` passes with no request in flight. */
export function createIdleTimer(ttlMs: number, onIdle: () => void): IdleTimer {
	let inFlight = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let cancelled = false;
	const arm = (): void => {
		clearTimeout(timer);
		if (!cancelled && inFlight === 0) timer = setTimeout(onIdle, ttlMs);
	};
	arm();
	return {
		begin: () => {
			inFlight++;
			clearTimeout(timer);
		},
		end: () => {
			inFlight = Math.max(0, inFlight - 1);
			arm();
		},
		cancel: () => {
			cancelled = true;
			clearTimeout(timer);
		},
	};
}

export type SpawnError = Readonly<{ kind: "spawn_failed"; message: string }>;

/** Starts a runtime process in the background; does not wait for it. */
export type SpawnRuntime = () => Result<Readonly<{ pid: number }>, SpawnError>;

type DaemonOptions = Readonly<{
	endpoint: Endpoint;
	version: string;
	idleTtlMs: number;
	/** Executable; defaults to the one running this process. */
	execPath?: string;
}>;

/**
 * Where a compiled runtime's modules live: Bun's `$bunfs` (`B:/~BUN` on
 * Windows), which a module URL may carry escaped: on Windows bun gives
 * `file:///B:/%7EBUN/...` (#564).
 */
const COMPILED_MODULE =
	/^file:\/\/\/((\$|%24)bunfs\/|[A-Za-z]:\/(~|%7E)BUN\/)/i;

/** Whether `moduleUrl` is a module inside a compiled standalone runtime. */
export function isCompiledModule(moduleUrl: string): boolean {
	return COMPILED_MODULE.test(moduleUrl);
}

/**
 * The command that starts a daemon. From source it is `daemon.ts` run by
 * bun; inside a compiled standalone runtime (ADR 0045) it is the executable
 * itself in `runtime-daemon` mode.
 */
export function daemonCommand(
	moduleUrl: string,
	execPath: string,
): readonly string[] {
	return isCompiledModule(moduleUrl)
		? [execPath, "runtime-daemon"]
		: [execPath, fileURLToPath(new URL("./daemon.ts", moduleUrl))];
}

/** The command that starts a daemon from this process (see `daemonCommand`). */
export function selfDaemonCommand(execPath: string): readonly string[] {
	return daemonCommand(import.meta.url, execPath);
}

/** Spawns the daemon detached from this process, with stdio closed. */
export function daemonSpawner(options: DaemonOptions): SpawnRuntime {
	const { endpoint, version, idleTtlMs } = options;
	const argv = [
		...selfDaemonCommand(options.execPath ?? process.execPath),
		"--address",
		endpoint.address,
		"--pid-file",
		endpoint.pidFile,
		"--spawn-lock",
		endpoint.spawnLock,
		"--version",
		version,
		"--idle-ttl-ms",
		String(idleTtlMs),
	];
	return () => {
		try {
			const proc = Bun.spawn(argv, {
				cwd: dirname(endpoint.pidFile),
				detached: true,
				windowsHide: true,
				stdio: ["ignore", "ignore", "ignore"],
			});
			proc.unref();
			return { ok: true, value: { pid: proc.pid } };
		} catch (err) {
			return {
				ok: false,
				error: {
					kind: "spawn_failed",
					message: err instanceof Error ? err.message : String(err),
				},
			};
		}
	};
}

type EnsureError = SpawnError | Readonly<{ kind: "timeout"; message: string }>;

type EnsureOptions = Readonly<{
	endpoint: Endpoint;
	version: string;
	spawn: SpawnRuntime;
	/** Absolute `Date.now()` deadline. */
	deadline: number;
}>;

const POLL_MS = 10;
const PROBE_TIMEOUT_MS = 250;

/** True when a runtime of `version` answers `status` on the endpoint. */
async function answers(
	endpoint: Endpoint,
	version: string,
	deadline: number,
): Promise<boolean> {
	const budget = Math.min(PROBE_TIMEOUT_MS, deadline - Date.now());
	if (budget <= 0) return false;
	const sent = await sendRequest(
		endpoint.address,
		createRequest("status", undefined, version),
		budget,
	);
	return sent.ok && sent.value.ok && sent.value.runtimeVersion === version;
}

/**
 * Makes sure a runtime of `version` is serving the endpoint by `deadline`.
 * Single flight: only the client holding the spawn lock spawns; the others
 * wait for the runtime to answer. A client that finds the lock abandoned
 * (its holder gave up or died) takes it over. The runtime's own pid file
 * claim is the second guard against duplicate daemons.
 */
export async function ensureRuntime(
	options: EnsureOptions,
): Promise<Result<null, EnsureError>> {
	const { endpoint, version, spawn, deadline } = options;
	const pid = process.pid;
	// On a fresh machine nothing has created the runtime dir yet, and the
	// spawn lock (and the daemon's cwd) live in it.
	const dirs = ensureEndpointDirs(endpoint, process.platform);
	if (!dirs.ok) {
		return {
			ok: false,
			error: { kind: "spawn_failed", message: dirs.error.message },
		};
	}
	let holdsLock = false;
	try {
		for (;;) {
			if (await answers(endpoint, version, deadline)) {
				return { ok: true, value: null };
			}
			if (!holdsLock && acquireSpawnLock(endpoint, pid, Date.now())) {
				holdsLock = true;
				// The previous holder may have released it because its runtime
				// just came up: look once more before spawning another.
				if (await answers(endpoint, version, deadline)) {
					return { ok: true, value: null };
				}
				const spawned = spawn();
				if (!spawned.ok) return spawned;
			}
			const remaining = deadline - Date.now();
			if (remaining <= 0) {
				return {
					ok: false,
					error: {
						kind: "timeout",
						message: "runtime did not come up in time",
					},
				};
			}
			await Bun.sleep(Math.min(POLL_MS, remaining));
		}
	} finally {
		if (holdsLock) releaseSpawnLock(endpoint, pid);
	}
}

type BackgroundLoop = Readonly<{ stop: () => void }>;

type LoopOptions = Readonly<{
	/** A task that rejected (it should not: tasks return `Result`s). */
	onError?: (error: unknown) => void;
	/** The wait after a task that rejected. */
	errorDelayMs?: number;
	/** Delay before the first run; 0 by default. */
	initialDelayMs?: number;
}>;

/**
 * Runs `task` in the background of the resident runtime (the Link uplink,
 * #590), waiting the milliseconds each run resolves to before the next.
 * Runs never overlap. The timers are unref'd and the loop never touches the
 * idle clock, so background work neither keeps a runtime alive nor holds
 * up a gate request beyond its own event-loop turns. `stop` ends it and
 * aborts the signal the task was given, so a run in flight can give up what
 * it waits for instead of keeping the process alive (#651).
 */
export function startLoop(
	task: (signal: AbortSignal) => Promise<number>,
	options: LoopOptions = {},
): BackgroundLoop {
	const stopping = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const schedule = (ms: number): void => {
		if (stopping.signal.aborted) return;
		timer = setTimeout(run, Math.max(0, ms));
		timer.unref?.();
	};
	async function run(): Promise<void> {
		let delay: number;
		try {
			delay = await task(stopping.signal);
		} catch (error) {
			options.onError?.(error);
			delay = options.errorDelayMs ?? 60_000;
		}
		schedule(delay);
	}
	schedule(options.initialDelayMs ?? 0);
	return {
		stop: () => {
			clearTimeout(timer);
			stopping.abort();
		},
	};
}
