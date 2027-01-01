/**
 * Runtime registry: where a runtime lives on disk (ADR 0044).
 *
 * One runtime per user per version. `resolveEndpoint` derives, from the
 * runtime dir, the user and the version, the IPC address (a Unix socket, or a
 * named pipe on Windows), the pid file the running runtime holds, and the
 * spawn lock clients take so only one of them starts a daemon.
 *
 * The pid file is the runtime's exclusivity claim. A claim is stale, and is
 * taken over, when its process is gone or when it was written before the last
 * boot (so a pid reused after a reboot never blocks a start).
 */

import { createHash, randomUUID } from "node:crypto";
import {
	chmodSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir, uptime, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Result } from "@mainahq/core";

export type Endpoint = Readonly<{
	/** Unix socket path, or `\\.\pipe\...` on Windows. */
	address: string;
	/** Held by the running runtime for its lifetime. */
	pidFile: string;
	/** Held by the one client that is spawning the runtime. */
	spawnLock: string;
}>;

type EndpointInputs = Readonly<{
	platform: NodeJS.Platform;
	/** Per-user runtime dir; see `defaultRuntimeDir`. */
	dir: string;
	user: string;
	version: string;
	/** Short fallback dir for sockets whose path would be too long. */
	tmpDir: string;
}>;

/** `sun_path` holds 104 bytes on macOS (108 on Linux), including the NUL. */
const MAX_SOCKET_PATH_BYTES = 103;

/** Keep only characters that are safe in a file or pipe name. */
const safeName = (value: string): string =>
	value.replace(/[^A-Za-z0-9._-]/g, "_") || "_";

/** The name of a fallback socket dir: `maina-<12 hex digest>`. */
const SOCKET_DIR_NAME = /^maina-[0-9a-f]{12}$/;

export function resolveEndpoint(inputs: EndpointInputs): Endpoint {
	const { platform, dir, tmpDir } = inputs;
	const user = safeName(inputs.user);
	const version = safeName(inputs.version);
	const base = `rt-${version}`;
	const pidFile = join(dir, `${base}.pid`);
	const spawnLock = join(dir, `${base}.lock`);
	if (platform === "win32") {
		return {
			address: `\\\\.\\pipe\\maina-${user}-${version}`,
			pidFile,
			spawnLock,
		};
	}
	const socket = join(dir, `${base}.sock`);
	if (Buffer.byteLength(socket) <= MAX_SOCKET_PATH_BYTES) {
		return { address: socket, pidFile, spawnLock };
	}
	const digest = createHash("sha256")
		.update(`${user}\0${dir}`)
		.digest("hex")
		.slice(0, 12);
	// A private per-user dir under tmp, never the shared tmp dir itself:
	// `ensureEndpointDirs` creates it 0700 and refuses one it does not own.
	return {
		address: join(tmpDir, `maina-${digest}`, `${base}.sock`),
		pidFile,
		spawnLock,
	};
}

/**
 * Under a host plugin, `run/` in the plugin's data dir (`PLUGIN_DATA`, else
 * `CLAUDE_PLUGIN_DATA`, as the launcher picks it): uninstalling the plugin
 * deletes that dir, and with it everything the runtime keeps (#341).
 * Otherwise `$XDG_RUNTIME_DIR/maina` when set, else `~/.maina/run`.
 */
export function defaultRuntimeDir(
	env: Readonly<Record<string, string | undefined>>,
	home: string,
): string {
	const pluginData = env.PLUGIN_DATA || env.CLAUDE_PLUGIN_DATA;
	if (pluginData) return join(pluginData, "run");
	const xdg = env.XDG_RUNTIME_DIR;
	return xdg ? join(xdg, "maina") : join(home, ".maina", "run");
}

/** This machine user's endpoint for `version`, in the default runtime dir. */
export function userEndpoint(
	env: Readonly<Record<string, string | undefined>>,
	version: string,
): Endpoint {
	return resolveEndpoint({
		platform: process.platform,
		dir: defaultRuntimeDir(env, homedir()),
		user: userInfo().username,
		version,
		tmpDir: tmpdir(),
	});
}

export type RegistryError = Readonly<{ kind: "io_error"; message: string }>;

const message = (err: unknown): string =>
	err instanceof Error ? err.message : String(err);

const errorCode = (err: unknown): string | undefined =>
	typeof err === "object" && err !== null && "code" in err
		? String((err as { code: unknown }).code)
		: undefined;

/**
 * Checks that `dir` is private to this user: a real directory (not a
 * symlink), owned by this uid, with no group or other access. A loose dir of
 * ours is tightened to 0700. Anything else is an error, because whoever
 * controls the socket's dir can bind a socket that answers for the runtime.
 */
function ensurePrivateDir(dir: string): string | null {
	const stat = lstatSync(dir);
	if (!stat.isDirectory()) return `${dir} is not a directory`;
	const uid = process.getuid?.();
	if (uid !== undefined && stat.uid !== uid) {
		return `${dir} is not owned by this user`;
	}
	if ((stat.mode & 0o077) !== 0) chmodSync(dir, 0o700);
	return null;
}

/**
 * Creates the dirs an endpoint lives in, private to the user, and checks
 * that the socket's dir is private (see `ensurePrivateDir`).
 */
export function ensureEndpointDirs(
	endpoint: Endpoint,
	platform: NodeJS.Platform,
): Result<void, RegistryError> {
	const dirs = new Set([dirname(endpoint.pidFile)]);
	if (platform !== "win32") dirs.add(dirname(endpoint.address));
	try {
		for (const dir of dirs) mkdirSync(dir, { recursive: true, mode: 0o700 });
		const refused =
			platform === "win32" ? null : ensurePrivateDir(dirname(endpoint.address));
		return refused === null
			? { ok: true, value: undefined }
			: { ok: false, error: { kind: "io_error", message: refused } };
	} catch (err) {
		return { ok: false, error: { kind: "io_error", message: message(err) } };
	}
}

function processAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		// EPERM: the process exists but belongs to someone else.
		return errorCode(err) === "EPERM";
	}
}

type Holder = Readonly<{ pid: number; at: number }>;

/** A lock file that is still being written reads as empty for a moment. */
const FRESH_UNREADABLE_MS = 2000;

const readHolder = (path: string): Holder | null => {
	try {
		const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
		if (typeof parsed !== "object" || parsed === null) return null;
		const { pid, at } = parsed as Record<string, unknown>;
		return typeof pid === "number" && typeof at === "number"
			? { pid, at }
			: null;
	} catch {
		return null;
	}
};

/**
 * Whether something other than a dir, such as a link to one, may be at
 * `path`. False once nothing is there; one that cannot be read may be one.
 */
const maybeNoDir = (path: string): boolean => {
	try {
		return !lstatSync(path).isDirectory();
	} catch (err) {
		return errorCode(err) !== "ENOENT";
	}
};

/** The names in `dir`; none when it cannot be read. */
const readNames = (dir: string): readonly string[] => {
	try {
		return readdirSync(dir);
	} catch {
		return [];
	}
};

const ageMs = (path: string, now: number): number => {
	try {
		return now - statSync(path).mtimeMs;
	} catch {
		return Number.POSITIVE_INFINITY;
	}
};

type HoldCheck = (holder: Holder, now: number) => boolean;

/** Wall-clock time of the last boot, in ms. */
const bootTime = (now: number): number => now - uptime() * 1000;

/** A pid file is live while its process runs and it post-dates the last boot. */
const pidFileHeld: HoldCheck = (holder, now) =>
	processAlive(holder.pid) && holder.at >= bootTime(now) - 1000;

type HeldError = Readonly<{ kind: "held"; pid: number }>;
type Claim = Result<null, HeldError | RegistryError>;

const CLAIMED: Claim = { ok: true, value: null };
const heldBy = (pid: number): Claim => ({
	ok: false,
	error: { kind: "held", pid },
});

/** Creates `path` only if it does not exist; false when it already does. */
function writeClaim(path: string, pid: number, now: number): boolean {
	try {
		writeFileSync(path, JSON.stringify({ pid, at: now }), {
			flag: "wx",
			mode: 0o600,
		});
		return true;
	} catch (err) {
		if (errorCode(err) === "EEXIST") return false;
		throw err;
	}
}

type ClaimState =
	| Readonly<{ state: "absent" }>
	| Readonly<{ state: "held"; pid: number }>
	| Readonly<{ state: "stale" }>;

function inspectClaim(
	path: string,
	now: number,
	isHeld: HoldCheck,
): ClaimState {
	const holder = readHolder(path);
	if (holder !== null) {
		return isHeld(holder, now)
			? { state: "held", pid: holder.pid }
			: { state: "stale" };
	}
	const age = ageMs(path, now);
	if (age === Number.POSITIVE_INFINITY) return { state: "absent" };
	return age < FRESH_UNREADABLE_MS
		? { state: "held", pid: 0 }
		: { state: "stale" };
}

const TAKEOVER_SUFFIX = ".takeover";

/** A takeover token: `<pid>-<uuid>` of the claimant that made it. */
const TAKEOVER_TOKEN = /^(\d+)-[0-9a-f-]+$/;

/**
 * Whether `path`, a token or a dir named after one, is a crashed claimant's:
 * like a stale pid file, its process is gone or it is from before the boot.
 * Anything that is no token, or cannot be read right now, is not.
 */
function tokenStale(path: string, token: string, now: number): boolean {
	const pid = Number(TAKEOVER_TOKEN.exec(token)?.[1]);
	if (Number.isNaN(pid)) return false;
	try {
		return !pidFileHeld({ pid, at: lstatSync(path).mtimeMs }, now);
	} catch {
		return false;
	}
}

/** Removes `dir` when it is empty; anything else leaves it. */
function removeEmptyDir(dir: string): void {
	try {
		rmdirSync(dir);
	} catch {
		// Not empty (someone else's now) or already gone.
	}
}

/**
 * Moves `staged`, a dir holding one claimant's token, to `marker`; false when
 * another claimant's is there. A rename replaces an empty dir at most, so of
 * several claimants one gets it.
 */
function moveIntoPlace(staged: string, marker: string): boolean {
	try {
		renameSync(staged, marker);
		return true;
	} catch (err) {
		if (errorCode(err) === "ENOENT") throw err;
		return false;
	}
}

/**
 * Runs `body` while this process alone holds `path`'s takeover marker
 * (`<path>.takeover`); null, without running it, while another one does.
 * Throws when the marker cannot be made.
 *
 * The marker is a dir holding its owner's token, a name used only once. A
 * marker whose owner crashed is broken, and a marker released, by removing
 * that token by name, so nobody can remove a marker that changed hands since
 * they looked. A live owner keeps it however long it takes: one paused in
 * `body` still finds itself alone when it goes on.
 */
function underTakeover<T>(path: string, now: number, body: () => T): T | null {
	const marker = `${path}${TAKEOVER_SUFFIX}`;
	const token = `${process.pid}-${randomUUID()}`;
	const staged = `${marker}.${token}`;
	mkdirSync(staged, { mode: 0o700 });
	try {
		writeFileSync(join(staged, token), "", { mode: 0o600 });
		if (!moveIntoPlace(staged, marker)) {
			// Never through a link: only a marker's own tokens are removed.
			if (maybeNoDir(marker)) return null;
			for (const other of readNames(marker)) {
				if (!tokenStale(join(marker, other), other, now)) continue;
				rmSync(join(marker, other), { force: true });
			}
			// Windows renames onto no dir at all, not even an empty one.
			removeEmptyDir(marker);
			if (!moveIntoPlace(staged, marker)) return null;
		}
		try {
			return body();
		} finally {
			rmSync(join(marker, token), { force: true });
			removeEmptyDir(marker);
		}
	} finally {
		rmSync(staged, { recursive: true, force: true });
	}
}

/**
 * Creates `path` exclusively with `{ pid, at }`. When it already exists and
 * `isHeld` says the holder is still valid, returns the holder's pid.
 *
 * A stale claim is taken over under an exclusive marker directory
 * (`<path>.takeover`), and only a marker holder ever removes a claim. Since
 * `wx` never replaces an existing claim, the claim a marker holder re-reads
 * as stale cannot change before it removes it, so two claimants can never
 * both remove the old claim and both succeed.
 */
function claimExclusive(
	path: string,
	pid: number,
	now: number,
	isHeld: HoldCheck,
): Claim {
	try {
		if (writeClaim(path, pid, now)) return CLAIMED;
		const seen = inspectClaim(path, now, isHeld);
		if (seen.state === "held") return heldBy(seen.pid);
		const taken = underTakeover(path, now, (): Claim => {
			const current = inspectClaim(path, now, isHeld);
			if (current.state === "held") return heldBy(current.pid);
			if (current.state === "stale") rmSync(path, { force: true });
			return writeClaim(path, pid, now)
				? CLAIMED
				: heldBy(readHolder(path)?.pid ?? 0);
		});
		return taken ?? heldBy(0);
	} catch (err) {
		return { ok: false, error: { kind: "io_error", message: message(err) } };
	}
}

/** Removes `path` if `pid` still holds it. Best effort: never throws. */
function releaseExclusive(path: string, pid: number): void {
	try {
		if (readHolder(path)?.pid === pid) rmSync(path, { force: true });
	} catch {
		// Left behind; the next claimant sees a dead holder and takes over.
	}
}

export type ClaimError =
	| Readonly<{ kind: "already_running"; pid: number }>
	| RegistryError;

/** Claims the endpoint for the runtime process `pid`. */
export function claimPidFile(
	endpoint: Endpoint,
	pid: number,
	now: number,
): Result<null, ClaimError> {
	const claimed = claimExclusive(endpoint.pidFile, pid, now, pidFileHeld);
	if (claimed.ok) return claimed;
	const { error } = claimed;
	return error.kind === "held"
		? { ok: false, error: { kind: "already_running", pid: error.pid } }
		: { ok: false, error };
}

/** True while `pid` still holds the endpoint's pid file. */
export function holdsPidFile(endpoint: Endpoint, pid: number): boolean {
	return readHolder(endpoint.pidFile)?.pid === pid;
}

/**
 * True once `pid` has certainly lost the endpoint's pid file: it is gone, or
 * it names another process. A file that cannot be read right now (EACCES,
 * EMFILE) is not a loss, so a transient error never stops a live runtime.
 */
export function lostPidFile(endpoint: Endpoint, pid: number): boolean {
	const holder = readHolder(endpoint.pidFile);
	if (holder !== null) return holder.pid !== pid;
	try {
		statSync(endpoint.pidFile);
		return false;
	} catch (err) {
		const code = errorCode(err);
		return code === "ENOENT" || code === "ENOTDIR";
	}
}

export function releasePidFile(endpoint: Endpoint, pid: number): void {
	releaseExclusive(endpoint.pidFile, pid);
}

/** A spawn should never take this long; an older lock is abandoned. */
const SPAWN_LOCK_STALE_MS = 10_000;

const spawnLockHeld: HoldCheck = (holder, now) =>
	processAlive(holder.pid) && now - holder.at < SPAWN_LOCK_STALE_MS;

/** True when this client now holds the spawn lock. */
export function acquireSpawnLock(
	endpoint: Endpoint,
	pid: number,
	now: number,
): boolean {
	return claimExclusive(endpoint.spawnLock, pid, now, spawnLockHeld).ok;
}

export function releaseSpawnLock(endpoint: Endpoint, pid: number): void {
	releaseExclusive(endpoint.spawnLock, pid);
}

/*
 * Fallback socket dirs (#641). A socket too long for `sun_path` lives in a
 * `maina-<digest>` dir under tmp, shared by every version of one runtime
 * dir. Each runtime serving from one marks its socket with an owner file
 * (`<socket>.owner`, `{ pid, at }` like the pid file). On a clean exit the
 * runtime removes its marker, and the dir once empty; a start sweeps the
 * dirs whose runtimes are gone (a crash, a SIGKILL). An owner file is
 * written, and swept with its socket, only under its takeover marker, so a
 * sweep never removes the socket of a runtime that marked it meanwhile (#643).
 */

/** How old an empty socket dir must be before a sweep removes it. */
const EMPTY_SOCKET_DIR_GRACE_MS = 10_000;

const OWNER_SUFFIX = ".owner";

/** A takeover marker of an owner file that was not in place yet. */
const STAGED_TAKEOVER = /\.owner\.takeover\.(\d+-[0-9a-f-]+)$/;

const ownerFile = (endpoint: Endpoint): string =>
	`${endpoint.address}${OWNER_SUFFIX}`;

/** The endpoint's fallback socket dir under tmp, or null when it has none. */
function fallbackSocketDir(endpoint: Endpoint): string | null {
	if (process.platform === "win32") return null;
	const dir = dirname(endpoint.address);
	if (dir === dirname(endpoint.pidFile)) return null;
	return SOCKET_DIR_NAME.test(basename(dir)) ? dir : null;
}

/** How many times a mark remakes a socket dir removed under it. */
const MARK_ATTEMPTS = 3;

/** How often a mark looks again while a sweep holds its owner file. */
const MARK_POLL_MS = 5;

/** How long a mark waits for such a sweep before the start fails. */
const MARK_WAIT_MS = 5000;

/**
 * Writes the owner file, waiting for a sweep that is looking at it. Such a
 * sweep is done at once; one that is paused fails the mark in the end.
 */
function writeOwner(path: string, pid: number, now: number): void {
	for (let waited = 0; ; waited += MARK_POLL_MS) {
		const written = underTakeover(path, now + waited, () => {
			writeFileSync(path, JSON.stringify({ pid, at: now }), { mode: 0o600 });
			return true;
		});
		if (written) return;
		if (waited >= MARK_WAIT_MS) throw new Error(`${path} is locked`);
		Bun.sleepSync(MARK_POLL_MS);
	}
}

/**
 * Marks the endpoint's fallback socket dir as served by `pid`, which holds
 * the endpoint's pid file, so the marker is its own to overwrite. The dir is
 * made again first, and again when it vanishes before the marker lands: a
 * sweep, or another version's runtime exiting, removes it while it is empty.
 */
export function markSocketOwner(
	endpoint: Endpoint,
	pid: number,
	now: number,
): Result<void, RegistryError> {
	if (fallbackSocketDir(endpoint) === null) {
		return { ok: true, value: undefined };
	}
	let failure: RegistryError = { kind: "io_error", message: "not marked" };
	for (let attempt = 0; attempt < MARK_ATTEMPTS; attempt++) {
		const dirs = ensureEndpointDirs(endpoint, process.platform);
		if (!dirs.ok) return dirs;
		try {
			writeOwner(ownerFile(endpoint), pid, now);
			return { ok: true, value: undefined };
		} catch (err) {
			failure = { kind: "io_error", message: message(err) };
			if (errorCode(err) !== "ENOENT") break;
		}
	}
	return { ok: false, error: failure };
}

/**
 * Removes `pid`'s owner marker, then the fallback socket dir if nothing else
 * is left in it. Best effort: never throws.
 */
export function releaseSocketDir(endpoint: Endpoint, pid: number): void {
	const dir = fallbackSocketDir(endpoint);
	if (dir === null) return;
	releaseExclusive(ownerFile(endpoint), pid);
	removeEmptyDir(dir);
}

/**
 * Sweeps one socket dir: each socket whose owner is gone goes with its
 * marker, and the dir goes once empty. An empty dir younger than the grace
 * is kept, since a runtime that is starting has just made it.
 */
function sweepSocketDir(dir: string, now: number): void {
	const stat = lstatSync(dir);
	if (!stat.isDirectory()) return;
	const uid = process.getuid?.();
	if (uid !== undefined && stat.uid !== uid) return;
	const settled = now - stat.mtimeMs >= EMPTY_SOCKET_DIR_GRACE_MS;
	// A takeover marker counts too: one whose claimant crashed goes with it.
	const names = readdirSync(dir);
	for (const name of names) {
		const token = STAGED_TAKEOVER.exec(name)?.[1];
		if (token === undefined || !tokenStale(join(dir, name), token, now)) {
			continue;
		}
		rmSync(join(dir, name), { recursive: true, force: true });
	}
	const owners = new Set(
		names
			.map((name) =>
				name.endsWith(TAKEOVER_SUFFIX)
					? name.slice(0, -TAKEOVER_SUFFIX.length)
					: name,
			)
			.filter((name) => name.endsWith(OWNER_SUFFIX)),
	);
	let swept = false;
	for (const name of owners) {
		const owner = join(dir, name);
		const cleared = underTakeover(owner, now, () => {
			const { state } = inspectClaim(owner, now, pidFileHeld);
			if (state === "stale") {
				rmSync(owner.slice(0, -OWNER_SUFFIX.length), { force: true });
				rmSync(owner, { force: true });
			}
			return state !== "held";
		});
		swept ||= cleared === true;
	}
	if ((swept || settled) && readdirSync(dir).length === 0) {
		removeEmptyDir(dir);
	}
}

/**
 * Removes the fallback socket dirs beside the endpoint's whose runtimes are
 * gone. A socket without an owner marker is left alone. Best effort: never
 * throws.
 */
export function sweepStaleSocketDirs(endpoint: Endpoint, now: number): void {
	const own = fallbackSocketDir(endpoint);
	if (own === null) return;
	const parent = dirname(own);
	let names: string[];
	try {
		names = readdirSync(parent);
	} catch {
		return;
	}
	for (const name of names) {
		if (!SOCKET_DIR_NAME.test(name)) continue;
		try {
			sweepSocketDir(join(parent, name), now);
		} catch {
			// Gone meanwhile, or not ours to read: the next start looks again.
		}
	}
}
