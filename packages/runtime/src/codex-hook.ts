/**
 * One Codex hook run (FR-GATE-7; mainahq/maina#475): raw stdin →
 * `fromCodex` → the gate for every action, or the session summary →
 * `toCodex`. The ports are the Claude Code hook's (`hook-system.ts` builds
 * the real ones), and so are the guarantees:
 *
 * Never rejects. A payload it cannot read, a gate that throws or answers
 * with the wrong shape: each asks, which `toCodex` turns into a deny on
 * PreToolUse. A summary that fails is left out.
 *
 * An `apply_patch` is one gate event per file it writes. They are checked
 * in order and the strictest verdict wins (deny, then ask, then allow), so
 * one file maina would not allow blocks the whole patch; a deny ends the
 * check early.
 */

import {
	type CodexEvent,
	type CodexOutput,
	fromCodex,
	toCodex,
} from "./adapters/codex";
import {
	type ClaudeHookPorts,
	GUARDRAILS_ACTIVE,
	parseHookInput,
	safeDecision,
	safeSummary,
	sessionStartSummary,
} from "./claude-hook";
import type { GateDecision, GateEvent } from "./gate";

type CodexHookRun = Readonly<{
	event: CodexEvent;
	/** The gate's decision for a gated event (asks for a malformed one). */
	decision?: GateDecision;
	output: CodexOutput;
}>;

const RANK: Readonly<Record<GateDecision["verdict"], number>> = {
	allow: 0,
	ask: 1,
	deny: 2,
};

/**
 * The decisions for one action's events as one: the strictest verdict, the
 * reasons behind it, the decision ids behind it (only those: the gate
 * message names the first, which must be one with a gate subject to
 * override, never a laxer file's: #497; each event was logged when it was
 * evaluated), and degraded when any part was. The confidence is the lowest
 * behind the verdict, absent when one of those has an id but reported none,
 * which the gate message bands as `low`. The first remote approval note
 * behind the verdict is kept.
 */
function strictest(decisions: readonly GateDecision[]): GateDecision {
	const top = decisions.reduce<GateDecision["verdict"]>(
		(v, d) => (RANK[d.verdict] > RANK[v] ? d.verdict : v),
		"allow",
	);
	const behind = decisions.filter((d) => d.verdict === top);
	const reasons = [...new Set(behind.map((d) => d.reason))];
	const logged = behind.filter((d) => d.decisionIds.length > 0);
	const confidences = logged.flatMap((d) =>
		d.confidence === undefined ? [] : [d.confidence],
	);
	// A remote approval's note (#593) behind the verdict: its link or approver.
	const approval = behind.find((d) => d.approval !== undefined)?.approval;
	const decision: GateDecision = {
		verdict: top,
		reason: reasons.join("; "),
		decisionIds: behind.flatMap((d) => d.decisionIds),
		degraded: decisions.some((d) => d.degraded),
		...(approval === undefined ? {} : { approval }),
	};
	return confidences.length > 0 && confidences.length === logged.length
		? { ...decision, confidence: Math.min(...confidences) }
		: decision;
}

/** Each event through the gate, in order, until one denies. */
export async function evaluateAll(
	ports: ClaudeHookPorts,
	events: readonly GateEvent[],
): Promise<GateDecision> {
	const decisions: GateDecision[] = [];
	for (const event of events) {
		const decision = await safeDecision(ports, event);
		decisions.push(decision);
		if (decision.verdict === "deny") break;
	}
	if (decisions.length === 0) {
		return {
			verdict: "ask",
			reason: "maina found no action to check; confirm it yourself.",
			decisionIds: [],
			degraded: true,
		};
	}
	return strictest(decisions);
}

/** Runs the hook registered for Codex event `hookEvent` over its raw stdin. */
export async function runCodexHook(
	raw: string,
	ports: ClaudeHookPorts,
	hookEvent: string,
): Promise<CodexHookRun> {
	const event = fromCodex(hookEvent, parseHookInput(raw));
	switch (event.type) {
		case "gate": {
			const decision = await evaluateAll(ports, event.events);
			return {
				event,
				decision,
				output: toCodex({ hookEvent: event.hookEvent, decision }),
			};
		}
		case "malformed": {
			const decision: GateDecision = {
				verdict: "ask",
				reason: `maina could not read this hook input (${event.reason}); confirm it yourself.`,
				decisionIds: [],
				degraded: true,
			};
			return {
				event,
				decision,
				output: toCodex({ hookEvent: event.hookEvent, decision }),
			};
		}
		case "session": {
			const starting = event.hookEvent === "SessionStart";
			const line = starting
				? await sessionStartSummary(ports, event.event, "codex")
				: await safeSummary(ports, event.event);
			const context = starting
				? [GUARDRAILS_ACTIVE, line].filter(Boolean).join(" ")
				: line;
			return {
				event,
				output: toCodex({ hookEvent: event.hookEvent, context }),
			};
		}
		case "ignored":
			return { event, output: toCodex({ hookEvent: event.hookEvent }) };
		default: {
			const unreachable: never = event;
			return unreachable;
		}
	}
}
