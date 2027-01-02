/**
 * The `inventory` event (#591, spec §6.3, FR-INV-1): what this machine runs,
 * reported on start, on change and once a day, one event per installed
 * agent.
 *
 * Per agent: its version, how many MCP servers it is configured with,
 * whether Maina's hooks are installed for it (`hooks: missing` when the
 * agent is on PATH but no Maina hook is), how many Maina plugins it has
 * enabled, the runtime's version, and which version of the org's policy this
 * machine applies, with its content hash (#636). Counts, booleans and
 * versions only: no MCP server name, command or config path is sent.
 *
 * A Maina plugin carries Maina's hooks (#630). Claude Code and Codex name
 * the plugins they have enabled in their config. Cursor's docs name no such
 * file, so there a Maina plugin on disk counts, by its own manifest and
 * hooks file, as Maina's one-file plugin does for OpenCode.
 *
 * The pinned v1 schema has no field yet for the OS, per-server hashes or
 * sandbox availability, so they are not sent; the schema forbids extra
 * fields, and the cloud defines it.
 *
 * `collectInventory` reads through ports (the agents on PATH from the
 * harness registry, and the agents' user-level config files), so it runs
 * the same over a fake machine in the tests. Only user-level configs are
 * read: a repo's own `.claude/settings.json` is that repo's, and the
 * resident runtime serves every repo.
 */

import { join } from "node:path";
import type { Result } from "@mainahq/core";
import type { EventInput } from "../outbox";
import type { UplinkError } from "../uplink";
import { count, type EventSink, isLabel, isVersion, UNKNOWN } from "./emit";

export type AgentFacts = Readonly<{
	/** The agent's host label (`claude-code`, `codex`, ...). */
	agent: string;
	version?: string;
	hooks: "installed" | "missing";
	mcpServers: number;
	plugins: number;
}>;

/** The org's policy bundle a machine applies. */
type HeldPolicy = Readonly<{ version: number; etag: string }>;

export type InventoryFacts = Readonly<{
	runtimeVersion: string;
	/** Absent on a machine that holds none, or none it can verify. */
	policy?: HeldPolicy;
	agents: readonly AgentFacts[];
}>;

/** An agent CLI on PATH (harness `agentInventory`). */
type InstalledAgent = Readonly<{ name: string; version?: string }>;

export type InventoryPorts = Readonly<{
	agents: () => Promise<readonly InstalledAgent[]>;
	/** A file's text, or null when it cannot be read. */
	readText: (path: string) => string | null;
	/** The names in a dir; none when it cannot be read. */
	listDir: (path: string) => readonly string[];
	home: string;
	/** `$CODEX_HOME`; defaults to `<home>/.codex`. */
	codexHome?: string;
	/** OpenCode's config dir; defaults to `<home>/.config/opencode`. */
	opencodeDir?: string;
	runtimeVersion: string;
	/** The policy bundle in force; null when none is, or it does not verify. */
	policy: () => HeldPolicy | null;
}>;

// ── Where each agent keeps its hooks and MCP servers ───────────────────────

type ConfigFile = Readonly<{
	path: string;
	format: "json" | "toml";
	/** The key holding the MCP servers in a JSON config. */
	mcpKey?: string;
	/** The key holding enabled plugins (Claude Code's `enabledPlugins`). */
	pluginsKey?: string;
	/** Hooks are configured here. */
	hooks?: true;
}>;

type AgentConfig = Readonly<{
	label: string;
	files: readonly ConfigFile[];
	/** Where the agent keeps its installed plugins, when only the disk tells. */
	pluginDirs?: Readonly<{
		root: string;
		/** The plugin's manifest, in its dir. */
		manifest: string;
	}>;
	/** Maina's plugin, where the agent loads one from a single file. */
	pluginFile?: string;
}>;

function agentConfigs(
	home: string,
	codexHome: string,
	opencodeDir: string,
): Readonly<Record<string, AgentConfig>> {
	return {
		claude: {
			label: "claude-code",
			files: [
				{
					path: join(home, ".claude", "settings.json"),
					format: "json",
					pluginsKey: "enabledPlugins",
					hooks: true,
				},
				{
					path: join(home, ".claude.json"),
					format: "json",
					mcpKey: "mcpServers",
				},
			],
		},
		codex: {
			label: "codex",
			files: [
				{ path: join(codexHome, "hooks.json"), format: "json", hooks: true },
				{ path: join(codexHome, "config.toml"), format: "toml", hooks: true },
			],
		},
		cursor: {
			label: "cursor",
			files: [
				{
					path: join(home, ".cursor", "hooks.json"),
					format: "json",
					hooks: true,
				},
				{
					path: join(home, ".cursor", "mcp.json"),
					format: "json",
					mcpKey: "mcpServers",
				},
			],
			pluginDirs: {
				root: join(home, ".cursor", "plugins"),
				manifest: join(".cursor-plugin", "plugin.json"),
			},
		},
		gemini: {
			label: "gemini",
			files: [
				{
					path: join(home, ".gemini", "settings.json"),
					format: "json",
					mcpKey: "mcpServers",
					hooks: true,
				},
			],
		},
		opencode: {
			label: "opencode",
			files: [
				{
					path: join(opencodeDir, "opencode.json"),
					format: "json",
					mcpKey: "mcp",
				},
			],
			pluginFile: join(opencodeDir, "plugins", "maina.js"),
		},
	};
}

// ── Reading a config (pure) ────────────────────────────────────────────────

/** Maina's hook command: its launcher or CLI running `hook <event>`. */
const MAINA_HOOK = /\bmaina\b.*\shook\b/;
/** A Maina plugin's hook command: the launcher in it running `hook`. */
const MAINA_PLUGIN_HOOK = /(^|[\s/])launcher\/launch\.sh"?\s+hook\b/;
/** What Maina's OpenCode plugin starts with (`packages/runtime/opencode`). */
const MAINA_PLUGIN_FILE = "// The maina plugin for OpenCode";
/** A Maina plugin id (`maina@mainahq`). */
const MAINA_PLUGIN = /^maina(@|$)/;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A JSON config's text as an object, or null when it does not parse to one. */
function parseJson(text: string): Readonly<Record<string, unknown>> | null {
	try {
		const value: unknown = JSON.parse(text);
		return isRecord(value) ? value : null;
	} catch {
		return null;
	}
}

// Link modules load under Node too (no Bun API, no TOML dependency), so a
// Codex `config.toml` is read line by line for the few things it tells.

/** A TOML table header, `[a.b]` or `[[a.b]]`, with an optional comment. */
const TOML_TABLE = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/;
/** A TOML MCP server table: `[mcp_servers.<name>]`. */
const TOML_MCP_SERVER = /^mcp_servers\.("[^"]*"|[^.\s]+)$/;
/** A TOML plugin table, `[plugins."<name>@<marketplace>"]`. */
const TOML_PLUGIN = /^plugins\.(?:"([^"]*)"|'([^']*)')$/;
const TOML_ENABLED = /^\s*enabled\s*=\s*true\s*(#.*)?$/;
/** A `command = ...` key: a basic or literal string, or a one-line array. */
const TOML_COMMAND = /^\s*command\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*'|\[[^\]]*\])/;
/** A multiline string: its lines are text, whatever they look like. */
const TOML_MULTILINE =
	/"""(?:\\[\s\S]|(?!""")[\s\S])*"""|'''(?:(?!''')[\s\S])*'''/g;
const TOML_STRING = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g;

/**
 * The hook commands in the `hooks` tables of a TOML config, the MCP servers
 * it names and the plugins it enables. Comments and keys outside those
 * tables are not read.
 */
function readToml(text: string): Readonly<{
	hookCommands: readonly string[];
	mcpServers: number;
	plugins: readonly string[];
}> {
	const servers = new Set<string>();
	const plugins = new Set<string>();
	const commands: string[] = [];
	let table = "";
	for (const line of text.replace(TOML_MULTILINE, '""').split(/\r?\n/)) {
		const header = TOML_TABLE.exec(line);
		if (header !== null) {
			table = header[1] ?? "";
			const server = TOML_MCP_SERVER.exec(table);
			if (server?.[1] !== undefined) servers.add(server[1]);
			continue;
		}
		const plugin = TOML_PLUGIN.exec(table);
		if (plugin !== null) {
			const id = plugin[1] ?? plugin[2] ?? "";
			if (TOML_ENABLED.test(line)) plugins.add(id);
			continue;
		}
		if (table !== "hooks" && !table.startsWith("hooks.")) continue;
		const value = TOML_COMMAND.exec(line)?.[1];
		if (value === undefined) continue;
		const parts = [...value.matchAll(TOML_STRING)].map((m) => m[1] ?? m[2]);
		commands.push(parts.join(" "));
	}
	return {
		hookCommands: commands,
		mcpServers: servers.size,
		plugins: [...plugins],
	};
}

/**
 * Every hook command under a config's `hooks`, however the agent nests its
 * groups: one command at a time, so the word `maina` in a comment, a
 * disabled plugin or another key never reads as Maina's hook.
 */
function hookCommands(value: unknown): readonly string[] {
	if (Array.isArray(value)) return value.flatMap(hookCommands);
	if (!isRecord(value)) return [];
	return Object.entries(value).flatMap(([key, v]) => {
		if (key !== "command") return hookCommands(v);
		if (typeof v === "string") return [v];
		if (Array.isArray(v) && v.every((part) => typeof part === "string")) {
			return [v.join(" ")];
		}
		return hookCommands(v);
	});
}

type FileFacts = Readonly<{
	hooks: boolean;
	mcpServers: number;
	plugins: number;
}>;

const NOTHING: FileFacts = { hooks: false, mcpServers: 0, plugins: 0 };

const runsMaina = (commands: readonly string[]): boolean =>
	commands.some((command) => MAINA_HOOK.test(command));

function readConfig(file: ConfigFile, text: string): FileFacts {
	if (file.format === "toml") {
		const toml = readToml(text);
		const plugins = toml.plugins.filter((id) => MAINA_PLUGIN.test(id)).length;
		return {
			// A Maina plugin carries Maina's hooks.
			hooks:
				plugins > 0 || (file.hooks === true && runsMaina(toml.hookCommands)),
			mcpServers: toml.mcpServers,
			plugins,
		};
	}
	const config = parseJson(text);
	if (config === null) return NOTHING;
	const hooks = file.hooks === true && runsMaina(hookCommands(config.hooks));
	const servers = file.mcpKey === undefined ? undefined : config[file.mcpKey];
	const enabled =
		file.pluginsKey === undefined ? undefined : config[file.pluginsKey];
	const plugins = isRecord(enabled)
		? Object.entries(enabled).filter(
				([id, on]) => on === true && MAINA_PLUGIN.test(id),
			).length
		: 0;
	return {
		// A Maina plugin carries Maina's hooks.
		hooks: hooks || plugins > 0,
		mcpServers: isRecord(servers) ? Object.keys(servers).length : 0,
		plugins,
	};
}

/**
 * The Maina plugins among an agent's installed ones: `local/<dir>` and
 * `cache/<marketplace>/<plugin>/<version>`. A cache keeps old versions, so
 * each marketplace's copy counts once. One whose hooks do not run Maina's
 * launcher is no Maina plugin.
 */
function installedPlugins(
	dirs: NonNullable<AgentConfig["pluginDirs"]>,
	ports: Pick<InventoryPorts, "readText" | "listDir">,
): number {
	const { root, manifest } = dirs;
	const read = (path: string) => {
		const text = ports.readText(path);
		return text === null ? null : parseJson(text);
	};
	const isMaina = (dir: string): boolean => {
		if (read(join(dir, manifest))?.name !== "maina") return false;
		const hooks = read(join(dir, "hooks", "hooks.json"));
		return hookCommands(hooks?.hooks).some((command) =>
			MAINA_PLUGIN_HOOK.test(command),
		);
	};
	const inside = (dir: string): readonly string[] =>
		ports.listDir(dir).map((name) => join(dir, name));
	const cached = inside(join(root, "cache"))
		.flatMap(inside)
		.filter((plugin) => inside(plugin).some(isMaina));
	return inside(join(root, "local")).filter(isMaina).length + cached.length;
}

/** What this machine runs, through `ports`. Never rejects. */
export async function collectInventory(
	ports: InventoryPorts,
): Promise<InventoryFacts> {
	const configs = agentConfigs(
		ports.home,
		ports.codexHome ?? join(ports.home, ".codex"),
		ports.opencodeDir ?? join(ports.home, ".config", "opencode"),
	);
	let installed: readonly InstalledAgent[];
	try {
		installed = await ports.agents();
	} catch {
		installed = [];
	}
	const agents = installed.flatMap((found): AgentFacts[] => {
		if (!Object.hasOwn(configs, found.name)) return [];
		const config = configs[found.name];
		if (config === undefined) return [];
		const facts = config.files.map((file) => {
			const text = ports.readText(file.path);
			return text === null ? NOTHING : readConfig(file, text);
		});
		const inFile =
			config.pluginFile !== undefined &&
			ports.readText(config.pluginFile)?.startsWith(MAINA_PLUGIN_FILE) === true;
		const plugins =
			config.pluginDirs === undefined
				? Number(inFile)
				: installedPlugins(config.pluginDirs, ports);
		const hooks = plugins > 0 || facts.some((f) => f.hooks);
		return [
			{
				agent: config.label,
				...(found.version === undefined ? {} : { version: found.version }),
				hooks: hooks ? "installed" : "missing",
				mcpServers: facts.reduce((n, f) => n + f.mcpServers, 0),
				plugins: facts.reduce((n, f) => n + f.plugins, plugins),
			},
		];
	});
	const policy = ports.policy();
	return {
		runtimeVersion: ports.runtimeVersion,
		...(policy === null ? {} : { policy }),
		agents,
	};
}

// ── Events ─────────────────────────────────────────────────────────────────

/** One metadata `inventory` event per agent whose label is a label. */
export function inventoryEvents(facts: InventoryFacts): readonly EventInput[] {
	return facts.agents.flatMap((a): EventInput[] =>
		isLabel(a.agent)
			? [
					{
						type: "inventory",
						data: {
							agent: a.agent,
							agentVersion: isVersion(a.version) ? a.version : UNKNOWN,
							mcpServers: count(a.mcpServers),
							hooksInstalled: a.hooks === "installed",
							...(isVersion(facts.runtimeVersion)
								? { runtimeVersion: facts.runtimeVersion }
								: {}),
							plugins: count(a.plugins),
							...(facts.policy === undefined
								? {}
								: {
										policyVersion: facts.policy.version,
										policyHash: facts.policy.etag,
									}),
						},
					},
				]
			: [],
	);
}

type InventoryReporter = Readonly<{
	/** Enqueues each agent's event that is due (see `createInventoryReporter`); resolves to how many. */
	report: (facts: InventoryFacts) => Result<number, UplinkError>;
}>;

/**
 * How long an unchanged agent goes unreported. The protocol has no removal
 * event, so an agent that is still here has to keep saying so.
 */
export const INVENTORY_RESEND_MS = 24 * 60 * 60_000;

/**
 * Reports inventory on change and once a day: the first report sends every
 * agent, a later one only an agent whose event differs from the one last
 * queued, or was queued a day ago (`INVENTORY_RESEND_MS`). An event
 * the sink did not queue (the device is not enrolled) is sent again next
 * time, so enrolling sends the inventory on the next report.
 */
export function createInventoryReporter(
	sink: EventSink,
	now: () => number = Date.now,
): InventoryReporter {
	const last = new Map<string, Readonly<{ key: string; at: number }>>();
	return {
		report: (facts) => {
			let queued = 0;
			for (const input of inventoryEvents(facts)) {
				const agent = String(input.data.agent);
				const key = JSON.stringify(input.data);
				const prior = last.get(agent);
				const at = now();
				if (prior?.key === key && at - prior.at < INVENTORY_RESEND_MS) continue;
				const sent = sink.enqueue(input);
				if (!sent.ok) return sent;
				if (sent.value.queued) {
					last.set(agent, { key, at });
					queued++;
				}
			}
			return { ok: true, value: queued };
		},
	};
}
