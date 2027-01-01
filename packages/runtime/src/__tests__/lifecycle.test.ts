/**
 * Runtime lifecycle (FR-GATE-1, FR-S1-5).
 *
 * One runtime per user per version: the endpoint (socket, pid file, spawn
 * lock) is keyed by both. The hook client spawns the runtime on demand behind
 * a single-flight lock, a client of another version restarts it, and an idle
 * runtime exits after a configurable TTL. Spawn tests run the real daemon
 * entry in a child process.
 */

import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createHookClient } from "../client/hook-client";
import { createRequest, sendRequest } from "../ipc";
import {
	daemonCommand,
	daemonSpawner,
	isCompiledModule,
	type SpawnRuntime,
	startLoop,
} from "../lifecycle";
import {
	acquireSpawnLock,
	defaultRuntimeDir,
	ensureEndpointDirs,
	resolveEndpoint,
	sweepStaleSocketDirs,
} from "../registry";
import { type Runtime, startRuntime } from "../server";
import {
	deadPid,
	fixedGate,
	isAlive,
	killQuietly,
	shellEvent,
	type TempEndpoint,
	tempEndpoint,
	waitFor,
} from "./support";

/** Unix socket layout and POSIX paths; Windows serves a named pipe. */
const posixOnly = test.skipIf(process.platform === "win32");

const temps: TempEndpoint[] = [];
const runtimes: Runtime[] = [];
const daemons: number[] = [];

afterEach(() => {
	for (const rt of runtimes.splice(0)) rt.stop();
	for (const pid of daemons.splice(0)) killQuietly(pid);
	for (const t of temps.splice(0)) t.cleanup();
});

function temp(version = "1.0.0"): TempEndpoint {
	const t = tempEndpoint(version);
	temps.push(t);
	return t;
}

/** Wraps a spawner to count calls and remember the daemons it started. */
function tracked(spawn: SpawnRuntime): {
	spawn: SpawnRuntime;
	calls: () => number;
} {
	let calls = 0;
	return {
		spawn: () => {
			calls++;
			const spawned = spawn();
			if (spawned.ok) daemons.push(spawned.value.pid);
			return spawned;
		},
		calls: () => calls,
	};
}

async function statusOf(
	address: string,
	version: string,
): Promise<Record<string, unknown> | null> {
	const sent = await sendRequest(
		address,
		createRequest("status", undefined, version),
		1000,
	);
	if (!sent.ok || !sent.value.ok) return null;
	return sent.value.result as Record<string, unknown>;
}

describe("endpoint registry", () => {
	const base = {
		platform: "darwin" as const,
		dir: "/home/u/.maina/run",
		user: "u",
		tmpDir: "/tmp",
	};

	posixOnly("each version gets its own socket, pid file and spawn lock", () => {
		const a = resolveEndpoint({ ...base, version: "1.0.0" });
		const b = resolveEndpoint({ ...base, version: "1.1.0" });
		expect(a.address).toBe("/home/u/.maina/run/rt-1.0.0.sock");
		expect(a.pidFile).toBe("/home/u/.maina/run/rt-1.0.0.pid");
		expect(a.spawnLock).toBe("/home/u/.maina/run/rt-1.0.0.lock");
		expect(b.address).not.toBe(a.address);
		expect(b.pidFile).not.toBe(a.pidFile);
	});

	test("Windows uses a per-user, per-version named pipe", () => {
		const e = resolveEndpoint({
			...base,
			platform: "win32",
			dir: "C:\\Users\\u\\.maina\\run",
			version: "1.0.0",
		});
		expect(e.address).toBe("\\\\.\\pipe\\maina-u-1.0.0");
	});

	posixOnly("unsafe characters in a version never reach the path", () => {
		const e = resolveEndpoint({ ...base, version: "1.0.0/../../x" });
		expect(e.address.startsWith(`${base.dir}/`)).toBe(true);
		expect(e.address.slice(base.dir.length + 1)).not.toContain("/");
	});

	posixOnly(
		"an over-long socket path falls back to a short one under tmp",
		() => {
			const dir = `/home/${"u".repeat(120)}/.maina/run`;
			const e = resolveEndpoint({ ...base, dir, version: "1.0.0" });
			expect(e.address.startsWith("/tmp/")).toBe(true);
			expect(Buffer.byteLength(e.address)).toBeLessThan(104);
			expect(e.pidFile.startsWith(dir)).toBe(true);
			// Inside a per-user subdirectory, never directly in the shared tmp dir.
			expect(dirname(e.address)).not.toBe("/tmp");
			expect(dirname(dirname(e.address))).toBe("/tmp");
		},
	);

	test("the socket dir is created private and a loose one is tightened", () => {
		if (process.platform === "win32") return;
		const t = temp();
		const socketDir = join(t.dir, "sockets");
		mkdirSync(socketDir, { mode: 0o755 });
		chmodSync(socketDir, 0o755);
		const endpoint = { ...t.endpoint, address: join(socketDir, "rt.sock") };
		expect(ensureEndpointDirs(endpoint, process.platform).ok).toBe(true);
		expect(statSync(socketDir).mode & 0o777).toBe(0o700);
	});

	test("a socket dir reached through a symlink is refused", () => {
		if (process.platform === "win32") return;
		const t = temp();
		const real = join(t.dir, "real");
		mkdirSync(real, { mode: 0o700 });
		const link = join(t.dir, "link");
		symlinkSync(real, link);
		const endpoint = { ...t.endpoint, address: join(link, "rt.sock") };
		const dirs = ensureEndpointDirs(endpoint, process.platform);
		expect(dirs.ok).toBe(false);
		if (!dirs.ok) expect(dirs.error.kind).toBe("io_error");
	});

	posixOnly(
		"the runtime dir is per user: XDG_RUNTIME_DIR, else ~/.maina/run",
		() => {
			expect(
				defaultRuntimeDir({ XDG_RUNTIME_DIR: "/run/user/501" }, "/home/u"),
			).toBe("/run/user/501/maina");
			expect(defaultRuntimeDir({}, "/home/u")).toBe("/home/u/.maina/run");
			expect(defaultRuntimeDir({ XDG_RUNTIME_DIR: "" }, "/home/u")).toBe(
				"/home/u/.maina/run",
			);
		},
	);

	posixOnly(
		"under a host plugin, the runtime dir is inside the plugin's data dir (#341)",
		() => {
			// Uninstalling a plugin deletes its data dir, so the runtime's socket
			// and pid file go with it. Same precedence as the launcher.
			expect(
				defaultRuntimeDir({ CLAUDE_PLUGIN_DATA: "/d/maina" }, "/home/u"),
			).toBe("/d/maina/run");
			expect(
				defaultRuntimeDir(
					{
						PLUGIN_DATA: "/p/maina",
						CLAUDE_PLUGIN_DATA: "/d/maina",
						XDG_RUNTIME_DIR: "/run/user/501",
					},
					"/home/u",
				),
			).toBe("/p/maina/run");
			expect(
				defaultRuntimeDir(
					{ PLUGIN_DATA: "", CLAUDE_PLUGIN_DATA: "", XDG_RUNTIME_DIR: "/r" },
					"/home/u",
				),
			).toBe("/r/maina");
		},
	);
});

describe("runtime exclusivity", () => {
	test("a second runtime on a live endpoint is refused", () => {
		const t = temp();
		const config = {
			endpoint: t.endpoint,
			version: "1.0.0",
			idleTtlMs: 60_000,
		};
		const first = startRuntime({ gate: fixedGate("allow") }, config);
		expect(first.ok).toBe(true);
		if (first.ok) runtimes.push(first.value);
		const second = startRuntime({ gate: fixedGate("allow") }, config);
		expect(second.ok).toBe(false);
		if (!second.ok) expect(second.error.kind).toBe("already_running");
	});

	test("a pid file left by a dead process is taken over", async () => {
		const t = temp();
		writeFileSync(
			t.endpoint.pidFile,
			JSON.stringify({ pid: await deadPid(), at: Date.now() }),
		);
		const started = startRuntime(
			{ gate: fixedGate("allow") },
			{ endpoint: t.endpoint, version: "1.0.0", idleTtlMs: 60_000 },
		);
		expect(started.ok).toBe(true);
		if (!started.ok) return;
		runtimes.push(started.value);
		expect(JSON.parse(readFileSync(t.endpoint.pidFile, "utf8")).pid).toBe(
			process.pid,
		);
	});

	// On Linux, Bun unlinks a Unix socket's path when its listener stops, so
	// only the atomic takeover guards against displacement there; a Windows
	// named pipe has no path to leave behind.
	test.skipIf(process.platform !== "darwin")(
		"a runtime displaced from its pid file leaves the successor's socket alone",
		() => {
			const t = temp();
			const started = startRuntime(
				{ gate: fixedGate("allow") },
				{ endpoint: t.endpoint, version: "1.0.0", idleTtlMs: 60_000 },
			);
			if (!started.ok) throw new Error(JSON.stringify(started.error));
			// Another live process took the claim over (the stale-claim race in
			// ADR 0044); the socket path now belongs to it.
			writeFileSync(
				t.endpoint.pidFile,
				JSON.stringify({ pid: process.ppid, at: Date.now() }),
			);
			started.value.stop();
			expect(existsSync(t.endpoint.address)).toBe(true);
			expect(JSON.parse(readFileSync(t.endpoint.pidFile, "utf8")).pid).toBe(
				process.ppid,
			);
		},
	);

	test("a stale claim that another claimant is taking over is not taken twice", async () => {
		const t = temp();
		writeFileSync(
			t.endpoint.pidFile,
			JSON.stringify({ pid: await deadPid(), at: Date.now() }),
		);
		mkdirSync(`${t.endpoint.pidFile}.takeover`);
		const theirs = `${process.pid}-0a1b`;
		writeFileSync(join(`${t.endpoint.pidFile}.takeover`, theirs), "");
		// A live claimant keeps it, however long it has been paused.
		age(join(`${t.endpoint.pidFile}.takeover`, theirs));
		const started = startRuntime(
			{ gate: fixedGate("allow") },
			{ endpoint: t.endpoint, version: "1.0.0", idleTtlMs: 60_000 },
		);
		if (started.ok) runtimes.push(started.value);
		expect(started.ok).toBe(false);
		if (!started.ok) expect(started.error.kind).toBe("already_running");
	});

	test("a takeover marker abandoned by a crashed claimant is cleared", async () => {
		const t = temp();
		writeFileSync(
			t.endpoint.pidFile,
			JSON.stringify({ pid: await deadPid(), at: Date.now() }),
		);
		const marker = `${t.endpoint.pidFile}.takeover`;
		mkdirSync(marker);
		writeFileSync(join(marker, `${await deadPid()}-0a1b`), "");
		const started = startRuntime(
			{ gate: fixedGate("allow") },
			{ endpoint: t.endpoint, version: "1.0.0", idleTtlMs: 60_000 },
		);
		expect(started.ok).toBe(true);
		if (started.ok) runtimes.push(started.value);
		expect(existsSync(marker)).toBe(false);
	});

	test("a pid file from before the last boot is stale even if the pid is reused", () => {
		const t = temp();
		writeFileSync(
			t.endpoint.pidFile,
			JSON.stringify({ pid: process.pid, at: 0 }),
		);
		const started = startRuntime(
			{ gate: fixedGate("allow") },
			{ endpoint: t.endpoint, version: "1.0.0", idleTtlMs: 60_000 },
		);
		expect(started.ok).toBe(true);
		if (started.ok) runtimes.push(started.value);
	});
});

describe("spawn on demand", () => {
	test("the client spawns the runtime when none is running", async () => {
		const t = temp();
		const spawner = tracked(
			daemonSpawner({
				endpoint: t.endpoint,
				version: "1.0.0",
				idleTtlMs: 10_000,
			}),
		);
		const client = createHookClient({
			endpoint: t.endpoint,
			version: "1.0.0",
			spawn: spawner.spawn,
			fallback: fixedGate("deny"),
		});
		const result = await client.evaluate(shellEvent, { timeoutMs: 8000 });
		expect(result).toMatchObject({ source: "runtime" });
		expect(spawner.calls()).toBe(1);
		const status = await statusOf(t.endpoint.address, "1.0.0");
		expect(status?.pid).toBe(daemons[0]);
	}, 15_000);

	test("the client spawns the runtime on a fresh machine with no runtime dir yet", async () => {
		const t = temp();
		const endpoint = resolveEndpoint({
			platform: process.platform,
			dir: join(t.dir, "not", "created", "yet"),
			user: "test",
			version: "1.0.0",
			tmpDir: t.dir,
		});
		const spawner = tracked(
			daemonSpawner({ endpoint, version: "1.0.0", idleTtlMs: 10_000 }),
		);
		const client = createHookClient({
			endpoint,
			version: "1.0.0",
			spawn: spawner.spawn,
			fallback: fixedGate("deny"),
		});
		const result = await client.evaluate(shellEvent, { timeoutMs: 8000 });
		expect(result).toMatchObject({ source: "runtime" });
		expect(spawner.calls()).toBe(1);
	}, 15_000);

	test("concurrent clients spawn exactly one daemon", async () => {
		const t = temp();
		const spawner = tracked(
			daemonSpawner({
				endpoint: t.endpoint,
				version: "1.0.0",
				idleTtlMs: 10_000,
			}),
		);
		const results = await Promise.all(
			Array.from({ length: 6 }, () =>
				createHookClient({
					endpoint: t.endpoint,
					version: "1.0.0",
					spawn: spawner.spawn,
					fallback: fixedGate("deny"),
				}).evaluate(shellEvent, { timeoutMs: 8000 }),
			),
		);
		expect(results.every((r) => r.source === "runtime")).toBe(true);
		expect(spawner.calls()).toBe(1);
		expect(daemons.filter(isAlive)).toHaveLength(1);
	}, 20_000);
});

describe("version mismatch", () => {
	test("a runtime answering another version's client stops and frees its endpoint", async () => {
		const t = temp();
		const started = startRuntime(
			{ gate: fixedGate("allow") },
			{ endpoint: t.endpoint, version: "1.0.0", idleTtlMs: 60_000 },
		);
		if (!started.ok) throw new Error(JSON.stringify(started.error));
		runtimes.push(started.value);
		const sent = await sendRequest(
			t.endpoint.address,
			createRequest("status", undefined, "2.0.0"),
			1000,
		);
		if (!sent.ok || sent.value.ok) throw new Error("expected an rpc error");
		expect(sent.value.error.code).toBe("version_mismatch");
		expect(sent.value.runtimeVersion).toBe("1.0.0");
		expect(await started.value.closed).toBe("version_mismatch");
		expect(existsSync(t.endpoint.pidFile)).toBe(false);
	});

	test("the client restarts a runtime of another version and gets its answer", async () => {
		const t = temp();
		const old = tracked(
			daemonSpawner({
				endpoint: t.endpoint,
				version: "1.0.0",
				idleTtlMs: 10_000,
			}),
		);
		const oldSpawn = old.spawn();
		if (!oldSpawn.ok) throw new Error(oldSpawn.error.message);
		expect(
			await waitFor(
				async () => (await statusOf(t.endpoint.address, "1.0.0")) !== null,
				5000,
			),
		).toBe(true);

		const next = tracked(
			daemonSpawner({
				endpoint: t.endpoint,
				version: "2.0.0",
				idleTtlMs: 10_000,
			}),
		);
		const client = createHookClient({
			endpoint: t.endpoint,
			version: "2.0.0",
			spawn: next.spawn,
			fallback: fixedGate("deny"),
		});
		const result = await client.evaluate(shellEvent, { timeoutMs: 8000 });
		expect(result).toMatchObject({ source: "runtime" });
		expect(next.calls()).toBe(1);
		expect(await waitFor(() => !isAlive(oldSpawn.value.pid), 3000)).toBe(true);
		const status = await statusOf(t.endpoint.address, "2.0.0");
		expect(status?.version).toBe("2.0.0");
	}, 20_000);
});

describe("idle TTL", () => {
	test("an idle runtime exits after the configured TTL", async () => {
		const t = temp();
		const started = startRuntime(
			{ gate: fixedGate("allow") },
			{ endpoint: t.endpoint, version: "1.0.0", idleTtlMs: 150 },
		);
		if (!started.ok) throw new Error(JSON.stringify(started.error));
		runtimes.push(started.value);
		const t0 = Date.now();
		expect(await started.value.closed).toBe("idle");
		expect(Date.now() - t0).toBeGreaterThanOrEqual(140);
		expect(existsSync(t.endpoint.pidFile)).toBe(false);
		expect(existsSync(t.endpoint.address)).toBe(false);
	});

	test("requests reset the idle clock", async () => {
		const t = temp();
		const started = startRuntime(
			{ gate: fixedGate("allow") },
			{ endpoint: t.endpoint, version: "1.0.0", idleTtlMs: 200 },
		);
		if (!started.ok) throw new Error(JSON.stringify(started.error));
		runtimes.push(started.value);
		let closed = false;
		void started.value.closed.then(() => {
			closed = true;
		});
		for (let i = 0; i < 5; i++) {
			await Bun.sleep(100);
			expect(await statusOf(t.endpoint.address, "1.0.0")).not.toBeNull();
		}
		expect(closed).toBe(false);
	});

	test("a spawned daemon process exits once idle", async () => {
		const t = temp();
		const spawner = tracked(
			daemonSpawner({ endpoint: t.endpoint, version: "1.0.0", idleTtlMs: 300 }),
		);
		const spawned = spawner.spawn();
		if (!spawned.ok) throw new Error(spawned.error.message);
		expect(
			await waitFor(
				async () => (await statusOf(t.endpoint.address, "1.0.0")) !== null,
				5000,
			),
		).toBe(true);
		expect(await waitFor(() => !isAlive(spawned.value.pid), 5000)).toBe(true);
		expect(existsSync(t.endpoint.pidFile)).toBe(false);
	}, 15_000);
});

describe("claim check (#341)", () => {
	test("a runtime whose pid file is removed stops and removes its socket", async () => {
		// A host plugin's uninstall deletes its data dir, pid file included:
		// the runtime it started must not keep running from a deleted binary.
		const t = temp();
		const started = startRuntime(
			{ gate: fixedGate("allow") },
			{
				endpoint: t.endpoint,
				version: "1.0.0",
				idleTtlMs: 60_000,
				claimCheckMs: 50,
			},
		);
		if (!started.ok) throw new Error(JSON.stringify(started.error));
		runtimes.push(started.value);
		rmSync(t.endpoint.pidFile);
		const closed = await Promise.race([
			started.value.closed,
			Bun.sleep(2_000).then(() => "still running"),
		]);
		expect(closed).toBe("orphaned");
		expect(existsSync(t.endpoint.address)).toBe(false);
	});

	posixOnly(
		"an orphaned runtime also removes its short tmp socket dir",
		async () => {
			// A plugin data dir is often too deep for a Unix socket path, so the
			// socket falls back to a private dir under tmp that nothing else
			// would delete.
			const t = temp();
			const deep = join(t.dir, "d".repeat(120));
			const endpoint = resolveEndpoint({
				platform: process.platform,
				dir: deep,
				user: "test",
				version: "1.0.0",
				tmpDir: t.dir,
			});
			expect(dirname(endpoint.address)).not.toBe(dirname(endpoint.pidFile));
			const started = startRuntime(
				{ gate: fixedGate("allow") },
				{ endpoint, version: "1.0.0", idleTtlMs: 60_000, claimCheckMs: 50 },
			);
			if (!started.ok) throw new Error(JSON.stringify(started.error));
			runtimes.push(started.value);
			rmSync(deep, { recursive: true });
			const closed = await Promise.race([
				started.value.closed,
				Bun.sleep(2_000).then(() => "still running"),
			]);
			expect(closed).toBe("orphaned");
			expect(existsSync(endpoint.address)).toBe(false);
			expect(existsSync(dirname(endpoint.address))).toBe(false);
		},
	);

	test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"a pid file it cannot read for a moment is not a lost claim",
		async () => {
			// A transient read failure (EACCES, EMFILE under load) must not
			// take down a runtime that still holds its claim: only a missing
			// pid file or another holder's pid is a loss.
			const t = temp();
			const started = startRuntime(
				{ gate: fixedGate("allow") },
				{
					endpoint: t.endpoint,
					version: "1.0.0",
					idleTtlMs: 60_000,
					claimCheckMs: 50,
				},
			);
			if (!started.ok) throw new Error(JSON.stringify(started.error));
			runtimes.push(started.value);
			chmodSync(t.endpoint.pidFile, 0o000);
			const closed = await Promise.race([
				started.value.closed,
				Bun.sleep(500).then(() => "still running"),
			]);
			chmodSync(t.endpoint.pidFile, 0o600);
			expect(closed).toBe("still running");
			expect(existsSync(t.endpoint.address)).toBe(true);
		},
	);

	test("a runtime displaced from its pid file stops, leaving the successor's claim", async () => {
		const t = temp();
		const started = startRuntime(
			{ gate: fixedGate("allow") },
			{
				endpoint: t.endpoint,
				version: "1.0.0",
				idleTtlMs: 60_000,
				claimCheckMs: 50,
			},
		);
		if (!started.ok) throw new Error(JSON.stringify(started.error));
		runtimes.push(started.value);
		writeFileSync(
			t.endpoint.pidFile,
			JSON.stringify({ pid: process.ppid, at: Date.now() }),
		);
		const closed = await Promise.race([
			started.value.closed,
			Bun.sleep(2_000).then(() => "still running"),
		]);
		expect(closed).toBe("orphaned");
		expect(JSON.parse(readFileSync(t.endpoint.pidFile, "utf8")).pid).toBe(
			process.ppid,
		);
	});
});

/**
 * An endpoint whose runtime dir is too deep for a Unix socket path, so its
 * socket falls back to a private `maina-<digest>` dir under `tmpDir` (the
 * test's own short temp dir, so nothing lands in the shared TMPDIR).
 */
function deepEndpoint(t: TempEndpoint, version = "1.0.0") {
	const endpoint = resolveEndpoint({
		platform: process.platform,
		dir: join(t.dir, "d".repeat(120)),
		user: "test",
		version,
		tmpDir: t.dir,
	});
	expect(dirname(dirname(endpoint.address))).toBe(t.dir);
	return endpoint;
}

/** Sets `path`'s mtime a minute back. */
function age(path: string): void {
	const old = new Date(Date.now() - 60_000);
	utimesSync(path, old, old);
}

/** A `maina-<digest>` socket dir under `parent`, as a runtime left it. */
function leftSocketDir(
	parent: string,
	digest: string,
	owner: { pid: number; at: number } | null,
): string {
	const dir = join(parent, `maina-${digest}`);
	mkdirSync(dir, { mode: 0o700 });
	writeFileSync(join(dir, "rt-9.9.9.sock"), "");
	if (owner !== null) {
		writeFileSync(join(dir, "rt-9.9.9.sock.owner"), JSON.stringify(owner));
	}
	age(dir);
	return dir;
}

/** Runs `body` while looking at `path` fails with a passing error. */
function unreadable<T>(path: string, body: () => T): T {
	const real = fs.lstatSync;
	const spy = spyOn(fs, "lstatSync").mockImplementation(((
		...args: Parameters<typeof fs.lstatSync>
	) => {
		if (args[0] !== path) return real(...args);
		throw Object.assign(new Error("too many files"), { code: "EMFILE" });
	}) as typeof fs.lstatSync);
	try {
		return body();
	} finally {
		spy.mockRestore();
	}
}

describe("socket fallback dir (#641)", () => {
	posixOnly(
		"a runtime that stops removes its short tmp socket dir",
		async () => {
			const t = temp();
			const endpoint = deepEndpoint(t);
			const started = startRuntime(
				{ gate: fixedGate("allow") },
				{ endpoint, version: "1.0.0", idleTtlMs: 60_000 },
			);
			if (!started.ok) throw new Error(JSON.stringify(started.error));
			runtimes.push(started.value);
			expect(existsSync(dirname(endpoint.address))).toBe(true);
			started.value.stop();
			expect(await started.value.closed).toBe("stopped");
			expect(existsSync(endpoint.pidFile)).toBe(false);
			expect(existsSync(dirname(endpoint.address))).toBe(false);
		},
	);

	posixOnly("an idle runtime removes its short tmp socket dir", async () => {
		const t = temp();
		const endpoint = deepEndpoint(t);
		const started = startRuntime(
			{ gate: fixedGate("allow") },
			{ endpoint, version: "1.0.0", idleTtlMs: 100 },
		);
		if (!started.ok) throw new Error(JSON.stringify(started.error));
		runtimes.push(started.value);
		expect(await started.value.closed).toBe("idle");
		expect(existsSync(dirname(endpoint.address))).toBe(false);
	});

	posixOnly(
		"a daemon stopped by SIGTERM removes its short tmp socket dir",
		async () => {
			const t = temp();
			const endpoint = deepEndpoint(t);
			// The client makes the runtime dir (the daemon's cwd) before spawning.
			expect(ensureEndpointDirs(endpoint, process.platform).ok).toBe(true);
			const spawner = tracked(
				daemonSpawner({ endpoint, version: "1.0.0", idleTtlMs: 60_000 }),
			);
			const spawned = spawner.spawn();
			if (!spawned.ok) throw new Error(spawned.error.message);
			expect(
				await waitFor(
					async () => (await statusOf(endpoint.address, "1.0.0")) !== null,
					5000,
				),
			).toBe(true);
			process.kill(spawned.value.pid, "SIGTERM");
			expect(await waitFor(() => !isAlive(spawned.value.pid), 5000)).toBe(true);
			expect(existsSync(dirname(endpoint.address))).toBe(false);
		},
		15_000,
	);

	posixOnly(
		"a socket dir another version's runtime still serves from is kept",
		async () => {
			// The digest keys on the user and the runtime dir, not the version:
			// every version of one runtime dir shares the socket dir.
			const t = temp();
			const a = deepEndpoint(t, "1.0.0");
			const b = deepEndpoint(t, "1.1.0");
			expect(dirname(a.address)).toBe(dirname(b.address));
			const first = startRuntime(
				{ gate: fixedGate("allow") },
				{ endpoint: a, version: "1.0.0", idleTtlMs: 60_000 },
			);
			if (!first.ok) throw new Error(JSON.stringify(first.error));
			runtimes.push(first.value);
			const second = startRuntime(
				{ gate: fixedGate("allow") },
				{ endpoint: b, version: "1.1.0", idleTtlMs: 60_000 },
			);
			if (!second.ok) throw new Error(JSON.stringify(second.error));
			runtimes.push(second.value);
			first.value.stop();
			await first.value.closed;
			expect(existsSync(b.address)).toBe(true);
			expect(await statusOf(b.address, "1.1.0")).not.toBeNull();
			second.value.stop();
			await second.value.closed;
			expect(existsSync(dirname(b.address))).toBe(false);
		},
	);

	posixOnly(
		"a start sweeps socket dirs whose owner runtime is gone",
		async () => {
			const t = temp();
			const dead = leftSocketDir(t.dir, "0123456789ab", {
				pid: await deadPid(),
				at: Date.now(),
			});
			const empty = join(t.dir, "maina-ba9876543210");
			mkdirSync(empty, { mode: 0o700 });
			age(empty);
			const live = leftSocketDir(t.dir, "aaaaaaaaaaaa", {
				pid: process.pid,
				at: Date.now(),
			});
			const unmarked = leftSocketDir(t.dir, "bbbbbbbbbbbb", null);
			const fresh = join(t.dir, "maina-cccccccccccc");
			mkdirSync(fresh, { mode: 0o700 });
			const other = join(t.dir, "maina-rt-keep");
			mkdirSync(other);
			age(other);

			const endpoint = deepEndpoint(t);
			const started = startRuntime(
				{ gate: fixedGate("allow") },
				{ endpoint, version: "1.0.0", idleTtlMs: 60_000 },
			);
			if (!started.ok) throw new Error(JSON.stringify(started.error));
			runtimes.push(started.value);

			expect(existsSync(dead)).toBe(false);
			expect(existsSync(empty)).toBe(false);
			// A live owner, a socket of unknown owner, a dir a starting runtime
			// just made, and anything that is not a socket dir all stay.
			expect(existsSync(join(live, "rt-9.9.9.sock"))).toBe(true);
			expect(existsSync(join(unmarked, "rt-9.9.9.sock"))).toBe(true);
			expect(existsSync(fresh)).toBe(true);
			expect(existsSync(other)).toBe(true);
			expect(await statusOf(endpoint.address, "1.0.0")).not.toBeNull();
		},
	);

	posixOnly(
		"the socket dir a crashed runtime left is taken over by the next start",
		async () => {
			const t = temp();
			const endpoint = deepEndpoint(t);
			const socketDir = dirname(endpoint.address);
			mkdirSync(socketDir, { mode: 0o700 });
			writeFileSync(endpoint.address, "");
			writeFileSync(
				`${endpoint.address}.owner`,
				JSON.stringify({ pid: await deadPid(), at: Date.now() }),
			);
			const started = startRuntime(
				{ gate: fixedGate("allow") },
				{ endpoint, version: "1.0.0", idleTtlMs: 60_000 },
			);
			if (!started.ok) throw new Error(JSON.stringify(started.error));
			runtimes.push(started.value);
			expect(
				JSON.parse(readFileSync(`${endpoint.address}.owner`, "utf8")).pid,
			).toBe(process.pid);
			started.value.stop();
			await started.value.closed;
			expect(existsSync(socketDir)).toBe(false);
		},
	);

	posixOnly(
		"a start whose socket dir another runtime's exit removes mid-mark still serves",
		async () => {
			// Another version's runtime exiting removes the shared dir once it
			// is empty, which can land between this start making the dir and
			// writing its owner marker into it.
			const t = temp();
			const endpoint = deepEndpoint(t);
			const socketDir = dirname(endpoint.address);
			const real = fs.writeFileSync;
			let removed = false;
			const spy = spyOn(fs, "writeFileSync").mockImplementation(((
				path: fs.PathOrFileDescriptor,
				...rest: unknown[]
			) => {
				if (!removed && String(path).endsWith(".owner")) {
					removed = true;
					rmSync(socketDir, { recursive: true, force: true });
				}
				return (real as (...args: unknown[]) => void)(path, ...rest);
			}) as typeof fs.writeFileSync);
			let started: ReturnType<typeof startRuntime>;
			try {
				started = startRuntime(
					{ gate: fixedGate("allow") },
					{ endpoint, version: "1.0.0", idleTtlMs: 60_000 },
				);
			} finally {
				spy.mockRestore();
			}
			if (!started.ok) throw new Error(JSON.stringify(started.error));
			runtimes.push(started.value);
			expect(removed).toBe(true);
			expect(existsSync(`${endpoint.address}.owner`)).toBe(true);
			expect(await statusOf(endpoint.address, "1.0.0")).not.toBeNull();
		},
	);

	posixOnly(
		"a sweep never removes the socket of a runtime that starts meanwhile (#643)",
		async () => {
			const t = temp();
			const endpoint = deepEndpoint(t);
			const socketDir = dirname(endpoint.address);
			mkdirSync(socketDir, { mode: 0o700 });
			writeFileSync(endpoint.address, "");
			writeFileSync(
				`${endpoint.address}.owner`,
				JSON.stringify({ pid: await deadPid(), at: Date.now() }),
			);
			// Another runtime marks and serves right after the sweep has found
			// the old owner gone, and before the sweep removes the socket.
			const starter = `
				const { markSocketOwner } = await import(${JSON.stringify(join(import.meta.dir, "../registry.ts"))});
				const { writeFileSync } = await import("node:fs");
				const endpoint = ${JSON.stringify(endpoint)};
				const marked = markSocketOwner(endpoint, process.pid, Date.now());
				writeFileSync(endpoint.address, "live");
				process.exit(marked.ok ? 0 : 1);`;
			const real = fs.rmSync;
			let other: Bun.Subprocess | null = null;
			let met = false;
			const spy = spyOn(fs, "rmSync").mockImplementation(((
				path: fs.PathLike,
				options?: fs.RmOptions,
			) => {
				if (other === null && path === endpoint.address) {
					other = Bun.spawn([process.execPath, "-e", starter]);
					// Until it serves, or is seen waiting for this sweep.
					const deadline = Date.now() + 10_000;
					while (!met && Date.now() < deadline) {
						met =
							readFileSync(endpoint.address, "utf8") === "live" ||
							readdirSync(socketDir).some((n) => n.includes(".takeover."));
					}
				}
				real(path, options);
			}) as typeof fs.rmSync);
			try {
				sweepStaleSocketDirs(endpoint, Date.now());
			} finally {
				spy.mockRestore();
			}
			expect(met).toBe(true);
			expect(await (other as Bun.Subprocess | null)?.exited).toBe(0);
			expect(readFileSync(endpoint.address, "utf8")).toBe("live");
			expect(existsSync(`${endpoint.address}.owner`)).toBe(true);
		},
	);

	posixOnly(
		"a claimant that saw no takeover never removes one made since (#643)",
		async () => {
			const { endpoint } = temp();
			expect(ensureEndpointDirs(endpoint, process.platform).ok).toBe(true);
			writeFileSync(
				endpoint.spawnLock,
				JSON.stringify({ pid: await deadPid(), at: Date.now() }),
			);
			const marker = `${endpoint.spawnLock}.takeover`;
			const theirs = `${process.pid}-0a1b`;
			let taken = false;
			// Another claimant gets the marker once this one has looked.
			const take = (): void => {
				if (taken) return;
				taken = true;
				mkdirSync(marker);
				writeFileSync(join(marker, theirs), "");
			};
			const stat = fs.statSync;
			const rename = fs.renameSync;
			const spies = [
				spyOn(fs, "statSync").mockImplementation(((
					...args: Parameters<typeof fs.statSync>
				) => {
					try {
						return stat(...args);
					} finally {
						if (args[0] === marker) take();
					}
				}) as typeof fs.statSync),
				spyOn(fs, "renameSync").mockImplementation((from, to) => {
					if (to === marker) take();
					rename(from, to);
				}),
			];
			let acquired: boolean;
			try {
				acquired = acquireSpawnLock(endpoint, process.pid, Date.now());
			} finally {
				for (const spy of spies) spy.mockRestore();
			}
			expect(taken).toBe(true);
			expect(acquired).toBe(false);
			expect(existsSync(join(marker, theirs))).toBe(true);
			// Once the other claimant is gone, its marker is broken.
			fs.renameSync(
				join(marker, theirs),
				join(marker, `${await deadPid()}-0a1b`),
			);
			expect(acquireSpawnLock(endpoint, process.pid, Date.now())).toBe(true);
			expect(existsSync(marker)).toBe(false);
		},
	);

	posixOnly(
		"a takeover removes nothing but tokens of claimants that are gone (#643)",
		async () => {
			const { endpoint, dir } = temp();
			expect(ensureEndpointDirs(endpoint, process.platform).ok).toBe(true);
			const gone = await deadPid();
			writeFileSync(
				endpoint.spawnLock,
				JSON.stringify({ pid: gone, at: Date.now() }),
			);
			const marker = `${endpoint.spawnLock}.takeover`;
			const acquire = () => acquireSpawnLock(endpoint, process.pid, Date.now());

			// A link leads somewhere else: nothing there is touched.
			const elsewhere = join(dir, "elsewhere");
			mkdirSync(elsewhere);
			for (const name of ["notes.txt", `${gone}-0a1b`]) {
				writeFileSync(join(elsewhere, name), "");
			}
			symlinkSync(elsewhere, marker);
			expect(acquire()).toBe(false);
			// Nor when it cannot be told to be one right now.
			expect(unreadable(marker, acquire)).toBe(false);
			expect(readdirSync(elsewhere)).toHaveLength(2);
			rmSync(marker);

			// A token whose age cannot be read right now may be a live one's.
			mkdirSync(marker);
			const token = join(marker, `${process.pid}-0a1b`);
			writeFileSync(token, "");
			expect(unreadable(token, acquire)).toBe(false);
			expect(existsSync(token)).toBe(true);
		},
	);

	posixOnly("a sweep clears what a crashed sweep left behind", async () => {
		const t = temp();
		const endpoint = deepEndpoint(t);
		const owner = { pid: await deadPid(), at: Date.now() };
		const takeover = "rt-9.9.9.sock.owner.takeover";
		const mark = (dir: string, pid: number, name = takeover): void => {
			mkdirSync(join(dir, name), { recursive: true });
			writeFileSync(join(dir, name, `${pid}-0a1b`), "");
		};
		const held = leftSocketDir(t.dir, "0123456789ab", owner);
		mark(held, process.pid);
		const crashed = leftSocketDir(t.dir, "aaaaaaaaaaaa", owner);
		mark(crashed, owner.pid);
		// This one had already removed the socket and its owner file.
		const done = join(t.dir, "maina-bbbbbbbbbbbb");
		mark(done, owner.pid);
		// And this one had not put its marker in place yet.
		const early = leftSocketDir(t.dir, "cccccccccccc", owner);
		mark(early, owner.pid, `${takeover}.${owner.pid}-0a1b`);
		sweepStaleSocketDirs(endpoint, Date.now());
		expect(existsSync(join(held, "rt-9.9.9.sock"))).toBe(true);
		expect(existsSync(crashed)).toBe(false);
		expect(existsSync(done)).toBe(false);
		expect(existsSync(early)).toBe(false);
	});
});

describe("standalone runtime daemon (ADR 0045)", () => {
	posixOnly("from source, the daemon is daemon.ts run by bun", () => {
		expect(
			daemonCommand(
				"file:///repo/packages/runtime/src/lifecycle.ts",
				"/usr/local/bin/bun",
			),
		).toEqual(["/usr/local/bin/bun", "/repo/packages/runtime/src/daemon.ts"]);
	});

	test("in a compiled runtime, the daemon is the executable itself", () => {
		expect(daemonCommand("file:///$bunfs/root/maina", "/data/maina")).toEqual([
			"/data/maina",
			"runtime-daemon",
		]);
		expect(
			daemonCommand("file:///B:/~BUN/root/maina.exe", "C:\\data\\maina.exe"),
		).toEqual(["C:\\data\\maina.exe", "runtime-daemon"]);
	});

	// #564: on Windows, bun gives a compiled module's URL with `~` escaped.
	// Taken for a source file, the hook spawned `maina.exe B:\~BUN\root\
	// daemon.ts`, which is no mode at all, and every hook timed out.
	test("a compiled runtime is recognised with its URL escaped", () => {
		for (const url of [
			"file:///B:/%7EBUN/root/maina.exe",
			"file:///B:/%7eBUN/root/maina.exe",
			"file:///%24bunfs/root/maina",
		]) {
			expect(isCompiledModule(url)).toBe(true);
		}
		expect(
			daemonCommand("file:///B:/%7EBUN/root/maina.exe", "C:\\data\\maina.exe"),
		).toEqual(["C:\\data\\maina.exe", "runtime-daemon"]);
		expect(isCompiledModule("file:///C:/%7Euser/maina/lifecycle.ts")).toBe(
			false,
		);
	});

	test("the standalone entry's runtime-daemon mode serves the runtime", async () => {
		const t = temp();
		const ok = ensureEndpointDirs(t.endpoint, process.platform);
		expect(ok.ok).toBe(true);
		const main = join(import.meta.dir, "..", "standalone", "main.ts");
		const proc = Bun.spawn(
			[
				process.execPath,
				main,
				"runtime-daemon",
				"--address",
				t.endpoint.address,
				"--pid-file",
				t.endpoint.pidFile,
				"--spawn-lock",
				t.endpoint.spawnLock,
				"--version",
				"1.0.0",
				"--idle-ttl-ms",
				"10000",
			],
			{ stdio: ["ignore", "ignore", "ignore"] },
		);
		daemons.push(proc.pid);
		expect(
			await waitFor(
				async () => (await statusOf(t.endpoint.address, "1.0.0")) !== null,
				5000,
			),
		).toBe(true);
		expect((await statusOf(t.endpoint.address, "1.0.0"))?.pid).toBe(proc.pid);
	}, 15_000);
});

describe("background loop", () => {
	test("runs its task again after the delay the task returns, never two at once", async () => {
		let running = 0;
		let overlapped = false;
		const starts: number[] = [];
		const loop = startLoop(async () => {
			running++;
			if (running > 1) overlapped = true;
			starts.push(performance.now());
			await Bun.sleep(5);
			running--;
			return 20;
		});
		expect(await waitFor(async () => starts.length >= 3, 2000)).toBe(true);
		loop.stop();
		expect(overlapped).toBe(false);
		const gaps = starts.slice(1).map((t, i) => t - (starts[i] ?? 0));
		expect(gaps.every((g) => g >= 20)).toBe(true);
	});

	test("stop ends it, even with a run in flight", async () => {
		let runs = 0;
		const loop = startLoop(async () => {
			runs++;
			await Bun.sleep(20);
			return 0;
		});
		await Bun.sleep(5);
		loop.stop();
		await Bun.sleep(60);
		expect(runs).toBe(1);
	});

	test("stop aborts what the run in flight is waiting for", async () => {
		let gaveUp = false;
		const loop = startLoop(async (signal) => {
			await new Promise<void>((resolve) => {
				signal.addEventListener("abort", () => resolve());
			});
			gaveUp = true;
			return 0;
		});
		await Bun.sleep(5);
		expect(gaveUp).toBe(false);
		loop.stop();
		await Bun.sleep(5);
		expect(gaveUp).toBe(true);
	});

	test("a task that fails is reported and the loop carries on", async () => {
		const errors: unknown[] = [];
		let runs = 0;
		const loop = startLoop(
			async () => {
				runs++;
				if (runs === 1) throw new Error("boom");
				return 5;
			},
			{ onError: (e) => errors.push(e), errorDelayMs: 5 },
		);
		expect(await waitFor(async () => runs >= 3, 2000)).toBe(true);
		loop.stop();
		expect(errors).toHaveLength(1);
	});

	test("defers the first run when initialDelayMs is given", async () => {
		let ranAt: number | undefined;
		const start = performance.now();
		const loop = startLoop(
			async () => {
				ranAt = performance.now() - start;
				return 1_000;
			},
			{ initialDelayMs: 60 },
		);
		await Bun.sleep(25);
		expect(ranAt).toBeUndefined();
		expect(await waitFor(async () => ranAt !== undefined, 1000)).toBe(true);
		loop.stop();
		expect(ranAt).toBeGreaterThanOrEqual(50);
	});
});
