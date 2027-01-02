/**
 * maina's gate in OpenCode (mainahq/maina#664): the plugin and its launcher
 * in the user's OpenCode config dir.
 *
 *   plugins/maina.js      the plugin, which OpenCode 1 and 2 load by itself
 *   maina/launcher/       the launcher every host plugin bundles, with the
 *                         manifest of the runtime this CLI was released with
 *
 * OpenCode has no marketplace that installs from a repository, so `maina
 * setup` writes these and `maina doctor` checks them. They go in the user's
 * config dir only: a plugin in a repository's `.opencode` runs for whoever
 * opens it, so maina never adds one there, and doctor names any it finds.
 */

/// <reference path="../text-imports.d.ts" />

import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Result } from "@mainahq/core";
import launchPs1 from "@mainahq/runtime/launcher/launch.ps1" with {
	type: "text",
};
import launchSh from "@mainahq/runtime/launcher/launch.sh" with {
	type: "text",
};
import keyPem from "@mainahq/runtime/launcher/release.pub.pem" with {
	type: "text",
};
import keyXml from "@mainahq/runtime/launcher/release.pub.xml" with {
	type: "text",
};
import plugin from "@mainahq/runtime/opencode/maina.js" with { type: "text" };
import type { HostFs } from "./apply";

/** Each file but the manifest, by its path in the config dir. */
const FILES: readonly (readonly [string, string])[] = [
	["maina/launcher/launch.sh", launchSh],
	["maina/launcher/launch.ps1", launchPs1],
	["maina/launcher/release.pub.pem", keyPem],
	// bun-types gives every `.xml` import the type of a parsed document.
	["maina/launcher/release.pub.xml", keyXml as unknown as string],
	// Last, so OpenCode never loads the plugin without its launcher.
	["plugins/maina.js", plugin],
];

const MANIFEST = "maina/launcher/manifest.json";

/** What the plugin file starts with, so setup never replaces another's. */
const MARKER = "// The maina plugin for OpenCode";

/**
 * OpenCode's user config dir. `$XDG_CONFIG_HOME` only applies to the real
 * home: a test's fake home must never reach real files.
 */
export function opencodeDir(
	home: string,
	env: Readonly<Record<string, string | undefined>> = process.env,
): string {
	const xdg = home === homedir() ? env.XDG_CONFIG_HOME : undefined;
	return join(xdg || join(home, ".config"), "opencode");
}

/** Whether OpenCode is installed: its config dir, or its command. */
export function hasOpencode(
	home: string,
	which: (cmd: string) => string | null = (cmd) => Bun.which(cmd),
): boolean {
	return (
		existsSync(opencodeDir(home)) ||
		(home === homedir() && which("opencode") !== null)
	);
}

/** An artifact as the launchers read it: each field alone on its line. */
const ARTIFACT =
	/^ {4}"[a-z0-9-]+": \{\n {6}"url": "https:\/\/[^"\\]+",\n {6}"sha256": "[0-9a-f]{64}",\n {6}"signature": "[A-Za-z0-9+/=]+"\n {4}\}/gm;

/**
 * The runtime version a launcher manifest pins, when the launchers can
 * install it: they read the layout the release writes, not any JSON.
 */
function pinnedVersion(manifest: string | null): string | undefined {
	if (manifest === null) return undefined;
	try {
		const { version, artifacts } = JSON.parse(manifest);
		const named = Object.keys(artifacts).length;
		return typeof version === "string" &&
			manifest.includes(`\n  "version": ${JSON.stringify(version)},\n`) &&
			named > 0 &&
			manifest.match(ARTIFACT)?.length === named
			? version
			: undefined;
	} catch {
		return undefined;
	}
}

/** The signed manifest published with runtime `version`. */
export type FetchManifest = (version: string) => Promise<Result<string>>;

/** How long setup waits for the manifest. */
const FETCH_TIMEOUT_MS = 10_000;

/**
 * From the release this CLI was published with. The launcher checks the
 * runtime it names against the release key, so the manifest is not trusted.
 */
export const fetchManifest: FetchManifest = async (version) => {
	const url = `https://github.com/mainahq/maina/releases/download/runtime-v${version}/manifest.json`;
	try {
		const response = await fetch(url, {
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
		});
		return response.ok
			? { ok: true, value: await response.text() }
			: { ok: false, error: `HTTP ${response.status}` };
	} catch (e) {
		return { ok: false, error: e instanceof Error ? e.message : String(e) };
	}
};

/**
 * Writes the plugin and its launcher, and returns the files it changed: none
 * when they are in place at `version`, without touching the network. Without
 * a manifest it writes nothing, since a launcher with no runtime to install
 * would ask about every action.
 */
export async function installOpencode(
	options: Readonly<{
		dir: string;
		version: string;
		fs: HostFs;
		fetchManifest: FetchManifest;
	}>,
): Promise<Result<readonly string[]>> {
	const { dir, version, fs } = options;
	const at = (path: string) => join(dir, ...path.split("/"));

	const current = new Map<string, string | null>();
	for (const path of [MANIFEST, ...FILES.map(([file]) => file)]) {
		const read = fs.read(at(path));
		// Unreadable is not missing: nothing is written over it.
		if (!read.ok) return read;
		current.set(path, read.value);
	}
	const existing = current.get("plugins/maina.js") ?? null;
	if (existing !== null && !existing.startsWith(MARKER)) {
		return {
			ok: false,
			error: `${at("plugins/maina.js")} is not maina's plugin, so it was left alone`,
		};
	}
	let manifest = current.get(MANIFEST) ?? null;
	if (pinnedVersion(manifest) !== version) {
		const fetched = await options.fetchManifest(version);
		if (!fetched.ok || pinnedVersion(fetched.value) !== version) {
			return {
				ok: false,
				error: `no signed runtime for ${version} could be read from its release (${fetched.ok ? "unusable manifest" : fetched.error}); run maina setup again once it can`,
			};
		}
		manifest = fetched.value;
	}
	const written: string[] = [];
	for (const [path, content] of [
		[MANIFEST, manifest ?? ""] as const,
		...FILES,
	]) {
		if (current.get(path) === content) continue;
		const done = fs.write(at(path), content);
		if (!done.ok) return done;
		written.push(at(path));
	}
	return { ok: true, value: written };
}

// ── Doctor ──────────────────────────────────────────────────────────────────

export type OpencodeHealth = Readonly<{
	/** OpenCode's user config dir. */
	dir: string;
	/** `changed`: not the files this maina installs, or no runtime to run. */
	gate: "installed" | "changed" | "missing";
	/** The runtime the plugin's launcher pins. */
	version: string | null;
	/** Plugins and tools the repository itself ships, by path from its root. */
	repoPlugins: readonly string[];
}>;

const listDir = (dir: string): readonly string[] => {
	try {
		return readdirSync(dir).sort();
	} catch {
		return [];
	}
};

/** A non-empty `plugin` (OpenCode 1) or `plugins` (OpenCode 2) list. */
const NAMES_PLUGINS = /"plugins?"\s*:\s*\[\s*[^\]\s]/;

/** What in the repository makes OpenCode load its code. */
function repoPlugins(cwd: string, fs: HostFs): readonly string[] {
	const files = ["plugin", "plugins", "tool", "tools"].flatMap((dir) =>
		listDir(join(cwd, ".opencode", dir)).map(
			(name) => `.opencode/${dir}/${name}`,
		),
	);
	const configs = ["", ".opencode/"]
		.flatMap((dir) => [`${dir}opencode.json`, `${dir}opencode.jsonc`])
		.filter((path) => {
			const text = fs.read(join(cwd, ...path.split("/")));
			return text.ok && text.value !== null && NAMES_PLUGINS.test(text.value);
		});
	return [...files, ...configs];
}

/** The OpenCode adapter's state, or null where OpenCode is not installed. */
export function opencodeHealth(
	options: Readonly<{ home: string; cwd: string; fs: HostFs }>,
): OpencodeHealth | null {
	const { home, cwd, fs } = options;
	if (!hasOpencode(home)) return null;
	const dir = opencodeDir(home);
	const read = (path: string): string | null => {
		const text = fs.read(join(dir, ...path.split("/")));
		return text.ok ? text.value : null;
	};
	const version = pinnedVersion(read(MANIFEST)) ?? null;
	const gate =
		read("plugins/maina.js") === null
			? "missing"
			: version !== null && FILES.every(([path, text]) => read(path) === text)
				? "installed"
				: "changed";
	return { dir, gate, version, repoPlugins: repoPlugins(cwd, fs) };
}

/** The health as doctor prints it. */
export function formatOpencode(health: OpencodeHealth): string {
	const state = {
		installed: `✓ gate installed, runtime ${health.version}`,
		changed: "✗ gate changed or from another version — fix: maina setup",
		missing:
			"✗ no gate: OpenCode runs tools without asking maina — fix: maina setup",
	}[health.gate];
	return [
		`  OpenCode  ${state}`,
		...(health.repoPlugins.length === 0
			? []
			: [
					`  ! this repository loads its own OpenCode plugins or tools (${health.repoPlugins.join(", ")}). They run inside OpenCode, unchecked by maina: read them before you open it there.`,
				]),
	].join("\n");
}
