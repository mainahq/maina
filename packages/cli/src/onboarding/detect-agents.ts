/**
 * Detect which agent instruction targets (`agents`, `claude`, `cursor`,
 * `copilot`, `windsurf`) are relevant to the user's machine or repository.
 *
 * Keeps `maina setup` from cluttering repos with instruction/MCP files for
 * uninstalled tools while preserving any agent files already tracked in the repo.
 * Falls back to `["agents"]` (`AGENTS.md`) when no specific tool is found.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import {
	buildClientRegistry,
	envHasPrefix,
	vsCodeExtensionInstalled,
} from "../hosts/clients";
import { hostPathContext } from "../hosts/index";
import type { AgentKind } from "./setup/agent-files/index";

interface DetectAgentsOptions {
	readonly cwd: string;
	readonly home: string;
	readonly env?: Record<string, string | undefined>;
	readonly which?: (cmd: string) => string | null;
}

function safeExists(path: string): boolean {
	try {
		return existsSync(path);
	} catch {
		return false;
	}
}

function defaultWhich(cmd: string): string | null {
	try {
		return Bun.which(cmd);
	} catch {
		return null;
	}
}

/**
 * Return the installed/repo-configured `AgentKind`s in canonical order.
 * Defaults to `["agents"]` (`AGENTS.md`) if nothing specific is detected.
 */
export async function detectInstalledAgents(
	opts: DetectAgentsOptions,
): Promise<AgentKind[]> {
	const env = opts.env ?? process.env;
	const which = opts.which ?? defaultWhich;
	const hasAnyCli = (cmds: readonly string[]): boolean =>
		cmds.some((cmd) => which(cmd) !== null);
	const hasRepoPath = (segments: readonly string[][]): boolean =>
		segments.some((parts) => safeExists(join(opts.cwd, ...parts)));

	const pathContext = {
		...hostPathContext(opts.cwd, opts.home),
		...(env.CODEX_HOME ? { codexHome: env.CODEX_HOME } : {}),
		...(env.APPDATA ? { appData: env.APPDATA } : {}),
	};
	const registry = buildClientRegistry(pathContext, env);

	const [
		hasClaude,
		hasCursor,
		hasWindsurf,
		hasCodex,
		hasGemini,
		hasCline,
		hasContinue,
		hasZed,
	] = await Promise.all([
		registry.claude.detect(),
		registry.cursor.detect(),
		registry.windsurf.detect(),
		registry.codex.detect(),
		registry.gemini.detect(),
		registry.cline.detect(),
		registry.continue.detect(),
		registry.zed.detect(),
	]);

	const detected: AgentKind[] = [];

	const agentsDetected =
		hasCodex ||
		hasGemini ||
		hasCline ||
		hasContinue ||
		hasZed ||
		safeExists(join(opts.home, ".config", "opencode")) ||
		safeExists(join(opts.home, ".gemini", "antigravity")) ||
		hasAnyCli(["codex", "gemini", "opencode", "aider"]) ||
		hasRepoPath([["AGENTS.md"]]);
	if (agentsDetected) detected.push("agents");

	const claudeDetected =
		hasClaude ||
		Boolean(env.CLAUDE_CODE) ||
		Boolean(env.CLAUDE_PROJECT_DIR) ||
		vsCodeExtensionInstalled(opts.home, "anthropic.claude-code") ||
		hasAnyCli(["claude"]) ||
		hasRepoPath([["CLAUDE.md"], [".mcp.json"], [".claude"]]);
	if (claudeDetected) detected.push("claude");

	const cursorDetected =
		hasCursor ||
		envHasPrefix("CURSOR_", env) ||
		hasAnyCli(["cursor"]) ||
		hasRepoPath([[".cursor"], [".cursorrules"]]);
	if (cursorDetected) detected.push("cursor");

	const copilotDetected =
		vsCodeExtensionInstalled(opts.home, "github.copilot") ||
		envHasPrefix("GITHUB_COPILOT_", env) ||
		hasAnyCli(["copilot", "github-copilot-cli"]) ||
		hasRepoPath([[".github", "copilot-instructions.md"]]);
	if (copilotDetected) detected.push("copilot");

	const windsurfDetected =
		hasWindsurf ||
		envHasPrefix("CODEIUM_", env) ||
		hasAnyCli(["windsurf"]) ||
		hasRepoPath([[".windsurf"], [".windsurfrules"]]);
	if (windsurfDetected) detected.push("windsurf");

	return detected.length > 0 ? detected : ["agents"];
}
