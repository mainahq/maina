/**
 * The allow rules the org's managed policy outranks (#636). A class the org
 * asks about, denies or calls irreversible is settled before any allow rule
 * (`rules.ts`), so a user or repo rule for it allows nothing. The policy
 * alone does not say which rules those are; the gate does, so each rule is
 * put to it with an action the rule is written for, under the policy and
 * under the same layers without the org's.
 */

import {
	GATE_EVENT_KINDS,
	type Policy,
	type RulePolicy,
} from "../policy/schema";
import { trustPolicy, withPolicyBranches } from "./evaluate";
import type { GateContext, GateEvent, GateEventKind } from "./events";
import { evaluateRules } from "./rules";

type OutrankedRule = Readonly<{
	rule: RulePolicy;
	/** What the gate says instead of allowing, and why. */
	verdict: "ask" | "deny";
	reason: string;
}>;

/**
 * The kinds worth trying a rule as. One without a kind applies to every
 * event, but `echo *` is no host and `docs.example` no MCP tool: only what
 * its text could name is tried, so no rule is listed for an action nobody
 * wrote it for.
 */
function kindsOf(rule: RulePolicy): readonly GateEventKind[] {
	if (rule.kind !== undefined) return [rule.kind];
	const { match } = rule;
	const could: Readonly<Record<GateEventKind, RegExp>> = {
		shell: /./,
		"file.write": /^\S*[./]\S*$/,
		"file.read.outside": /^\S*[./]\S*$/,
		network: /^([a-z][a-z0-9+.-]*:\/\/\S+|[^\s/]+\.[^\s/]+)$/i,
		mcp: /^(mcp__\S+|[^\s/.]+\/[^\s/]+)$/,
	};
	return GATE_EVENT_KINDS.filter((kind) => could[kind].test(match));
}

/** An action of `kind` that `rule` covers: its text, `x` for each wildcard. */
function exampleOf(
	rule: RulePolicy,
	kind: GateEventKind,
	root: string,
): GateEvent {
	const base = {
		host: "maina",
		sessionId: "outranked",
		root,
		permissionMode: "default" as const,
		untrusted: [],
	};
	const text =
		rule.exact === true ? rule.match : rule.match.replace(/\*+/g, "x");
	switch (kind) {
		case "shell":
			return { ...base, kind, action: { command: text } };
		case "file.write":
		case "file.read.outside":
			return { ...base, kind, action: { path: text } };
		case "network": {
			// A rule may name only the host.
			const isUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
			return {
				...base,
				kind,
				action: { url: isUrl ? text : `https://${text}` },
			};
		}
		case "mcp": {
			// `mcp__server__tool`, `server/tool` or only the tool.
			const named =
				/^mcp__(.+?)__(.+)$/.exec(text) ?? /^([^/]+)\/(.+)$/.exec(text);
			return {
				...base,
				kind,
				action: { server: named?.[1] ?? "x", tool: named?.[2] ?? text },
			};
		}
		default: {
			const unreachable: never = kind;
			return unreachable;
		}
	}
}

/**
 * Every allow rule that allows an action under `unmanaged`, the user and repo
 * layers on their own, and not under `policy`, the same with the org's.
 */
export function outrankedAllowRules(
	policy: Policy,
	unmanaged: Policy,
	root: string,
	ctx: GateContext,
): readonly OutrankedRule[] {
	// As the gate reads them: no org stands behind an irreversible allow.
	const held = trustPolicy(policy, []).policy;
	const own = trustPolicy(unmanaged, []).policy;
	return own.rules.allow.flatMap((rule): OutrankedRule[] => {
		// On its own, so that another rule's allow is not put down to this one.
		const alone = { ...own, rules: { ...own.rules, allow: [rule] } };
		for (const kind of kindsOf(rule)) {
			const event = exampleOf(rule, kind, root);
			const before = evaluateRules(
				event,
				alone,
				withPolicyBranches(ctx, alone),
			);
			if (before.kind !== "allow" || before.source !== "rule") continue;
			const now = evaluateRules(event, held, withPolicyBranches(ctx, held));
			if (now.kind === "ask" || now.kind === "deny") {
				return [{ rule, verdict: now.kind, reason: now.reason }];
			}
		}
		return [];
	});
}
