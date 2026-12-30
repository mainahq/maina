import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupAction } from "../../commands/setup";
import { detectInstalledAgents } from "../detect-agents";

let home: string;
let cwd: string;

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "maina-detect-home-"));
	cwd = mkdtempSync(join(tmpdir(), "maina-detect-cwd-"));
	mkdirSync(join(cwd, ".git"), { recursive: true });
});

afterEach(() => {
	rmSync(home, { recursive: true, force: true });
	rmSync(cwd, { recursive: true, force: true });
});

describe("detectInstalledAgents", () => {
	test("falls back to universal agents (AGENTS.md) when no agent is found", async () => {
		const agents = await detectInstalledAgents({
			cwd,
			home,
			env: {},
			which: () => null,
		});
		expect(agents).toEqual(["agents"]);
	});

	test("detects installed machine hosts via home dirs, VS Code extensions, env, and CLI", async () => {
		mkdirSync(join(home, ".claude"), { recursive: true });
		mkdirSync(join(home, ".vscode", "extensions", "github.copilot-1.0.0"), {
			recursive: true,
		});
		const agents = await detectInstalledAgents({
			cwd,
			home,
			env: { CURSOR_TRACE_ID: "1" },
			which: (cmd) => (cmd === "codex" ? "/usr/local/bin/codex" : null),
		});
		expect(agents).toEqual(["agents", "claude", "cursor", "copilot"]);
		expect(agents).not.toContain("windsurf");
	});

	test("respects agent files already present in the repository", async () => {
		mkdirSync(join(cwd, ".github"), { recursive: true });
		writeFileSync(join(cwd, ".github", "copilot-instructions.md"), "# Mine\n");
		mkdirSync(join(cwd, ".windsurf"), { recursive: true });
		const agents = await detectInstalledAgents({
			cwd,
			home,
			env: {},
			which: () => null,
		});
		expect(agents).toEqual(["copilot", "windsurf"]);
	});

	test("respects CODEX_HOME override from injected env and legacy .cursorrules/.windsurfrules repo signals", async () => {
		const codexHome = mkdtempSync(join(tmpdir(), "maina-codex-home-"));
		try {
			mkdirSync(codexHome, { recursive: true });
			writeFileSync(join(codexHome, "config.toml"), "model = 'gpt-5'\n");
			writeFileSync(join(cwd, ".cursorrules"), "Be concise.\n");
			writeFileSync(join(cwd, ".windsurfrules"), "Check tests.\n");

			const agents = await detectInstalledAgents({
				cwd,
				home,
				env: { CODEX_HOME: codexHome },
				which: () => null,
			});
			expect(agents).toEqual(["agents", "cursor", "windsurf"]);
		} finally {
			rmSync(codexHome, { recursive: true, force: true });
		}
	});

	test("setupAction with globalHosts writes only detected agents and matching MCP configs", async () => {
		mkdirSync(join(home, ".claude"), { recursive: true });
		const origCodeium = process.env.CODEIUM_API_KEY;
		const origCursor = process.env.CURSOR_TRACE_ID;
		const origCopilot = process.env.GITHUB_COPILOT_TOKEN;
		delete process.env.CODEIUM_API_KEY;
		delete process.env.CURSOR_TRACE_ID;
		delete process.env.GITHUB_COPILOT_TOKEN;
		try {
			const res = await setupAction(
				{
					cwd,
					yes: true,
					telemetry: false,
					globalHosts: { home },
					sendTelemetry: async () => ({ sent: false, error: null }),
				},
				{
					intro: () => {},
					outro: () => {},
					log: {
						info: () => {},
						error: () => {},
						warning: () => {},
						success: () => {},
						message: () => {},
						step: () => {},
					},
					spinner: () => ({ start: () => {}, stop: () => {} }),
					isGitRepo: () => true,
					isDirty: async () => false,
					resolveAI: async () => ({
						source: "byok",
						text: "# Constitution\n\n- Test rule.\n",
						metadata: {
							source: "byok",
							attemptedSources: ["byok"],
							durationMs: 1,
						},
					}),
					assembleStack: async () => ({
						ok: true,
						value: {
							languages: ["typescript"],
							frameworks: [],
							packageManager: "bun",
							buildTool: null,
							linters: ["biome"],
							testRunners: ["bun:test"],
							cicd: [],
							repoSize: { files: 5, bytes: 10 },
							isEmpty: false,
							isLarge: false,
						},
					}),
					runVerify: async () => ({ findings: [], clean: true }),
					confirm: async () => true,
					seedWiki: async () => ({
						ran: false,
						pages: null,
						backgrounded: false,
						skipped: "empty-repo",
						error: null,
					}),
					detectAgents: ({ cwd: repoDir, home: userHome }) =>
						detectInstalledAgents({
							cwd: repoDir,
							home: userHome,
							env: {},
							which: () => null,
						}),
				},
			);

			expect(res.bailed).toBe(false);
			expect(existsSync(join(cwd, "CLAUDE.md"))).toBe(true);
			expect(existsSync(join(cwd, ".mcp.json"))).toBe(true);
			expect(existsSync(join(cwd, "AGENTS.md"))).toBe(false);
			expect(existsSync(join(cwd, ".cursor", "rules", "maina.mdc"))).toBe(
				false,
			);
			expect(existsSync(join(cwd, ".cursor", "mcp.json"))).toBe(false);
			expect(existsSync(join(cwd, ".github", "copilot-instructions.md"))).toBe(
				false,
			);
			expect(existsSync(join(cwd, ".windsurf", "rules", "maina.md"))).toBe(
				false,
			);
		} finally {
			if (origCodeium !== undefined) process.env.CODEIUM_API_KEY = origCodeium;
			if (origCursor !== undefined) process.env.CURSOR_TRACE_ID = origCursor;
			if (origCopilot !== undefined)
				process.env.GITHUB_COPILOT_TOKEN = origCopilot;
		}
	});
});
