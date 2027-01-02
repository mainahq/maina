#!/usr/bin/env node

// The `maina` bin. npm and Bun build their Windows launchers from the line
// above, so it has to name a program that Windows has: with `#!/bin/sh`
// nothing started there. It runs the CLI (index.ts, bundled beside this file)
// with Bun when that is on PATH. Without Bun, Node >= 20 still prints the
// version and help (#294); every other command stops with "Maina needs Bun". MCP host entries skip this file: they spawn the runtime by absolute
// path (hosts/launcher.ts).

import { accessSync, constants, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { findBun, handOver, NEEDS_BUN, runsWithoutBun } from "./launch";

function canRun(file: string): boolean {
	try {
		accessSync(file, constants.X_OK);
		return statSync(file).isFile();
	} catch {
		return false;
	}
}

const cli = new URL("./index.js", import.meta.url);
const entry = fileURLToPath(cli);
// `bunx --bun`, or Bun standing in for a missing Node: already the right one.
const bun =
	process.versions.bun === undefined
		? findBun({ path: process.env.PATH, platform: process.platform, canRun })
		: null;

const args = process.argv.slice(2);
const onNode = process.versions.bun === undefined;

if (bun === null || !(await handOver(bun, [entry, ...args]))) {
	if (onNode && !runsWithoutBun(args)) {
		process.stderr.write(NEEDS_BUN);
		process.exit(1);
	}
	// The CLI reads its own location from argv, as when started directly.
	process.argv[1] = entry;
	await import(cli.href);
}
