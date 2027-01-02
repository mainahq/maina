/**
 * How the `maina` bin picks its runtime: Bun when it is on PATH, else the
 * Node that started the bin, which only prints the version and help (#294).
 */

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { findBun, runsWithoutBun } from "../launch";

const only =
	(...files: readonly string[]) =>
	(file: string): boolean =>
		files.includes(file);

describe("findBun", () => {
	test("returns the first bun on PATH", () => {
		expect(
			findBun({
				path: "/usr/bin:/u/.bun/bin:/opt/bin",
				platform: "linux",
				canRun: only("/u/.bun/bin/bun", "/opt/bin/bun"),
			}),
		).toBe("/u/.bun/bin/bun");
	});

	test("returns null when no PATH entry has one", () => {
		const canRun = only("/opt/bin/bun");
		expect(
			findBun({ path: "/usr/bin:/bin", platform: "darwin", canRun }),
		).toBeNull();
		expect(findBun({ path: undefined, platform: "darwin", canRun })).toBeNull();
	});

	test("never looks in the working directory", () => {
		// An empty or relative entry would run a `bun` the repo ships.
		const all = () => true;
		expect(
			findBun({ path: ":.:bin", platform: "linux", canRun: all }),
		).toBeNull();
		expect(
			findBun({ path: ";.;bin", platform: "win32", canRun: all }),
		).toBeNull();
	});

	test("on Windows it is bun.exe, on a `;` separated PATH", () => {
		expect(
			findBun({
				path: "C:\\Windows;C:\\Users\\x\\.bun\\bin",
				platform: "win32",
				canRun: only("C:\\Users\\x\\.bun\\bin\\bun.exe"),
			}),
		).toBe("C:\\Users\\x\\.bun\\bin\\bun.exe");
	});

	test("on Windows it finds the exe behind `npm install -g bun`", () => {
		// npm puts only launcher scripts (bun.cmd, bun.ps1) on PATH.
		const exe =
			"C:\\Users\\x\\AppData\\Roaming\\npm\\node_modules\\bun\\bin\\bun.exe";
		expect(
			findBun({
				path: "C:\\Users\\x\\AppData\\Roaming\\npm",
				platform: "win32",
				canRun: only(exe),
			}),
		).toBe(exe);
	});
});

describe("runsWithoutBun", () => {
	test("allows only the version and help flags", () => {
		expect(runsWithoutBun(["--version"])).toBe(true);
		expect(runsWithoutBun(["-V"])).toBe(true);
		expect(runsWithoutBun(["--help"])).toBe(true);
		expect(runsWithoutBun(["-h"])).toBe(true);
	});

	test("refuses every command, and no arguments at all", () => {
		expect(runsWithoutBun([])).toBe(false);
		expect(runsWithoutBun(["verify"])).toBe(false);
		expect(runsWithoutBun(["setup", "--yes"])).toBe(false);
		expect(runsWithoutBun(["verify", "--help"])).toBe(false);
	});
});

describe("handOver without execve (Node before 22.15)", () => {
	const launch = join(import.meta.dir, "..", "launch.ts");
	const child = [
		'for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { console.log(s); process.exit(7); });',
		"setInterval(() => {}, 1000);",
		'console.log("ready");',
	].join("\n");
	const parent = [
		`import { handOver } from ${JSON.stringify(launch)};`,
		"process.execve = undefined;",
		`await handOver(process.execPath, ["-e", ${JSON.stringify(child)}]);`,
	].join("\n");

	for (const signal of ["SIGINT", "SIGTERM"] as const) {
		test.skipIf(process.platform === "win32")(
			`passes on ${signal} sent to it alone, and the exit code`,
			async () => {
				const proc = Bun.spawn([process.execPath, "-e", parent], {
					stdout: "pipe",
				});
				const reader = proc.stdout.getReader();
				const read = async (): Promise<string> =>
					new TextDecoder().decode((await reader.read()).value);
				expect(await read()).toBe("ready\n");
				proc.kill(signal);
				expect(await read()).toBe(`${signal}\n`);
				expect(await proc.exited).toBe(7);
			},
		);
	}
});
