/**
 * The `inventory` producer (#591, spec §6.3, FR-INV-1): on start and on
 * change, one metadata event per installed agent: its version, how many MCP
 * servers it is configured with, whether Maina's hooks are installed for it
 * and how many Maina plugins it has, beside the runtime's version.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, sep } from "node:path";
import {
	collectInventory,
	createInventoryReporter,
	INVENTORY_RESEND_MS,
	type InventoryFacts,
	type InventoryPorts,
	inventoryEvents,
} from "../inventory";
import { asWireEvent, capturingSink } from "./helpers";

const HOME = "/home/dev";

function ports(
	agents: readonly Readonly<{ name: string; version?: string }>[],
	files: Readonly<Record<string, string>>,
): InventoryPorts {
	return {
		agents: async () => agents,
		readText: (path) => files[path] ?? null,
		listDir: (path) => [
			...new Set(
				Object.keys(files).flatMap((file) =>
					file.startsWith(`${path}${sep}`)
						? [file.slice(path.length + 1).split(sep)[0] ?? ""]
						: [],
				),
			),
		],
		home: HOME,
		runtimeVersion: "2.0.0",
		policy: () => null,
	};
}

const CLAUDE_SETTINGS_WITH_HOOKS = JSON.stringify({
	hooks: {
		PreToolUse: [
			{
				matcher: "*",
				hooks: [{ type: "command", command: "maina hook pre-tool-use" }],
			},
		],
	},
});

describe("collectInventory", () => {
	test("reports `hooks: missing` for an agent installed without Maina hooks", async () => {
		const facts = await collectInventory(
			ports([{ name: "claude", version: "2.3.1" }], {
				[join(HOME, ".claude", "settings.json")]: JSON.stringify({
					hooks: {
						PreToolUse: [
							{ hooks: [{ type: "command", command: "./lint.sh" }] },
						],
					},
				}),
			}),
		);
		expect(facts.agents).toEqual([
			{
				agent: "claude-code",
				version: "2.3.1",
				hooks: "missing",
				mcpServers: 0,
				plugins: 0,
			},
		]);
		const [event] = inventoryEvents(facts);
		expect(event?.data.hooksInstalled).toBe(false);
	});

	test("finds Maina's hooks, its plugin and the MCP servers per agent", async () => {
		const facts = await collectInventory(
			ports(
				[
					{ name: "claude", version: "2.3.1" },
					{ name: "codex", version: "0.44.0" },
					{ name: "cursor" },
				],
				{
					[join(HOME, ".claude", "settings.json")]: JSON.stringify({
						enabledPlugins: { "maina@mainahq": true, "other@x": true },
					}),
					[join(HOME, ".claude.json")]: JSON.stringify({
						mcpServers: { maina: {}, github: {}, linear: {} },
					}),
					[join(HOME, ".codex", "config.toml")]: [
						"[mcp_servers.maina]",
						'command = "maina"',
						"[mcp_servers.docs]",
						'command = "docs"',
						"[[hooks.PreToolUse]]",
						'command = "/usr/local/bin/maina hook pre-tool-use"',
					].join("\n"),
					[join(HOME, ".cursor", "hooks.json")]: CLAUDE_SETTINGS_WITH_HOOKS,
				},
			),
		);
		expect(facts).toEqual({
			runtimeVersion: "2.0.0",
			agents: [
				{
					agent: "claude-code",
					version: "2.3.1",
					hooks: "installed",
					mcpServers: 3,
					plugins: 1,
				},
				{
					agent: "codex",
					version: "0.44.0",
					hooks: "installed",
					mcpServers: 2,
					plugins: 0,
				},
				{ agent: "cursor", hooks: "installed", mcpServers: 0, plugins: 0 },
			],
		} satisfies InventoryFacts);
	});

	test("only a hook command running Maina counts, not the word elsewhere", async () => {
		const facts = await collectInventory(
			ports(
				[
					{ name: "claude", version: "2.3.1" },
					{ name: "codex", version: "0.44.0" },
				],
				{
					// Minified, so the whole file is one line: a disabled Maina
					// plugin and someone else's hook command.
					[join(HOME, ".claude", "settings.json")]: JSON.stringify({
						enabledPlugins: { "maina@mainahq": false },
						hooks: {
							PreToolUse: [
								{ hooks: [{ type: "command", command: "./lint hook" }] },
							],
						},
					}),
					[join(HOME, ".codex", "config.toml")]: [
						'notify = ["maina", "notify hook"]',
						"# maina hook pre-tool-use, to try later",
						"[[hooks.PreToolUse]]",
						'command = "./lint.sh"',
					].join("\n"),
				},
			),
		);
		expect(facts.agents.map((a) => a.hooks)).toEqual(["missing", "missing"]);
	});

	test("finds Maina's hook in Codex's nested `hooks` groups", async () => {
		const facts = await collectInventory(
			ports([{ name: "codex", version: "0.44.0" }], {
				[join(HOME, ".codex", "hooks.json")]: JSON.stringify({
					hooks: {
						PreToolUse: [
							{
								matcher: "^(Bash|apply_patch)$",
								hooks: [
									{
										type: "command",
										command: "/opt/bin/maina hook --host codex PreToolUse",
									},
								],
							},
						],
					},
				}),
			}),
		);
		expect(facts.agents[0]?.hooks).toBe("installed");
		const inline = await collectInventory(
			ports([{ name: "codex", version: "0.44.0" }], {
				[join(HOME, ".codex", "config.toml")]: [
					"[mcp_servers.maina]",
					"[mcp_servers.maina.env]",
					'[mcp_servers."docs.local"]',
					"[[hooks.PreToolUse]]",
					'matcher = "Bash"',
					"[[hooks.PreToolUse.hooks]]",
					"command = ['maina', 'hook', '--host', 'codex', 'PreToolUse'] # ours",
				].join("\n"),
			}),
		);
		expect(inline.agents[0]).toMatchObject({
			hooks: "installed",
			mcpServers: 2,
		});
	});

	test("finds the Codex plugin by the plugins its config enables (#630)", async () => {
		const codex = async (toml: readonly string[]) => {
			const facts = await collectInventory(
				ports([{ name: "codex", version: "0.44.0" }], {
					[join(HOME, ".codex", "config.toml")]: toml.join("\n"),
				}),
			);
			const [agent] = facts.agents;
			return [agent?.hooks, agent?.plugins];
		};
		expect(
			await codex(['[plugins."maina@maina"]', "enabled = true # the gate"]),
		).toEqual(["installed", 1]);
		// Installed but switched off, another plugin, or no word either way.
		for (const off of [
			['[plugins."maina@maina"]', "enabled = false"],
			['[plugins."maina@maina"]'],
			['[plugins."mainahelper@x"]', "enabled = true"],
			['[plugins."maina@maina"]', "[features]", "enabled = true"],
			['# [plugins."maina@maina"]', "enabled = true"],
			// Instructions that quote a config are not one.
			...['"""', "'''"].map((quotes) => [
				`developer_instructions = ${quotes}`,
				'[plugins."maina@maina"]',
				"enabled = true",
				"[[hooks.PreToolUse]]",
				'command = "maina hook pre-tool-use"',
				quotes,
				'[plugins."maina@maina"]',
				"enabled = false",
			]),
		]) {
			expect(await codex(off)).toEqual(["missing", 0]);
		}
	});

	test("finds the Cursor plugin by the files it installs (#630)", async () => {
		const shipped = (path: string): string =>
			readFileSync(
				join(import.meta.dir, "../../../../../plugins/dist/cursor", path),
				"utf-8",
			);
		const plugin = (dir: string, name = "maina") => ({
			[join(HOME, ".cursor", "plugins", dir, ".cursor-plugin/plugin.json")]:
				JSON.stringify({
					...JSON.parse(shipped(".cursor-plugin/plugin.json")),
					name,
				}),
			[join(HOME, ".cursor", "plugins", dir, "hooks/hooks.json")]:
				shipped("hooks/hooks.json"),
		});
		const cursor = async (files: Readonly<Record<string, string>>) => {
			const facts = await collectInventory(ports([{ name: "cursor" }], files));
			const [agent] = facts.agents;
			return [agent?.hooks, agent?.plugins];
		};
		expect(await cursor(plugin("local/maina"))).toEqual(["installed", 1]);
		// The cache keeps the version before an update.
		expect(
			await cursor({
				...plugin("cache/maina/maina/1a2b3c"),
				...plugin("cache/maina/maina/4d5e6f"),
			}),
		).toEqual(["installed", 1]);
		expect(await cursor(plugin("local/other", "other"))).toEqual([
			"missing",
			0,
		]);
		const hookless = plugin("local/maina");
		delete hookless[
			join(HOME, ".cursor", "plugins", "local/maina", "hooks/hooks.json")
		];
		expect(await cursor(hookless)).toEqual(["missing", 0]);
		expect(await cursor({})).toEqual(["missing", 0]);
	});

	test("an unreadable or malformed config counts as nothing configured", async () => {
		const facts = await collectInventory(
			ports([{ name: "gemini", version: "0.61.0" }], {
				[join(HOME, ".gemini", "settings.json")]: "{ not json",
			}),
		);
		expect(facts.agents[0]).toMatchObject({ hooks: "missing", mcpServers: 0 });
	});
});

describe("collectInventory: OpenCode", () => {
	test("maina's plugin file carries its hooks; another of that name does not", async () => {
		const path = join(HOME, ".config", "opencode", "plugins", "maina.js");
		const plugin = readFileSync(
			join(import.meta.dir, "..", "..", "..", "..", "opencode", "maina.js"),
			"utf-8",
		);
		for (const [text, hooks, plugins] of [
			[plugin, "installed", 1],
			["export default {};", "missing", 0],
		] as const) {
			const { agents } = await collectInventory(
				ports([{ name: "opencode" }], { [path]: text }),
			);
			expect(agents).toMatchObject([{ agent: "opencode", hooks, plugins }]);
		}
		const dir = join(HOME, "cfg", "opencode");
		const { agents } = await collectInventory({
			...ports([{ name: "opencode" }], {
				[join(dir, "plugins", "maina.js")]: plugin,
			}),
			opencodeDir: dir,
		});
		expect(agents).toMatchObject([{ hooks: "installed" }]);
	});
});

describe("inventoryEvents", () => {
	test("each agent's event validates against the pinned schema", async () => {
		const facts = await collectInventory(
			ports([{ name: "claude", version: "2.3.1" }, { name: "opencode" }], {
				[join(HOME, ".claude", "settings.json")]: CLAUDE_SETTINGS_WITH_HOOKS,
			}),
		);
		const events = inventoryEvents(facts).map((input) => asWireEvent(input));
		expect(events.map((e) => e.data)).toEqual([
			{
				agent: "claude-code",
				agentVersion: "2.3.1",
				mcpServers: 0,
				hooksInstalled: true,
				runtimeVersion: "2.0.0",
				plugins: 0,
			},
			{
				agent: "opencode",
				agentVersion: "unknown",
				mcpServers: 0,
				hooksInstalled: false,
				runtimeVersion: "2.0.0",
				plugins: 0,
			},
		]);
		expect(events.every((e) => e.dataClass === "metadata")).toBe(true);
	});

	test("each agent's event names the org policy the machine applies, by version and hash", async () => {
		const etag = `sha256:${"a".repeat(64)}`;
		const facts = await collectInventory({
			...ports([{ name: "claude", version: "2.3.1" }], {}),
			policy: () => ({ version: 7, etag }),
		});
		const [event] = inventoryEvents(facts).map((input) => asWireEvent(input));
		expect(event?.data).toMatchObject({ policyVersion: 7, policyHash: etag });
	});
});

describe("createInventoryReporter", () => {
	const FACTS: InventoryFacts = {
		runtimeVersion: "2.0.0",
		agents: [
			{
				agent: "claude-code",
				version: "2.3.1",
				hooks: "installed",
				mcpServers: 1,
				plugins: 1,
			},
			{
				agent: "codex",
				version: "0.44.0",
				hooks: "missing",
				mcpServers: 0,
				plugins: 0,
			},
		],
	};

	test("reports every agent on start, then only an agent that changed", () => {
		const { sink, inputs } = capturingSink();
		const reporter = createInventoryReporter(sink);
		expect(reporter.report(FACTS)).toEqual({ ok: true, value: 2 });
		expect(reporter.report(FACTS)).toEqual({ ok: true, value: 0 });
		const [claude, codex] = FACTS.agents;
		if (claude === undefined || codex === undefined) return;
		const changed: InventoryFacts = {
			...FACTS,
			agents: [claude, { ...codex, hooks: "installed" }],
		};
		expect(reporter.report(changed)).toEqual({ ok: true, value: 1 });
		expect(inputs.map((i) => i.data.agent)).toEqual([
			"claude-code",
			"codex",
			"codex",
		]);
	});

	test("an unchanged agent is reported again after a day", () => {
		const { sink } = capturingSink();
		let now = Date.parse("2027-01-01T00:00:00.000Z");
		const reporter = createInventoryReporter(sink, () => now);
		expect(reporter.report(FACTS)).toEqual({ ok: true, value: 2 });
		now += INVENTORY_RESEND_MS - 1;
		expect(reporter.report(FACTS)).toEqual({ ok: true, value: 0 });
		now += 1;
		expect(reporter.report(FACTS)).toEqual({ ok: true, value: 2 });
		expect(reporter.report(FACTS)).toEqual({ ok: true, value: 0 });
	});

	test("an event the sink did not queue (not enrolled) is reported again", () => {
		let enrolled = false;
		const queued: string[] = [];
		const reporter = createInventoryReporter({
			enqueue: (input) => {
				if (!enrolled) {
					return { ok: true, value: { queued: false, reason: "not_enrolled" } };
				}
				queued.push(String(input.data.agent));
				return { ok: true, value: { queued: true, eventId: "evt_1", seq: 1 } };
			},
		});
		expect(reporter.report(FACTS)).toEqual({ ok: true, value: 0 });
		enrolled = true;
		expect(reporter.report(FACTS)).toEqual({ ok: true, value: 2 });
		expect(queued).toEqual(["claude-code", "codex"]);
	});
});
