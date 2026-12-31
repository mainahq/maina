import { defineConfig } from "bunup";

// Compiled CLI and its bin (#294). `target: "node"` so `maina --version` /
// `--help` run under Node; the bin (src/maina.ts) prefers Bun, which most
// commands still need, and falls back to Node.
export default defineConfig({
	entry: ["src/index.ts", "src/maina.ts"],
	format: "esm",
	target: "node",
	dts: false,
	clean: true,
	splitting: false,
	sourcemap: "external",
	external: ["@mainahq/core", "@mainahq/mcp"],
});
