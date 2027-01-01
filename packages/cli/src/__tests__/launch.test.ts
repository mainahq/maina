/**
 * How the `maina` bin picks its runtime: Bun when it is on PATH (most
 * commands need it), else the Node that started the bin (#294).
 */

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { findBun } from "../launch";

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

describe("handOver without execve (Node before 22.15)", () => {
	const launch = join(import.meta.dir, "..", "launch.ts");
	const child = [
		'for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { console.log(s); process.exit(7); });',
		// Ends by itself, so a failed test leaves no process behind.
		"setTimeout(() => {}, 10_000);",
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

	test.skipIf(process.platform === "win32")(
		"passes on a signal that arrives before the spawn event",
		async () => {
			// The parent is busy from the moment the child exists, so the signal
			// is there before any event of the child is.
			const busy = parent.replace(
				/await (handOver\(.*\));$/,
				"const done = $1; Bun.sleepSync(1000); await done;",
			);
			const proc = Bun.spawn([process.execPath, "-e", busy], {
				stdout: "pipe",
			});
			const reader = proc.stdout.getReader();
			const read = async (): Promise<string> =>
				new TextDecoder().decode((await reader.read()).value);
			expect(await read()).toBe("ready\n");
			proc.kill("SIGTERM");
			expect(await proc.exited).toBe(7);
			expect(await read()).toBe("SIGTERM\n");
		},
	);

	test("leaves no signal listener behind when the command cannot start", async () => {
		const failed = [
			`import { handOver } from ${JSON.stringify(launch)};`,
			"process.execve = undefined;",
			'const started = await handOver("/nowhere/bun", []);',
			'const left = ["SIGINT", "SIGTERM", "SIGHUP"].map((s) => process.listenerCount(s));',
			"console.log(JSON.stringify({ started, left }));",
		].join("\n");
		const proc = Bun.spawn([process.execPath, "-e", failed], {
			stdout: "pipe",
		});
		expect(JSON.parse(await new Response(proc.stdout).text())).toEqual({
			started: false,
			left: [0, 0, 0],
		});
	});
});
