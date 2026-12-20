/**
 * `maina sync push` — Upload local prompts to maina cloud.
 * `maina sync pull` — Download team prompts from maina cloud.
 */

import { createHash } from "node:crypto";
import {
	closeSync,
	constants,
	lstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { intro, log, outro, spinner } from "@clack/prompts";
import type { PromptPathError, PromptRecord, Result } from "@mainahq/core";
import {
	createCloudClient,
	isPathWithin,
	loadAuthConfig,
	promptFileName,
} from "@mainahq/core";
import { Command } from "commander";

// ── Constants ───────────────────────────────────────────────────────────────

const DEFAULT_CLOUD_URL =
	process.env.MAINA_CLOUD_URL ?? "https://api.mainahq.com";

// ── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Create a new file or truncate an existing one, but never follow a
 * symlink at the final component (#662). `O_NOFOLLOW` is POSIX-only; on
 * Windows the `lstat` check in `writePromptFile` is the guard.
 */
const WRITE_NO_FOLLOW =
	constants.O_WRONLY |
	constants.O_CREAT |
	constants.O_TRUNC |
	(constants.O_NOFOLLOW ?? 0);

/**
 * Open an existing prompt for reading without following a symlink at the final
 * component (#673). On Windows `O_NOFOLLOW` is 0; `lstat` in `readPromptFile`
 * enforces the check there.
 */
const READ_NO_FOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

/**
 * A printable label for a record's untrusted `id`: JSON-escaped when it is
 * a string (no raw control characters reach the terminal), else its type.
 * Never `String()` it: that throws on a null-prototype object (#662).
 */
function recordLabel(id: unknown): string {
	if (typeof id === "string") return JSON.stringify(id);
	if (typeof id === "number") return String(id);
	return id === undefined || id === null ? "?" : `(${typeof id})`;
}

/** The pull summary's line for a refused path; the path is JSON-escaped. */
function describePromptPathError(error: PromptPathError): string {
	switch (error.kind) {
		case "not-a-string":
			return `unsafe prompt path (${error.type})`;
		case "unsafe-name":
			return `unsafe prompt path ${JSON.stringify(error.path)}`;
		default: {
			const unreachable: never = error;
			return unreachable;
		}
	}
}

function errorMessage(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

/**
 * Writes a pulled prompt to `<promptsDir>/<fileName>`. `fileName` has
 * already passed `promptFileName`; this refuses what only the file system
 * can reveal: an existing symlink (or directory) at that name, which a
 * checked-in repo could plant to redirect the write (#662).
 */
function writePromptFile(
	promptsDir: string,
	fileName: string,
	content: string,
): string | null {
	const filePath = join(promptsDir, fileName);
	try {
		if (!lstatSync(filePath).isFile()) {
			return `${fileName} (not a regular file; refusing to write through it)`;
		}
	} catch {
		// Does not exist yet: the no-follow write below creates it.
	}
	let fd: number | undefined;
	try {
		fd = openSync(filePath, WRITE_NO_FOLLOW, 0o644);
		writeFileSync(fd, content, "utf-8");
		return null;
	} catch (e) {
		return `${fileName} (${errorMessage(e)})`;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

/**
 * Resolves each directory in turn (parent first) and checks it stays strictly
 * inside `root` (#662, #673). When `create` is true (pull), creates missing
 * directories; when false (push), returns `null` if any level does not exist
 * while still refusing dangling or escaping symlinks.
 */
function ensureDirsInside(
	root: string,
	dirs: readonly string[],
	create = true,
): Result<string | null, string> {
	let realRoot: string;
	try {
		realRoot = realpathSync(root);
	} catch (e) {
		return {
			ok: false,
			error: `Could not resolve ${root}: ${errorMessage(e)}`,
		};
	}
	let real = realRoot;
	for (const dir of dirs) {
		if (create) {
			try {
				mkdirSync(dir, { recursive: true });
				real = realpathSync(dir);
			} catch (e) {
				return {
					ok: false,
					error: `Could not create ${dir}: ${errorMessage(e)}`,
				};
			}
		} else {
			let stat: ReturnType<typeof lstatSync>;
			try {
				stat = lstatSync(dir);
			} catch (e) {
				const code = (e as NodeJS.ErrnoException).code;
				if (code === "ENOENT") {
					return { ok: true, value: null };
				}
				return {
					ok: false,
					error: `Could not inspect ${dir}: ${errorMessage(e)}`,
				};
			}
			try {
				real = realpathSync(dir);
			} catch (e) {
				if (stat.isSymbolicLink()) {
					return {
						ok: false,
						error: `${dir} is a broken symlink (resolves outside the repository); refusing to read prompts there.`,
					};
				}
				return {
					ok: false,
					error: `Could not resolve ${dir}: ${errorMessage(e)}`,
				};
			}
			if (stat.isSymbolicLink() && !isPathWithin(realRoot, real)) {
				return {
					ok: false,
					error: `${dir} resolves outside the repository (${real}); refusing to read prompts there.`,
				};
			}
			if (stat.isSymbolicLink()) {
				return {
					ok: false,
					error: `${dir} is a symlink; refusing to read prompts through it.`,
				};
			}
			if (!stat.isDirectory()) {
				return {
					ok: false,
					error: `${dir} is not a directory; refusing to read prompts there.`,
				};
			}
		}
		if (!isPathWithin(realRoot, real)) {
			return {
				ok: false,
				error: `${dir} resolves outside the repository (${real}); refusing to ${create ? "write" : "read"} prompts there.`,
			};
		}
	}
	return { ok: true, value: real };
}

function hashContent(content: string): string {
	return createHash("sha256").update(content).digest("hex");
}

function readPromptFile(
	promptsDir: string,
	realRoot: string,
	file: string,
): Result<string, string> {
	const filePath = join(promptsDir, file);
	try {
		if (!lstatSync(filePath).isFile()) {
			return {
				ok: false,
				error: `${file} (not a regular file; refusing to read through it)`,
			};
		}
		const realFile = realpathSync(filePath);
		if (!isPathWithin(realRoot, realFile)) {
			return {
				ok: false,
				error: `${file} (resolves outside the repository: ${realFile})`,
			};
		}
	} catch (e) {
		return { ok: false, error: `${file} (${errorMessage(e)})` };
	}

	let fd: number | undefined;
	try {
		fd = openSync(filePath, READ_NO_FOLLOW);
		return { ok: true, value: readFileSync(fd, "utf-8") };
	} catch (e) {
		return { ok: false, error: `${file} (${errorMessage(e)})` };
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

function loadLocalPrompts(
	promptsDir: string,
	realRoot: string,
): { prompts: PromptRecord[]; skipped: string[] } {
	const files = readdirSync(promptsDir).filter((f) => f.endsWith(".md"));
	const prompts: PromptRecord[] = [];
	const skipped: string[] = [];

	for (const file of files) {
		const read = readPromptFile(promptsDir, realRoot, file);
		if (!read.ok) {
			skipped.push(read.error);
			continue;
		}
		prompts.push({
			id: file.replace(/\.md$/, ""),
			path: file,
			content: read.value,
			hash: hashContent(read.value),
			updatedAt: new Date().toISOString(),
		});
	}

	return { prompts, skipped };
}

// ── Push Action ─────────────────────────────────────────────────────────────

interface SyncActionResult {
	synced: boolean;
	count: number;
	reason?: string;
}

export async function syncPushAction(cwd?: string): Promise<SyncActionResult> {
	const root = cwd ?? process.cwd();
	const promptsDir = join(root, ".maina", "prompts");

	const authResult = loadAuthConfig();
	if (!authResult.ok) {
		return { synced: false, count: 0, reason: authResult.error };
	}

	const dirs = ensureDirsInside(
		root,
		[join(root, ".maina"), promptsDir],
		false,
	);
	if (!dirs.ok) {
		return { synced: false, count: 0, reason: dirs.error };
	}
	if (dirs.value === null) {
		return {
			synced: false,
			count: 0,
			reason: "No prompts found in .maina/prompts/",
		};
	}

	let realRoot: string;
	try {
		realRoot = realpathSync(root);
	} catch (e) {
		return {
			synced: false,
			count: 0,
			reason: `Could not resolve ${root}: ${errorMessage(e)}`,
		};
	}

	const { prompts, skipped } = loadLocalPrompts(dirs.value, realRoot);
	if (prompts.length === 0 && skipped.length > 0) {
		return {
			synced: false,
			count: 0,
			reason: `All ${skipped.length} prompt(s) skipped: ${skipped.join(", ")}`,
		};
	}
	if (prompts.length === 0) {
		return {
			synced: false,
			count: 0,
			reason: "No prompts found in .maina/prompts/",
		};
	}

	const client = createCloudClient({
		baseUrl: DEFAULT_CLOUD_URL,
		token: authResult.value.accessToken,
	});

	const result = await client.putPrompts(prompts);
	if (!result.ok) {
		const errMsg =
			typeof result.error === "string"
				? result.error
				: JSON.stringify(result.error);
		return { synced: false, count: 0, reason: errMsg };
	}

	return {
		synced: true,
		count: prompts.length,
		reason:
			skipped.length > 0
				? `Skipped ${skipped.length}: ${skipped.join(", ")}`
				: undefined,
	};
}

// ── Pull Action ─────────────────────────────────────────────────────────────

export async function syncPullAction(cwd?: string): Promise<SyncActionResult> {
	const root = cwd ?? process.cwd();
	const promptsDir = join(root, ".maina", "prompts");

	const authResult = loadAuthConfig();
	if (!authResult.ok) {
		return { synced: false, count: 0, reason: authResult.error };
	}

	const client = createCloudClient({
		baseUrl: DEFAULT_CLOUD_URL,
		token: authResult.value.accessToken,
	});

	const result = await client.getPrompts();
	if (!result.ok) {
		const errMsg =
			typeof result.error === "string"
				? result.error
				: JSON.stringify(result.error);
		return { synced: false, count: 0, reason: errMsg };
	}

	const prompts = result.value ?? [];
	if (prompts.length === 0) {
		return {
			synced: true,
			count: 0,
			reason: "No team prompts yet.",
		};
	}

	// A symlinked `.maina` or `.maina/prompts` (e.g. checked into a hostile
	// repo) would send every write elsewhere: each level must resolve inside
	// the repo before anything is created in it or written to it (#662).
	const dirs = ensureDirsInside(root, [join(root, ".maina"), promptsDir]);
	if (!dirs.ok) {
		return { synced: false, count: 0, reason: dirs.error };
	}
	const realPromptsDir = dirs.value;
	if (realPromptsDir === null) {
		return {
			synced: false,
			count: 0,
			reason: `Could not resolve ${promptsDir}`,
		};
	}

	let written = 0;
	const skipped: string[] = [];

	for (const prompt of prompts) {
		// Defensive: a malformed server payload (missing path/content) used to
		// throw out of the loop and leave `@clack/prompts`' spinner monitor to
		// print a generic "Something went wrong" (see #196).
		if (typeof prompt?.path !== "string" || prompt.path.length === 0) {
			skipped.push(`<unknown id=${recordLabel(prompt?.id)}>`);
			continue;
		}

		// The path is untrusted cloud input: only a flat `*.md` name (#662).
		// Checked before anything echoes it, so the summary never carries a
		// raw control character from the server.
		const fileName = promptFileName(prompt.path);
		if (!fileName.ok) {
			skipped.push(describePromptPathError(fileName.error));
			continue;
		}
		if (typeof prompt.content !== "string") {
			skipped.push(fileName.value);
			continue;
		}

		const failure = writePromptFile(
			realPromptsDir,
			fileName.value,
			prompt.content,
		);
		if (failure === null) {
			written++;
		} else {
			skipped.push(failure);
		}
	}

	if (written === 0 && skipped.length > 0) {
		return {
			synced: false,
			count: 0,
			reason: `All ${skipped.length} prompt(s) skipped: ${skipped.join(", ")}`,
		};
	}

	return {
		synced: true,
		count: written,
		reason:
			skipped.length > 0
				? `Skipped ${skipped.length}: ${skipped.join(", ")}`
				: undefined,
	};
}

// ── Commander Command ───────────────────────────────────────────────────────

export function syncCommand(): Command {
	const cmd = new Command("sync").description("Sync prompts with maina cloud");

	cmd
		.command("push")
		.description("Upload local prompts to the cloud")
		.action(async () => {
			intro("maina sync push");

			const s = spinner();
			s.start("Uploading prompts...");

			const result = await syncPushAction();

			if (result.synced) {
				s.stop("Done");
				log.success(`Pushed ${result.count} prompt(s) to cloud.`);
				if (result.reason) {
					log.warning(result.reason);
				}
				outro("Sync complete.");
			} else {
				s.stop("Failed");
				log.error(
					typeof result.reason === "string"
						? result.reason
						: String(result.reason ?? "Unknown error"),
				);
				outro("Sync failed.");
			}
		});

	cmd
		.command("pull")
		.description("Download team prompts from the cloud")
		.action(async () => {
			intro("maina sync pull");

			const s = spinner();
			s.start("Downloading prompts...");

			const result = await syncPullAction();

			if (result.synced) {
				s.stop("Done");
				if (result.count === 0 && result.reason) {
					// Empty team — show the friendly message instead of "Pulled 0".
					log.info(result.reason);
				} else {
					log.success(`Pulled ${result.count} prompt(s) from cloud.`);
					if (result.reason) {
						// Partial success: some records were malformed and skipped.
						log.warning(result.reason);
					}
				}
				outro("Sync complete.");
			} else {
				s.stop("Failed");
				log.error(
					typeof result.reason === "string"
						? result.reason
						: String(result.reason ?? "Unknown error"),
				);
				outro("Sync failed.");
			}
		});

	return cmd;
}
