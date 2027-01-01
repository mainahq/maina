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

	test("a fetch inside the execute tool is gated, one from the fetch tool once", async () => {
		const recorded = fixture("v2.fetch.event").event as Json;
		for (const permission of ["ask", "deny"]) {
			answers(JSON.stringify({ permission, message: "maina: fetch" }));
			const { run } = await v2();
			const request = { ...recorded };
			await run("evaluate", request);
			expect(request).toMatchObject({
				effect: permission,
				message: "maina: fetch",
			});
		}
		rmSync(join(dir, "log"), { force: true });
		answers('{"permission":"allow"}');
		const { run } = await v2();
		await run("execute.before", {
			tool: "webfetch",
			id: "call_1",
			input: { url: "https://example.com/a" },
		});
		await run("evaluate", { ...recorded });
		expect(calls()).toHaveLength(1);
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

	test("a failure is a question in OpenCode 2, never an allow", async () => {
		answers("{}");
		const { run, asked } = await v2();
		await run("execute.before", fixture("v2.shell.event").event as Json);
		expect(asked).toMatchObject([
			{ resources: [expect.stringContaining("could not check this action")] },
		]);
	});
});
