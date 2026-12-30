import {
	afterAll,
	beforeAll,
	describe,
	expect,
	it,
	setDefaultTimeout,
} from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getProfile } from "../../language/profile";
import {
	isMissingToolDiagnostic,
	parseBiomeOutput,
	parseFallbackSyntax,
	parseUnavailableSyntaxTool,
	syntaxGuard,
} from "../syntax-guard";

// Tests run from the repository; pass it as the explicit root (#290).
const ROOT = process.cwd();

// These are the real-tool smoke tests: they spawn biome, ruff, go vet and
// cargo clippy for real, and go vet alone can run past bun's 5s default
// under parallel load (#434). Behaviour is covered over a scripted
// ProcessPort in syntax-guard-process.test.ts.
setDefaultTimeout(30_000);

// ─── Fixtures ──────────────────────────────────────────────────────────────

const TMP_DIR = join(tmpdir(), `maina-syntax-guard-test-${Date.now()}`);

const VALID_TS = `export const greeting = "hello";\n`;

const INVALID_TS_MISSING_BRACKET = `export function broken( {
	return 1;
}\n`;

const INVALID_TS_PARSE_ERROR = `export function bad(): number {
	const x = [1, 2, 3
	return x.length;
}\n`;

beforeAll(() => {
	mkdirSync(TMP_DIR, { recursive: true });
});

afterAll(() => {
	rmSync(TMP_DIR, { recursive: true, force: true });
});

function writeFixture(name: string, content: string): string {
	const filePath = join(TMP_DIR, name);
	writeFileSync(filePath, content, "utf-8");
	return filePath;
}

// ─── SyntaxGuard ───────────────────────────────────────────────────────────

describe("SyntaxGuard", () => {
	it("should pass valid TypeScript files", async () => {
		const file = writeFixture("valid.ts", VALID_TS);
		const result = await syntaxGuard([file], ROOT);
		expect(result.ok).toBe(true);
	});

	it("should reject files with syntax errors", async () => {
		const file = writeFixture("broken.ts", INVALID_TS_MISSING_BRACKET);
		const result = await syntaxGuard([file], ROOT);
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.error.length).toBeGreaterThan(0);
			const hasError = result.error.some((e) => e.severity === "error");
			expect(hasError).toBe(true);
		}
	});

	it("should complete in < 500ms for 10 files", async () => {
		const files: string[] = [];
		for (let i = 0; i < 10; i++) {
			files.push(
				writeFixture(`perf_${i}.ts`, `export const val${i} = ${i};\n`),
			);
		}
		const start = performance.now();
		const result = await syntaxGuard(files, ROOT);
		const elapsed = performance.now() - start;
		expect(result.ok).toBe(true);
		expect(elapsed).toBeLessThan(500);
	});

	it("should return structured error with file + line + message", async () => {
		const file = writeFixture("structured.ts", INVALID_TS_PARSE_ERROR);
		const result = await syntaxGuard([file], ROOT);
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.error.length).toBeGreaterThan(0);
			const first = result.error[0] as NonNullable<(typeof result.error)[0]>;
			expect(typeof first.file).toBe("string");
			expect(first.file).toContain("structured.ts");
			expect(typeof first.line).toBe("number");
			expect(first.line).toBeGreaterThan(0);
			expect(typeof first.column).toBe("number");
			expect(typeof first.message).toBe("string");
			expect(first.message.length).toBeGreaterThan(0);
			expect(["error", "warning"]).toContain(first.severity);
		}
	});

	it("should return Ok immediately for empty file list", async () => {
		const result = await syntaxGuard([], ROOT);
		expect(result.ok).toBe(true);
	});

	it("should include warnings in output but only reject on errors", async () => {
		// A file with only a warning (unused variable) but no parse errors
		const file = writeFixture(
			"warn_only.ts",
			`const used = 1;\nexport const result = used + 1;\n`,
		);
		const result = await syntaxGuard([file], ROOT);
		// This should pass because there are no errors (only possible warnings)
		expect(result.ok).toBe(true);
	});
});

// ─── syntaxGuard with language profile ────────────────────────────────────

describe("syntaxGuard with language profile (real-tool smoke)", () => {
	it("should accept a language profile parameter", async () => {
		const profile = getProfile("typescript");
		const result = await syntaxGuard([], ROOT, profile);
		expect(result.ok).toBe(true);
	});

	it("should use biome for typescript profile (default behavior)", async () => {
		const result = await syntaxGuard(["nonexistent.ts"], ROOT);
		expect(result).toBeDefined();
	});

	it("should attempt ruff for python profile", async () => {
		const profile = getProfile("python");
		// ruff likely not installed — should fail gracefully
		const result = await syntaxGuard(["test.py"], ROOT, profile);
		expect(result).toBeDefined();
		// Either ok (if ruff found nothing) or error (if ruff not installed)
	});

	it("should attempt go vet for go profile", async () => {
		const profile = getProfile("go");
		const result = await syntaxGuard(["test.go"], ROOT, profile);
		expect(result).toBeDefined();
	});

	it("should attempt clippy for rust profile", async () => {
		const profile = getProfile("rust");
		const result = await syntaxGuard(["test.rs"], ROOT, profile);
		expect(result).toBeDefined();
	});
});

// ─── parseBiomeOutput ──────────────────────────────────────────────────────

describe("parseBiomeOutput", () => {
	it("should return empty array for empty diagnostics", () => {
		const json = JSON.stringify({
			summary: { errors: 0, warnings: 0 },
			diagnostics: [],
			command: "check",
		});
		const errors = parseBiomeOutput(json);
		expect(errors).toEqual([]);
	});

	it("should parse diagnostics from biome JSON output", () => {
		const json = JSON.stringify({
			summary: { errors: 1, warnings: 0 },
			diagnostics: [
				{
					severity: "error",
					message: "expected `:` but instead found `x`",
					category: "parse",
					location: {
						path: "/tmp/test.ts",
						start: { line: 3, column: 10 },
						end: { line: 3, column: 11 },
					},
					advices: [],
				},
			],
			command: "check",
		});

		const errors = parseBiomeOutput(json);
		expect(errors.length).toBe(1);
		const first = errors[0] as NonNullable<(typeof errors)[0]>;
		expect(first.file).toBe("/tmp/test.ts");
		expect(first.line).toBe(3);
		expect(first.column).toBe(10);
		expect(first.message).toContain("expected `:`");
		expect(first.severity).toBe("error");
	});

	it("should handle multiple diagnostics", () => {
		const json = JSON.stringify({
			summary: { errors: 2, warnings: 1 },
			diagnostics: [
				{
					severity: "warning",
					message: "Unused variable",
					category: "lint/correctness/noUnusedVariables",
					location: {
						path: "/tmp/a.ts",
						start: { line: 1, column: 5 },
						end: { line: 1, column: 6 },
					},
					advices: [],
				},
				{
					severity: "error",
					message: "Parse error",
					category: "parse",
					location: {
						path: "/tmp/a.ts",
						start: { line: 5, column: 1 },
						end: { line: 5, column: 1 },
					},
					advices: [],
				},
			],
			command: "check",
		});

		const errors = parseBiomeOutput(json);
		expect(errors.length).toBe(2);
		expect((errors[0] as NonNullable<(typeof errors)[0]>).severity).toBe(
			"warning",
		);
		expect((errors[1] as NonNullable<(typeof errors)[0]>).severity).toBe(
			"error",
		);
	});

	it("should return empty array for invalid JSON", () => {
		const errors = parseBiomeOutput("not json at all");
		expect(errors).toEqual([]);
	});

	it("downgrades format and style diagnostics so they do not masquerade as syntax errors (#715)", () => {
		const json = JSON.stringify({
			summary: { errors: 2, warnings: 0 },
			diagnostics: [
				{
					severity: "error",
					message: "Formatter would have printed the following content",
					category: "format",
					location: {
						path: "/tmp/a.ts",
						start: { line: 1, column: 1 },
						end: { line: 1, column: 1 },
					},
					advices: [],
				},
				{
					severity: "error",
					message: "Template literals are preferred over string concatenation.",
					category: "lint/style/useTemplate",
					location: {
						path: "/tmp/a.ts",
						start: { line: 2, column: 1 },
						end: { line: 2, column: 5 },
					},
					advices: [],
				},
			],
			command: "check",
		});

		const parsed = parseBiomeOutput(json);
		expect(parsed).toHaveLength(2);
		expect(parsed.every((d) => d.severity === "warning")).toBe(true);
	});

	it("isMissingToolDiagnostic identifies spawn failures but not timeouts (#715)", () => {
		expect(
			isMissingToolDiagnostic([
				{
					file: "",
					line: 0,
					column: 0,
					message:
						'Failed to run biome: Executable not found in $PATH: "biome"',
					severity: "error",
				},
			]),
		).toBe("biome");
		expect(
			isMissingToolDiagnostic([
				{
					file: "",
					line: 0,
					column: 0,
					message: "Failed to run biome: timed out after 30000ms",
					severity: "error",
				},
			]),
		).toBeNull();
	});

	it("parseUnavailableSyntaxTool returns tool and real reason for spawn/permission failures (#715)", () => {
		expect(
			parseUnavailableSyntaxTool([
				{
					file: "",
					line: 0,
					column: 0,
					message: "Failed to run biome: Permission denied (EACCES)",
					severity: "error",
				},
			]),
		).toEqual({
			tool: "biome",
			reason: "Permission denied (EACCES)",
		});
		expect(
			parseUnavailableSyntaxTool([
				{
					file: "",
					line: 0,
					column: 0,
					message: "Failed to run biome: timed out after 30000ms",
					severity: "error",
				},
			]),
		).toBeNull();
	});

	it("downgrades all biome lint categories when ignoreLintRules is true (#721)", () => {
		const json = JSON.stringify({
			summary: { errors: 1, warnings: 0 },
			diagnostics: [
				{
					severity: "error",
					message: "Use === instead of ==.",
					category: "lint/suspicious/noDoubleEquals",
					location: {
						path: "/tmp/a.ts",
						start: { line: 1, column: 10 },
						end: { line: 1, column: 12 },
					},
					advices: [],
				},
			],
			command: "check",
		});

		expect(parseBiomeOutput(json)[0]?.severity).toBe("error");
		expect(parseBiomeOutput(json, { ignoreLintRules: true })[0]?.severity).toBe(
			"warning",
		);
	});

	it("parseFallbackSyntax passes valid TS and catches broken TS and JSON (#715)", () => {
		const dir = mkdtempSync(join(tmpdir(), "maina-fallback-syntax-"));
		try {
			writeFileSync(
				join(dir, "valid.ts"),
				"export const answer: number = 42;\n",
			);
			writeFileSync(
				join(dir, "tsconfig.json"),
				'{\n  // generated by tsc --init\n  "compilerOptions": {\n    "strict": true,\n  },\n}\n',
			);
			writeFileSync(
				join(dir, "settings.json"),
				'\uFEFF{\n  /* editor */\n  "editor.tabSize": 2,\n}\n',
			);
			writeFileSync(
				join(dir, "jsx-in-js.js"),
				"export const Card = () => <div>ok</div>;\n",
			);
			writeFileSync(join(dir, "broken.ts"), "export const a = ;\n");
			writeFileSync(join(dir, "broken-jsx.js"), "export const Card = <;\n");
			writeFileSync(join(dir, "broken.json"), "{ invalid json");

			const valid = parseFallbackSyntax(
				["valid.ts", "tsconfig.json", "settings.json", "jsx-in-js.js"],
				dir,
			);
			expect(valid.parsedCount).toBe(4);
			expect(valid.errors).toEqual([]);

			const broken = parseFallbackSyntax(
				["broken.ts", "broken-jsx.js", "broken.json"],
				dir,
			);
			expect(broken.parsedCount).toBe(3);
			expect(broken.errors).toHaveLength(3);
			expect(broken.errors[0]?.file).toBe("broken.ts");
			expect(broken.errors[1]?.file).toBe("broken-jsx.js");
			expect(broken.errors[2]?.file).toBe("broken.json");
			expect(broken.errors[2]?.message).toContain("Invalid JSON:");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
