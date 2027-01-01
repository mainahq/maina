#!/usr/bin/env bun

// The CLI. Users start it through the `maina` bin (maina.ts), which picks the
// runtime; the line above is for running it from a checkout.

import { homedir } from "node:os";
import { sendCliErrorReport, VERSION } from "@mainahq/core";
import { processEnv } from "./env";
import { fetchNetwork, nodeFs, safeCwd } from "./ports";

// ── Top-level error handling ────────────────────────────────────────────────

// `DEBUG=1` and `NODE_DEBUG=1` are honoured as aliases — users naturally
// reach for the generic env vars before discovering our prefixed one.
const DEBUG =
	process.argv.includes("--debug") ||
	process.env.MAINA_DEBUG === "1" ||
	process.env.DEBUG === "1" ||
	process.env.NODE_DEBUG === "1";

function printAndReport(err: unknown, origin: string): void {
	const e = err instanceof Error ? err : new Error(String(err ?? "unknown"));
	const code = (e as Error & { code?: unknown }).code;
	const prefix =
		origin === "unhandledRejection" ? "Unhandled rejection" : "Error";
	const codeStr =
		typeof code === "string" || typeof code === "number" ? ` [${code}]` : "";
	process.stderr.write(`${prefix}${codeStr}: ${e.message}\n`);
	if (DEBUG && e.stack) {
		process.stderr.write(`${e.stack}\n`);
	} else {
		process.stderr.write(
			"(run with --debug, MAINA_DEBUG=1, or DEBUG=1 for full stack)\n",
		);
	}

	// Preserve the original failure code when one is available: a numeric
	// `err.code`, or whatever the app has already set on `process.exitCode`.
	// Fall back to 1.
	const existing = process.exitCode;
	const exitCode =
		typeof code === "number"
			? code
			: typeof existing === "number" && existing !== 0
				? existing
				: 1;
	process.exitCode = exitCode;

	// Fire-and-forget; never block the crash path on the network call.
	// `sendCliErrorReport` sends nothing unless crash reports are opted in,
	// swallows its own errors and times out at 1s. Without a readable working
	// directory the repo policy (which may opt out) can't be read, so send
	// nothing (fail closed).
	const root = safeCwd();
	if (root === undefined) process.exit(exitCode);
	void sendCliErrorReport(e, {
		env: processEnv,
		fs: nodeFs,
		network: fetchNetwork,
		root,
		mainaVersion: VERSION,
		argv: process.argv,
	}).finally(() => {
		process.exit(exitCode);
	});

	// Safety net: if telemetry somehow hangs past its own timeout, force exit
	// with the preserved code. `.unref()` lets Node terminate early if the
	// telemetry promise resolved first.
	setTimeout(() => process.exit(exitCode), 1500).unref?.();
}

// MCP server mode: `maina --mcp` starts the MCP server instead of the CLI.
// The crash handlers below end the process, so they are for CLI commands
// only: while serving, a stray error outside any request is logged and the
// server keeps serving (FR-MCP-5; `startServer` installs that handler). A
// failure to start is still reported like a CLI crash.
if (process.argv.includes("--mcp")) {
	try {
		const [{ startServer }, { systemManagedLayer }] = await Promise.all([
			import("@mainahq/mcp"),
			import("@mainahq/runtime/src/managed-system"),
		]);
		await startServer({
			argv: process.argv,
			env: process.env,
			cwd: process.cwd(),
			home: homedir(),
			managed: systemManagedLayer(homedir()),
		});
	} catch (err) {
		printAndReport(err, "uncaughtException");
	}
} else {
	process.on("uncaughtException", (err) =>
		printAndReport(err, "uncaughtException"),
	);
	process.on("unhandledRejection", (reason) =>
		printAndReport(reason, "unhandledRejection"),
	);
	const { createProgram } = await import("./program");
	const program = createProgram();
	program.parse();
}
