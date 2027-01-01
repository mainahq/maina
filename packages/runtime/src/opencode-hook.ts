/**
 * One OpenCode hook run (mainahq/maina#664): raw stdin from maina's plugin →
 * `fromOpencode` → the gate for every action → `toOpencode`. The ports are
 * the Claude Code hook's (`hook-system.ts` builds the real ones), and so are
 * the guarantees: it never rejects, and a payload it cannot read or a gate
 * that fails asks, which is a deny where OpenCode cannot ask.
 */

import {
	fromOpencode,
	type OpencodeEvent,
	type OpencodeOutput,
	toOpencode,
} from "./adapters/opencode";
import { type ClaudeHookPorts, parseHookInput } from "./claude-hook";
import { evaluateAll } from "./codex-hook";
import type { GateDecision } from "./gate";

type OpencodeHookRun = Readonly<{
	event: OpencodeEvent;
	/** The gate's decision for a gated event (asks for a malformed one). */
	decision?: GateDecision;
	output: OpencodeOutput;
}>;

/** Runs the hook for OpenCode event `hookEvent` over its raw stdin. */
export async function runOpencodeHook(
	raw: string,
	ports: ClaudeHookPorts,
	hookEvent: string,
): Promise<OpencodeHookRun> {
	const event = fromOpencode(hookEvent, parseHookInput(raw));
	if (event.type === "ignored") {
		return { event, output: toOpencode(undefined, true) };
	}
	const decision: GateDecision =
		event.type === "gate"
			? await evaluateAll(ports, event.events)
			: {
					verdict: "ask",
					reason: `maina could not read this hook input (${event.reason}); confirm it yourself.`,
					decisionIds: [],
					degraded: true,
				};
	return { event, decision, output: toOpencode(decision, event.canAsk) };
}
