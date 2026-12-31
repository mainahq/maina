/**
 * Windows paths without spaces, for the entries MCP hosts launch.
 *
 * Cursor on Windows joins an entry's command and args into one command line
 * without quoting them, so `C:\Users\Jane Doe\.bun\bin\bun.exe` runs
 * `C:\Users\Jane`. The short (8.3) name Windows keeps for each folder
 * (`C:\Users\JANEDO~1`) opens the same file, in hosts that quote as well.
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { win32 } from "node:path";

/** The short form of an existing path, or null when there is none. */
export type ShortPath = (path: string) => string | null;

/**
 * `path` with each folder that holds a space under its short name. The path
 * comes back unchanged when one of them has none: short names can be turned
 * off per drive.
 */
export function withoutSpaces(path: string, shortPath: ShortPath): string {
	if (!path.includes(" ")) return path;
	// Windows takes either slash, so a path may come with both.
	const segments = path.split(/[\\/]/);
	const names = segments.map((name, i) => {
		if (!name.includes(" ")) return name;
		const short = shortPath(segments.slice(0, i + 1).join("\\"));
		return short === null ? name : win32.basename(short);
	});
	return names.some((name) => name.includes(" ")) ? path : names.join("\\");
}

/** Ask cmd: neither Node nor Bun exposes `GetShortPathName`. */
export const windowsShortPath: ShortPath = (path) => {
	const cmd = win32.join(
		process.env.SystemRoot ?? "C:\\Windows",
		"System32",
		"cmd.exe",
	);
	// The path goes in through the environment, quotes included, so no
	// character in it is read as part of the command; `/v:off` covers `!`.
	// `/u` answers in UTF-16, not in the console's code page.
	const { stdout } = spawnSync(
		cmd,
		[
			"/d",
			"/u",
			"/v:off",
			"/s",
			"/c",
			"for %I in (%MAINA_LONG_PATH%) do @echo %~fsI",
		],
		{
			encoding: "utf16le",
			env: { ...process.env, MAINA_LONG_PATH: `"${path}"` },
			windowsHide: true,
		},
	);
	const short = stdout?.trim() ?? "";
	return short !== "" && existsSync(short) ? short : null;
};
