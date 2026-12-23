/**
 * Issue #433: `runPipeline` threads the caller's `ProcessPort`
 * (`CorePorts.process`) into every tool it starts: the syntax guard, tool
 * detection, the external runners, the type checker and wiki lint. Git
 * reads use the git module's `GitPort` and are out of scope here.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeProcess } from "../../ports/testing";
import { runPipeline } from "../pipeline";

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

describe("runPipeline over an injected ProcessPort", () => {
	test("every tool process goes through the injected port", async () => {
		const root = mkdtempSync(join(tmpdir(), "maina-pipeline-proc-"));
		dirs.push(root);
		writeFileSync(join(root, "tsconfig.json"), "{}\n");
		writeFileSync(join(root, "a.ts"), "export const a = 1;\n");
		const wikiDir = join(root, ".maina", "wiki");
		mkdirSync(wikiDir, { recursive: true });
		writeFileSync(
			join(wikiDir, ".state.json"),
			JSON.stringify({
				fileHashes: { "a.ts": "h" },
				articleHashes: {},
				lastFullCompile: "",
				lastIncrementalCompile: "",
				compilationPromptHash: "",
			}),
		);

		const proc = createFakeProcess((argv) => ({
			ok: true,
			value: {
				exitCode: 0,
				stdout:
					argv[0] === "semgrep" && argv[1] === "--version" ? "1.0.0\n" : "",
				stderr: "",
			},
		}));

		await runPipeline({
			cwd: root,
			files: ["a.ts"],
			diffOnly: false,
			languages: ["typescript"],
			process: proc,
		});

		const argvs = proc.calls().map((c) => c.argv);
		const spawned = (match: (argv: readonly string[]) => boolean): boolean =>
			argvs.some(match);
		expect(spawned((a) => a.includes("--reporter=json"))).toBe(true);
		expect(spawned((a) => a[0] === "semgrep" && a[1] === "--version")).toBe(
			true,
		);
		expect(spawned((a) => a[0] === "semgrep" && a[1] !== "--version")).toBe(
			true,
		);
		expect(spawned((a) => a.includes("--noEmit"))).toBe(true);
		expect(spawned((a) => a[0] === "git" && a.includes("--follow"))).toBe(true);
	});

	test("Maina-managed setup and skills files drop format/lint noise while keeping parse errors (#711)", async () => {
		const root = mkdtempSync(join(tmpdir(), "maina-pipeline-711-"));
		dirs.push(root);
		writeFileSync(join(root, ".mcp.json"), '{"mcpServers":{"maina":{}}}\n');
		writeFileSync(join(root, "AGENTS.md"), "# Agents\n");
		const skillDir = join(root, ".agents", "skills", "verify");
		mkdirSync(skillDir, { recursive: true });
		writeFileSync(join(skillDir, "SKILL.md"), "# Verify\n");

		const proc = createFakeProcess((argv) => {
			if (argv.includes("--reporter=json")) {
				return {
					ok: true,
					value: {
						exitCode: 1,
						stdout: JSON.stringify({
							summary: { errors: 2, warnings: 0 },
							diagnostics: [
								{
									severity: "error",
									category: "format",
									message: "Formatter would have printed the following content",
									location: {
										path: ".agents/skills/verify/SKILL.md",
										start: { line: 1, column: 1 },
										end: { line: 1, column: 1 },
									},
									advices: [],
								},
								{
									severity: "error",
									category: "lint/style/useTemplate",
									message: "Style note",
									location: {
										path: ".maina/wiki/graph.html",
										start: { line: 1, column: 1 },
										end: { line: 1, column: 1 },
									},
									advices: [],
								},
							],
						}),
						stderr: "",
					},
				};
			}
			return { ok: true, value: { exitCode: 0, stdout: "", stderr: "" } };
		});

		const result = await runPipeline({
			cwd: root,
			files: [
				".maina/constitution.md",
				".maina/wiki/graph.html",
				".maina/wiki/.state.json",
				".maina/workflow/current.md",
				".agents/skills/verify/SKILL.md",
				".mcp.json",
				".cursor/mcp.json",
				"AGENTS.md",
				"CLAUDE.md",
			],
			diffOnly: false,
			languages: ["typescript"],
			process: proc,
		});

		expect(result.syntaxPassed).toBe(true);
		expect(result.passed).toBe(true);
	});

	test("broken Maina-managed JSON and broken code under .maina/ still fail syntax check (#720)", async () => {
		const root = mkdtempSync(join(tmpdir(), "maina-pipeline-720-bad-"));
		dirs.push(root);
		mkdirSync(join(root, ".maina"), { recursive: true });
		writeFileSync(join(root, ".maina", "policy.json"), '{"rules": [');
		writeFileSync(join(root, ".mcp.json"), '{"mcpServers": {');

		const proc = createFakeProcess((argv) => {
			if (argv.includes("--reporter=json")) {
				return {
					ok: true,
					value: {
						exitCode: 1,
						stdout: JSON.stringify({
							summary: { errors: 1, warnings: 0 },
							diagnostics: [
								{
									severity: "error",
									category: "parse",
									message: "expected an expression",
									location: {
										path: ".maina/hook.ts",
										start: { line: 1, column: 16 },
										end: { line: 1, column: 17 },
									},
									advices: [],
								},
							],
						}),
						stderr: "",
					},
				};
			}
			return { ok: true, value: { exitCode: 0, stdout: "", stderr: "" } };
		});

		const badPolicy = await runPipeline({
			cwd: root,
			files: [".maina/policy.json"],
			diffOnly: false,
			languages: ["typescript"],
			process: proc,
		});
		expect(badPolicy.syntaxPassed).toBe(false);
		expect(badPolicy.passed).toBe(false);

		const badMcp = await runPipeline({
			cwd: root,
			files: [".mcp.json"],
			diffOnly: false,
			languages: ["typescript"],
			process: proc,
		});
		expect(badMcp.syntaxPassed).toBe(false);
		expect(badMcp.passed).toBe(false);

		const badCode = await runPipeline({
			cwd: root,
			files: [".maina/hook.ts"],
			diffOnly: false,
			languages: ["typescript"],
			process: proc,
		});
		expect(badCode.syntaxPassed).toBe(false);
		expect(badCode.passed).toBe(false);
	});

	test("valid Maina-managed JSON with comments, trailing commas, or UTF-8 BOM passes across languages (#720)", async () => {
		const root = mkdtempSync(join(tmpdir(), "maina-pipeline-720-jsonc-"));
		dirs.push(root);
		mkdirSync(join(root, ".cursor"), { recursive: true });
		writeFileSync(
			join(root, ".cursor", "mcp.json"),
			'{\n  // Maina MCP entry\n  "mcpServers": {\n    "maina": { "command": "npx", },\n  },\n}\n',
		);
		writeFileSync(join(root, ".mcp.json"), '\uFEFF{"mcpServers": {}}\n');

		const proc = createFakeProcess(() => ({
			ok: true,
			value: { exitCode: 0, stdout: "", stderr: "" },
		}));

		const tsResult = await runPipeline({
			cwd: root,
			files: [".cursor/mcp.json", ".mcp.json"],
			diffOnly: false,
			languages: ["typescript"],
			process: proc,
		});
		expect(tsResult.syntaxPassed).toBe(true);
		expect(tsResult.passed).toBe(true);

		const pyResult = await runPipeline({
			cwd: root,
			files: [".cursor/mcp.json", ".mcp.json"],
			diffOnly: false,
			languages: ["python"],
			process: proc,
		});
		expect(pyResult.syntaxPassed).toBe(true);
		expect(pyResult.passed).toBe(true);
	});
});
