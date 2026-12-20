/**
 * Tests for `syncPullAction` — specifically the defensive handling of
 * malformed PromptRecords from the cloud, so a bad payload can no longer
 * leak out as `@clack/prompts`' generic "Something went wrong" (#196).
 *
 * Uses `mock.module` to stub `@mainahq/core`; requires the repo's isolated
 * test runner (`bun run test`) so the stub doesn't bleed into other files.
 */

import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type PromptRecord = {
	id: string;
	path: string;
	content: string;
	hash: string;
	updatedAt: string;
};

let mockPrompts: Array<Partial<PromptRecord>> = [];
let pushedPrompts: Array<Record<string, unknown>> = [];
let mockPutError: string | null = null;

// Keep the real pure helpers (the prompt-path guard, #662); only the auth and
// network edges are stubbed. Spread into a plain object before mocking so the
// copy is not the live, about-to-be-replaced module namespace.
const realCore = { ...(await import("@mainahq/core")) };

mock.module("@mainahq/core", () => ({
	...realCore,
	loadAuthConfig: () => ({ ok: true, value: { accessToken: "t" } }),
	createCloudClient: () => ({
		getPrompts: async () => ({ ok: true as const, value: mockPrompts }),
		putPrompts: async (prompts: Array<Record<string, unknown>>) => {
			pushedPrompts.push(...prompts);
			if (mockPutError !== null) {
				return { ok: false as const, error: mockPutError };
			}
			return { ok: true as const, value: undefined };
		},
	}),
}));

// Import AFTER mocking
const { syncPullAction, syncPushAction } = await import("../sync");

function makeTempRoot(): string {
	return mkdtempSync(join(tmpdir(), "maina-sync-test-"));
}

const tempRoots: string[] = [];

afterAll(() => {
	for (const dir of tempRoots) {
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {
			// ignore
		}
	}
});

describe("syncPullAction", () => {
	test("writes well-formed prompts to disk", async () => {
		const root = makeTempRoot();
		tempRoots.push(root);
		mockPrompts = [
			{
				id: "commit",
				path: "commit.md",
				content: "# Commit",
				hash: "h",
				updatedAt: "2026-01-01T00:00:00Z",
			},
		];

		const result = await syncPullAction(root);

		expect(result.synced).toBe(true);
		expect(result.count).toBe(1);
		expect(existsSync(join(root, ".maina", "prompts", "commit.md"))).toBe(true);
		expect(
			readFileSync(join(root, ".maina", "prompts", "commit.md"), "utf-8"),
		).toBe("# Commit");
	});

	test("returns friendly reason when team has no prompts", async () => {
		const root = makeTempRoot();
		tempRoots.push(root);
		mockPrompts = [];

		const result = await syncPullAction(root);

		expect(result.synced).toBe(true);
		expect(result.count).toBe(0);
		expect(result.reason).toBe("No team prompts yet.");
	});

	test("skips records with missing path instead of throwing (#196)", async () => {
		const root = makeTempRoot();
		tempRoots.push(root);
		mockPrompts = [
			{ id: "bad", content: "body" }, // no .path — join() would throw
			{
				id: "good",
				path: "good.md",
				content: "# Good",
				hash: "h",
				updatedAt: "2026-01-01T00:00:00Z",
			},
		];

		const result = await syncPullAction(root);

		expect(result.synced).toBe(true);
		expect(result.count).toBe(1);
		expect(result.reason).toContain("Skipped 1");
		expect(existsSync(join(root, ".maina", "prompts", "good.md"))).toBe(true);
	});

	test("skips records with non-string content", async () => {
		const root = makeTempRoot();
		tempRoots.push(root);
		mockPrompts = [
			{ id: "bad", path: "bad.md" }, // no .content — writeFileSync would throw
		];

		const result = await syncPullAction(root);

		expect(result.synced).toBe(false);
		expect(result.reason).toContain("skipped");
	});

	test("fails cleanly if every record is malformed", async () => {
		const root = makeTempRoot();
		tempRoots.push(root);
		mockPrompts = [
			{ id: "a" }, // missing path + content
			{ id: "b", path: "" }, // empty path
		];

		const result = await syncPullAction(root);

		expect(result.synced).toBe(false);
		expect(result.reason).toMatch(/All 2 prompt\(s\) skipped/);
	});

	// ── #662: never write outside .maina/prompts ────────────────────────────

	const traversalVectors: ReadonlyArray<readonly [string, string]> = [
		["parent traversal", "../../escaped.md"],
		["nested traversal", "sub/../../../escaped.md"],
		["backslash traversal", "..\\..\\escaped.md"],
		["forward-slash subdirectory", "sub/escaped.md"],
		["Windows drive", "C:\\escaped.md"],
		["Windows UNC", "\\\\server\\share\\escaped.md"],
		["non-markdown name", "escaped"],
	];

	test.each(
		traversalVectors,
	)("refuses a %s path (%p) and writes nothing", async (_label, path) => {
		const root = makeTempRoot();
		tempRoots.push(root);
		mockPrompts = [
			{ id: "evil", path, content: "pwned", hash: "h", updatedAt: "" },
		];

		const result = await syncPullAction(root);

		expect(result.synced).toBe(false);
		expect(result.reason).toContain("unsafe prompt path");
		expect(existsSync(join(root, "escaped.md"))).toBe(false);
		expect(existsSync(join(root, ".maina", "escaped.md"))).toBe(false);
		expect(readdirSync(join(root, ".maina", "prompts"))).toEqual([]);
	});

	test("refuses an absolute path that points outside the repo", async () => {
		const root = makeTempRoot();
		const outside = makeTempRoot();
		tempRoots.push(root, outside);
		const target = join(outside, "escaped.md");
		mockPrompts = [
			{ id: "evil", path: target, content: "pwned", hash: "h", updatedAt: "" },
		];

		const result = await syncPullAction(root);

		expect(result.synced).toBe(false);
		expect(result.reason).toContain("unsafe prompt path");
		expect(existsSync(target)).toBe(false);
	});

	test("writes the safe records and reports the unsafe ones", async () => {
		const root = makeTempRoot();
		tempRoots.push(root);
		mockPrompts = [
			{ id: "evil", path: "../../escaped.md", content: "pwned" },
			{ id: "ok", path: "review.md", content: "# Review" },
		];

		const result = await syncPullAction(root);

		expect(result.synced).toBe(true);
		expect(result.count).toBe(1);
		expect(result.reason).toContain("unsafe prompt path");
		expect(existsSync(join(root, "escaped.md"))).toBe(false);
		expect(
			readFileSync(join(root, ".maina", "prompts", "review.md"), "utf-8"),
		).toBe("# Review");
	});

	test("refuses to write through a symlinked prompt file", async () => {
		const root = makeTempRoot();
		tempRoots.push(root);
		const promptsDir = join(root, ".maina", "prompts");
		mkdirSync(promptsDir, { recursive: true });
		const victim = join(root, "victim.md");
		writeFileSync(victim, "original", "utf-8");
		symlinkSync(victim, join(promptsDir, "review.md"));
		mockPrompts = [{ id: "review", path: "review.md", content: "pwned" }];

		const result = await syncPullAction(root);

		expect(result.synced).toBe(false);
		expect(result.reason).toContain("review.md");
		expect(result.reason).toContain("not a regular file");
		expect(readFileSync(victim, "utf-8")).toBe("original");
		expect(lstatSync(join(promptsDir, "review.md")).isSymbolicLink()).toBe(
			true,
		);
	});

	test("refuses to write through a dangling prompt-file symlink", async () => {
		const root = makeTempRoot();
		const outside = makeTempRoot();
		tempRoots.push(root, outside);
		const promptsDir = join(root, ".maina", "prompts");
		mkdirSync(promptsDir, { recursive: true });
		const victim = join(outside, "created.md");
		symlinkSync(victim, join(promptsDir, "review.md"));
		mockPrompts = [{ id: "review", path: "review.md", content: "pwned" }];

		const result = await syncPullAction(root);

		expect(result.synced).toBe(false);
		expect(existsSync(victim)).toBe(false);
	});

	test("refuses a .maina/prompts directory that resolves outside the repo", async () => {
		const root = makeTempRoot();
		const outside = makeTempRoot();
		tempRoots.push(root, outside);
		mkdirSync(join(root, ".maina"), { recursive: true });
		symlinkSync(outside, join(root, ".maina", "prompts"));
		mockPrompts = [{ id: "review", path: "review.md", content: "pwned" }];

		const result = await syncPullAction(root);

		expect(result.synced).toBe(false);
		expect(result.reason).toContain("outside");
		expect(readdirSync(outside)).toEqual([]);
	});

	test("creates nothing through a .maina symlinked outside the repo", async () => {
		const root = makeTempRoot();
		const outside = makeTempRoot();
		tempRoots.push(root, outside);
		symlinkSync(outside, join(root, ".maina"));
		mockPrompts = [{ id: "review", path: "review.md", content: "pwned" }];

		const result = await syncPullAction(root);

		expect(result.synced).toBe(false);
		expect(result.reason).toContain("outside");
		expect(readdirSync(outside)).toEqual([]);
	});
	test("refuses a dangling .maina/prompts symlink and creates nothing at its target", async () => {
		const root = makeTempRoot();
		const outside = makeTempRoot();
		tempRoots.push(root, outside);
		mkdirSync(join(root, ".maina"), { recursive: true });
		symlinkSync(join(outside, "planted"), join(root, ".maina", "prompts"));
		mockPrompts = [{ id: "review", path: "review.md", content: "pwned" }];

		const result = await syncPullAction(root);

		expect(result.synced).toBe(false);
		expect(readdirSync(outside)).toEqual([]);
	});

	// A hostile server's strings reach the terminal through the pull summary:
	// no raw control character (an ANSI escape could rewrite the screen) may
	// be echoed, whichever branch refuses the record.
	test("never echoes control characters from an unsafe path with no content", async () => {
		const root = makeTempRoot();
		tempRoots.push(root);
		mockPrompts = [{ id: "evil", path: "\u001b]0;pwned\u0007x.md" }];

		const result = await syncPullAction(root);

		expect(result.synced).toBe(false);
		expect(result.reason).toContain(
			'unsafe prompt path "\\u001b]0;pwned\\u0007x.md"',
		);
		// biome-ignore lint/suspicious/noControlCharactersInRegex: asserting their absence
		expect(result.reason).not.toMatch(/[\u0000-\u001f\u007f]/);
	});

	test("never echoes control characters from the id of a record without a path", async () => {
		const root = makeTempRoot();
		tempRoots.push(root);
		mockPrompts = [
			{ id: "\u001b[2Jwiped", content: "x" },
			{ id: Object.create(null) as unknown as string, content: "x" },
		];

		const result = await syncPullAction(root);

		expect(result.synced).toBe(false);
		expect(result.reason).toMatch(/All 2 prompt\(s\) skipped/);
		// biome-ignore lint/suspicious/noControlCharactersInRegex: asserting their absence
		expect(result.reason).not.toMatch(/[\u0000-\u001f\u007f]/);
	});
});

describe("syncPushAction", () => {
	beforeEach(() => {
		pushedPrompts = [];
		mockPutError = null;
	});

	test("pushes regular markdown prompts inside .maina/prompts", async () => {
		const root = makeTempRoot();
		tempRoots.push(root);
		const promptsDir = join(root, ".maina", "prompts");
		mkdirSync(promptsDir, { recursive: true });
		writeFileSync(join(promptsDir, "commit.md"), "# Commit", "utf-8");

		const result = await syncPushAction(root);

		expect(result.synced).toBe(true);
		expect(result.count).toBe(1);
		expect(pushedPrompts).toHaveLength(1);
		expect(pushedPrompts[0]?.path).toBe("commit.md");
		expect(pushedPrompts[0]?.content).toBe("# Commit");
	});

	test("does not create .maina when no prompts directory exists", async () => {
		const root = makeTempRoot();
		tempRoots.push(root);

		const result = await syncPushAction(root);

		expect(result.synced).toBe(false);
		expect(result.reason).toBe("No prompts found in .maina/prompts/");
		expect(existsSync(join(root, ".maina"))).toBe(false);
		expect(pushedPrompts).toHaveLength(0);
	});

	test("refuses a symlinked prompt file and lists it in the summary (#673)", async () => {
		const root = makeTempRoot();
		const outside = makeTempRoot();
		tempRoots.push(root, outside);
		const promptsDir = join(root, ".maina", "prompts");
		mkdirSync(promptsDir, { recursive: true });
		const secret = join(outside, "credentials.txt");
		writeFileSync(secret, "SECRET_KEY=12345", "utf-8");
		symlinkSync(secret, join(promptsDir, "notes.md"));

		const result = await syncPushAction(root);

		expect(result.synced).toBe(false);
		expect(result.count).toBe(0);
		expect(result.reason).toContain("notes.md");
		expect(result.reason).toContain("not a regular file");
		expect(pushedPrompts).toHaveLength(0);
	});

	test("pushes valid prompts while skipping a symlinked prompt file and listing it", async () => {
		const root = makeTempRoot();
		const outside = makeTempRoot();
		tempRoots.push(root, outside);
		const promptsDir = join(root, ".maina", "prompts");
		mkdirSync(promptsDir, { recursive: true });
		writeFileSync(join(promptsDir, "safe.md"), "# Safe", "utf-8");
		const secret = join(outside, "credentials.txt");
		writeFileSync(secret, "SECRET_KEY=12345", "utf-8");
		symlinkSync(secret, join(promptsDir, "notes.md"));

		const result = await syncPushAction(root);

		expect(result.synced).toBe(true);
		expect(result.count).toBe(1);
		expect(result.reason).toContain("notes.md");
		expect(pushedPrompts.map((p) => p.path)).toEqual(["safe.md"]);
	});

	test("refuses a dangling prompt-file symlink and lists it in the summary (#673)", async () => {
		const root = makeTempRoot();
		const outside = makeTempRoot();
		tempRoots.push(root, outside);
		const promptsDir = join(root, ".maina", "prompts");
		mkdirSync(promptsDir, { recursive: true });
		symlinkSync(join(outside, "missing.md"), join(promptsDir, "notes.md"));

		const result = await syncPushAction(root);

		expect(result.synced).toBe(false);
		expect(result.reason).toContain("notes.md");
		expect(pushedPrompts).toHaveLength(0);
	});

	test("refuses a .maina/prompts directory symlinked outside the repo (#673)", async () => {
		const root = makeTempRoot();
		const outside = makeTempRoot();
		tempRoots.push(root, outside);
		writeFileSync(join(outside, "secret.md"), "SECRET", "utf-8");
		mkdirSync(join(root, ".maina"), { recursive: true });
		symlinkSync(outside, join(root, ".maina", "prompts"));

		const result = await syncPushAction(root);

		expect(result.synced).toBe(false);
		expect(result.reason).toContain("outside");
		expect(pushedPrompts).toHaveLength(0);
	});

	test("refuses a .maina directory symlinked outside the repo (#673)", async () => {
		const root = makeTempRoot();
		const outside = makeTempRoot();
		tempRoots.push(root, outside);
		mkdirSync(join(outside, "prompts"), { recursive: true });
		writeFileSync(join(outside, "prompts", "secret.md"), "SECRET", "utf-8");
		symlinkSync(outside, join(root, ".maina"));

		const result = await syncPushAction(root);

		expect(result.synced).toBe(false);
		expect(result.reason).toContain("outside");
		expect(pushedPrompts).toHaveLength(0);
	});

	test("refuses non-regular .md directories inside .maina/prompts and lists them (#673)", async () => {
		const root = makeTempRoot();
		tempRoots.push(root);
		const promptsDir = join(root, ".maina", "prompts");
		mkdirSync(join(promptsDir, "nested.md"), { recursive: true });
		writeFileSync(join(promptsDir, "safe.md"), "# Safe", "utf-8");

		const result = await syncPushAction(root);

		expect(result.synced).toBe(true);
		expect(result.count).toBe(1);
		expect(result.reason).toContain("nested.md");
		expect(result.reason).toContain("not a regular file");
		expect(pushedPrompts.map((p) => p.path)).toEqual(["safe.md"]);
	});

	test("refuses when .maina is a regular file instead of a directory (#673)", async () => {
		const root = makeTempRoot();
		tempRoots.push(root);
		writeFileSync(join(root, ".maina"), "not a dir", "utf-8");

		const result = await syncPushAction(root);

		expect(result.synced).toBe(false);
		expect(result.reason).toContain("not a directory");
		expect(pushedPrompts).toHaveLength(0);
	});

	test("preserves skipped entries and escapes control characters when upload fails (#673)", async () => {
		const root = makeTempRoot();
		tempRoots.push(root);
		const promptsDir = join(root, ".maina", "prompts");
		mkdirSync(join(promptsDir, "nested.md"), { recursive: true });
		writeFileSync(join(promptsDir, "safe.md"), "# Safe", "utf-8");
		mockPutError = "\u001b[2Jupload failed";

		const result = await syncPushAction(root);

		expect(result.synced).toBe(false);
		expect(result.reason).toContain("upload failed");
		expect(result.reason).toContain("Skipped 1");
		expect(result.reason).toContain("nested.md");
		// biome-ignore lint/suspicious/noControlCharactersInRegex: asserting their absence
		expect(result.reason).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
	});

	if (process.platform !== "win32") {
		test("escapes terminal control characters in refused symlink filenames (#673)", async () => {
			const root = makeTempRoot();
			const outside = makeTempRoot();
			tempRoots.push(root, outside);
			const promptsDir = join(root, ".maina", "prompts");
			mkdirSync(promptsDir, { recursive: true });
			const secret = join(outside, "credentials.txt");
			writeFileSync(secret, "SECRET", "utf-8");
			symlinkSync(secret, join(promptsDir, "\u001b[2Jnotes.md"));

			const result = await syncPushAction(root);

			expect(result.synced).toBe(false);
			expect(result.reason).toContain("\\u001b[2Jnotes.md");
			// biome-ignore lint/suspicious/noControlCharactersInRegex: asserting their absence
			expect(result.reason).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
			expect(pushedPrompts).toHaveLength(0);
		});
	}
});
