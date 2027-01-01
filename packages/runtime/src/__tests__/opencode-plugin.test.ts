/**
 * maina's OpenCode plugin (`opencode/maina.js`, mainahq/maina#664) driven
 * with the hook events recorded from OpenCode 1 and 2, over a launcher that
 * logs what it is sent and answers as the test says.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { testTmpDir } from "./test-tmp";

const FIXTURES = join(
	import.meta.dir,
	"..",
	"adapters",
	"__fixtures__",
	"opencode",
);

type Json = Record<string, unknown>;
type Hook = (event: Json) => Promise<void>;
type Plugin = Readonly<{
	id: string;
	setup: (ctx: unknown) => Promise<void>;
	server: (input: unknown) => Promise<{
		config: (config: unknown) => Promise<void>;
		"tool.execute.before": (input: unknown, output: unknown) => Promise<void>;
	}>;
}>;

const fixture = (name: string): Json =>
	JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf-8"));

const manifest = fixture("manifest") as unknown as {
	minimumVersions: Readonly<Record<string, string>>;
	fixtures: readonly string[];
};

// The launcher is a shell script here; on Windows the plugin runs launch.ps1.
describe.skipIf(process.platform === "win32")("the OpenCode plugin", () => {
	let dir = "";
	let plugin: Plugin;

	/** What the launcher prints next, and how it was called. */
	const answers = (stdout: string) =>
		writeFileSync(join(dir, "answer"), stdout);
	const calls = (): readonly Json[] =>
		existsSync(join(dir, "log"))
			? readFileSync(join(dir, "log"), "utf-8")
					.trim()
					.split("\n")
					.map((line) => JSON.parse(line))
			: [];

	beforeAll(async () => {
		dir = testTmpDir("maina-opencode-plugin-");
		mkdirSync(join(dir, "plugins"));
		mkdirSync(join(dir, "maina", "launcher"), { recursive: true });
		cpSync(
			join(import.meta.dir, "..", "..", "opencode", "maina.js"),
			join(dir, "plugins", "maina.js"),
		);
		writeFileSync(
			join(dir, "maina", "launcher", "launch.sh"),
			`[ "$*" = "hook --host opencode toolBefore" ] || exit 64
cat >> "${dir}/log"; echo >> "${dir}/log"
cat "${dir}/answer"
[ ! -f "${dir}/fails" ]
`,
		);
		plugin = (await import(join(dir, "plugins", "maina.js"))).default;
	});
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	/** OpenCode 2's hooks, with the questions it was asked to put. */
	async function v2(reply: "yes" | "no" = "yes") {
		const hooks = new Map<string, Hook>();
		const asked: Json[] = [];
		await plugin.setup({
			location: { directory: "/repo" },
			tool: { hook: async (name: string, h: Hook) => hooks.set(name, h) },
			permission: {
				hook: async (name: string, h: Hook) => hooks.set(name, h),
				assert: async (question: Json) => {
					asked.push(question);
					if (reply === "no") throw new Error("the user said no");
				},
			},
		});
		const run = (name: string, event: Json) => (hooks.get(name) as Hook)(event);
		return { run, asked };
	}

	/** Replays a recorded event through the plugin. */
	async function replay(name: string): Promise<Json> {
		const event = fixture(`${name}.event`);
		if (event.version === 2) {
			const { run } = await v2();
			await run(event.hook as string, event.event as Json);
			return event.event as Json;
		}
		const hooks = await plugin.server({ directory: event.directory });
		await hooks.config(event.config);
		await hooks["tool.execute.before"](event.input, event.output);
		return event.output as Json;
	}

	test("finds the launcher when the plugins dir is a link elsewhere", async () => {
		const config = join(dir, "xdg", "opencode");
		const dotfiles = join(dir, "dotfiles", "plugins");
		mkdirSync(config, { recursive: true });
		mkdirSync(dotfiles, { recursive: true });
		cpSync(join(dir, "plugins", "maina.js"), join(dotfiles, "maina.js"));
		symlinkSync(dotfiles, join(config, "plugins"));
		symlinkSync(join(dir, "maina"), join(config, "maina"));
		const before = process.env.XDG_CONFIG_HOME;
		process.env.XDG_CONFIG_HOME = join(dir, "xdg");
		try {
			const linked: Plugin = (await import(join(config, "plugins", "maina.js")))
				.default;
			const hooks = await linked.server({ directory: "/repo" });
			answers('{"permission":"allow"}');
			await hooks["tool.execute.before"](
				{ tool: "bash", sessionID: "s" },
				{ args: { command: "ls" } },
			);
		} finally {
			if (before === undefined) delete process.env.XDG_CONFIG_HOME;
			else process.env.XDG_CONFIG_HOME = before;
		}
	});

	test("has recordings from the minimum version of OpenCode 1 and 2", () => {
		expect(Object.keys(manifest.minimumVersions)).toEqual(["1", "2"]);
		for (const v of ["v1.", "v2."]) {
			expect(manifest.fixtures.some((f) => f.startsWith(v))).toBe(true);
		}
	});

	test("sends the gate the recorded payload, and an allow changes nothing", async () => {
		for (const name of manifest.fixtures) {
			rmSync(join(dir, "log"), { force: true });
			answers('{"permission":"allow"}');
			const before = JSON.stringify(fixture(`${name}.event`));
			const after = await replay(name);
			expect(calls()).toEqual([fixture(`${name}.payload`)]);
			expect(before).toContain(JSON.stringify(after));
		}
	});

	test("a deny stops a recorded rm -rf / before it runs, in both versions", async () => {
		answers('{"permission":"deny","message":"maina: no"}');
		for (const name of ["v1.bash", "v2.shell"]) {
			await expect(replay(name)).rejects.toThrow("maina: no");
		}
	});

	test("an ask is OpenCode 2's question, and a no stops the tool", async () => {
		answers('{"permission":"ask","message":"maina: sure?"}');
		const event = fixture("v2.shell.event").event as Json;
		const yes = await v2("yes");
		await yes.run("execute.before", event);
		expect(yes.asked).toEqual([
			{
				sessionID: event.sessionID,
				agent: "build",
				action: "maina",
				resources: ["maina: sure?"],
				source: { type: "tool", messageID: event.messageID, id: event.id },
			},
		]);
		const no = await v2("no");
		await expect(no.run("execute.before", event)).rejects.toThrow("said no");
	});

	test("a rule that allows everything cannot answer maina's question", async () => {
		const { run } = await v2();
		const request = { action: "maina", resources: ["x"], effect: "allow" };
		await run("evaluate", request);
		expect(request.effect).toBe("ask");
		const denied = { action: "maina", resources: ["x"], effect: "deny" };
		await run("evaluate", denied);
		expect(denied.effect).toBe("deny");
	});

	test("what code in the execute tool does without a tool call is gated", async () => {
		const recorded = fixture("v2.fetch.event").event as Json;
		for (const permission of ["ask", "deny"]) {
			answers(JSON.stringify({ permission, message: "maina: no" }));
			for (const request of [
				{ ...recorded },
				{ ...(fixture("v2.api.event").event as Json) },
				{ ...recorded, action: "edit", resources: ["a.ts"] },
				{ ...recorded, action: "read", resources: ["/etc/passwd"] },
			]) {
				const { run } = await v2();
				// The execute call itself is let through: it answers for nothing.
				await run("evaluate", request);
				expect(request).toMatchObject({
					effect: permission,
					message: "maina: no",
				});
			}
		}
	});

	test("a request of a call the gate already judged is not judged again", async () => {
		const recorded = fixture("v2.fetch.event").event as Json;
		const { messageID, id } = recorded.source as Json;
		rmSync(join(dir, "log"), { force: true });
		answers('{"permission":"allow"}');
		const { run } = await v2();
		const edit = { ...recorded, action: "edit", resources: ["a.ts"] };
		await run("execute.before", { tool: "edit", messageID, id, input: {} });
		await run("evaluate", { ...edit });
		expect(calls()).toHaveLength(1);
		// The same id in another message is another call.
		await run("evaluate", { ...edit, source: { messageID: "other", id } });
		expect(calls()).toHaveLength(2);
		await run("execute.before", {
			tool: "execute",
			messageID: "third",
			id,
			input: {},
		});
		await run("evaluate", { ...edit, source: { messageID: "third", id } });
		expect(calls()).toHaveLength(4);
	});

	test("an ask about a redirect, which OpenCode would follow, is a deny", async () => {
		answers('{"permission":"ask","message":"maina: sure?"}');
		const recorded = fixture("v2.fetch.event").event as Json;
		const request = {
			...recorded,
			metadata: {
				...(recorded.metadata as Json),
				redirectedFrom: "https://example.com/start",
			},
		};
		const { run } = await v2();
		// From a fetch the user approved, too: its target was never judged.
		await run("execute.before", {
			tool: "webfetch",
			...(recorded.source as Json),
			input: { url: "https://example.com/start" },
		});
		await run("evaluate", request);
		expect(request).toMatchObject({
			effect: "deny",
			message: expect.stringContaining("cannot ask about a redirect"),
		});
	});

	test("an ask, and every failure, blocks in OpenCode 1", async () => {
		for (const stdout of [
			'{"permission":"ask","message":"maina: sure?"}',
			"{}",
			"",
			"not json",
			'{"permission":"yes"}',
		]) {
			answers(stdout);
			await expect(replay("v1.bash")).rejects.toThrow("maina blocked it");
		}
	});

	test("an allow from a launcher that then failed is no allow", async () => {
		answers('{"permission":"allow"}');
		writeFileSync(join(dir, "fails"), "");
		try {
			await expect(replay("v1.bash")).rejects.toThrow("the launcher failed");
		} finally {
			rmSync(join(dir, "fails"));
		}
	});

	test("a failure is a question in OpenCode 2, never an allow", async () => {
		answers("{}");
		const { run, asked } = await v2();
		await run("execute.before", fixture("v2.shell.event").event as Json);
		expect(asked).toMatchObject([
			{ resources: [expect.stringContaining("could not check this action")] },
		]);
	});
});
