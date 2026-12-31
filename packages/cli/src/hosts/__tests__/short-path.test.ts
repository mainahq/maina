/**
 * MCP entries on Windows without a space in any path. Cursor joins an
 * entry's command and args into one unquoted command line there, so
 * `C:\Users\Jane Doe\...` ends at the first space.
 */

import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectLauncher } from "../launcher";
import { windowsShortPath, withoutSpaces } from "../short-path";

const SHORT: Readonly<Record<string, string>> = {
	"C:\\Users\\Jane Doe": "C:\\Users\\JANEDO~1",
	"C:\\Users\\Jane Doe\\my apps": "C:\\Users\\JANEDO~1\\MYAPPS~1",
};
const shortPath = (path: string): string | null => SHORT[path] ?? null;

describe("withoutSpaces", () => {
	test("replaces only the folders that hold a space", () => {
		expect(
			withoutSpaces("C:\\Users\\Jane Doe\\.bun\\bin\\bun.exe", shortPath),
		).toBe("C:\\Users\\JANEDO~1\\.bun\\bin\\bun.exe");
		expect(
			withoutSpaces("C:\\Users\\Jane Doe\\my apps\\cli\\index.js", shortPath),
		).toBe("C:\\Users\\JANEDO~1\\MYAPPS~1\\cli\\index.js");
	});

	test("keeps every folder of a path with forward slashes", () => {
		for (const path of [
			"C:/Users/Jane Doe/.bun/bin/bun.exe",
			"C:\\Users/Jane Doe\\.bun/bin\\bun.exe",
		]) {
			expect(withoutSpaces(path, shortPath)).toBe(
				"C:\\Users\\JANEDO~1\\.bun\\bin\\bun.exe",
			);
		}
	});

	test("does not look anything up for a path without a space", () => {
		const never = (path: string): string | null => {
			throw new Error(`looked up ${path}`);
		};
		expect(withoutSpaces("C:\\bun\\bun.exe", never)).toBe("C:\\bun\\bun.exe");
		expect(withoutSpaces("--mcp", never)).toBe("--mcp");
	});

	test("keeps the whole path when a folder has no short name", () => {
		// 8.3 names can be turned off per drive; half a rewrite helps no one.
		const path = "C:\\Users\\Jane Doe\\other apps\\bun.exe";
		expect(withoutSpaces(path, shortPath)).toBe(path);
		expect(withoutSpaces(path, (p) => p)).toBe(path);
	});
});

describe("detectLauncher", () => {
	test("rewrites the runtime and the CLI entry", () => {
		expect(
			detectLauncher({
				self: {
					execPath: "C:\\Users\\Jane Doe\\.bun\\bin\\bun.exe",
					script: "C:\\Users\\Jane Doe\\cli\\dist\\index.js",
				},
				which: () => null,
				shortPath,
				noCache: true,
			}),
		).toEqual({
			command: "C:\\Users\\JANEDO~1\\.bun\\bin\\bun.exe",
			args: ["C:\\Users\\JANEDO~1\\cli\\dist\\index.js", "--mcp"],
		});
	});

	test("rewrites an installed `maina`", () => {
		expect(
			detectLauncher({
				self: null,
				which: (cmd) =>
					cmd === "maina" ? "C:\\Users\\Jane Doe\\npm\\maina.cmd" : null,
				shortPath,
				noCache: true,
			}),
		).toEqual({
			command: "C:\\Users\\JANEDO~1\\npm\\maina.cmd",
			args: ["--mcp"],
		});
	});

	test.skipIf(process.platform === "win32")(
		"leaves paths with a space alone on macOS and Linux",
		() => {
			expect(
				detectLauncher({
					self: null,
					which: (cmd) => (cmd === "maina" ? "/Users/j d/bin/maina" : null),
					noCache: true,
				}).command,
			).toBe("/Users/j d/bin/maina");
		},
	);
});

describe.skipIf(process.platform !== "win32")("windowsShortPath", () => {
	const dir = mkdtempSync(join(tmpdir(), "maina-short-path-"));
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	for (const name of ["R & D 100% x", "Jane !D! Doe", "Zoë Müller"]) {
		test(`names the same file without a space: ${name}`, () => {
			const folder = join(dir, "Jane Doe", name);
			mkdirSync(folder, { recursive: true });
			writeFileSync(join(folder, "index.js"), name);
			const file = join(folder, "index.js");
			for (const path of [file, file.replaceAll("\\", "/")]) {
				const short = withoutSpaces(path, windowsShortPath);
				expect(short).not.toContain(" ");
				expect(readFileSync(short, "utf-8")).toBe(name);
			}
		});
	}

	test("returns null for a path that does not exist", () => {
		expect(windowsShortPath(join(dir, "no such folder"))).toBeNull();
	});
});
