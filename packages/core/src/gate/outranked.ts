/**
 * The allow rules the org's managed policy outranks (#636). A class the
 * managed layer holds at `ask` asks before any allow rule (`rules.ts`, 3b),
 * so a user or repo rule for it allows nothing. The policy alone does not
 * say which rules those are; the gate does, so each rule is put to it with
 * an action the rule is written for.
 */

import type { Policy, RulePolicy } from "../policy/schema";
import type { GateContext, GateEvent } from "./events";
import { evaluateRules } from "./rules";

type OutrankedRule = Readonly<{
	rule: RulePolicy;
	/** What the gate says of it: the class, and that the org holds it. */
	reason: string;
}>;

/** An action `rule` is written for: its own text, `x` for each wildcard. */
function exampleOf(rule: RulePolicy, root: string): GateEvent {
	const base = {
		host: "maina",
		sessionId: "outranked",
		root,
		permissionMode: "default" as const,
		untrusted: [],
	};
	const text =
		rule.exact === true ? rule.match : rule.match.replace(/\*+/g, "x");
	switch (rule.kind) {
		case "file.write":
		case "file.read.outside":
			return { ...base, kind: rule.kind, action: { path: text } };
		case "network":
			// A rule may name only the host.
			return {
				...base,
				kind: "network",
				action: {
					url: /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`,
				},
			};
		case "mcp": {
			// `server/tool`, `mcp__server__tool` or only the tool.
			const named =
				/^mcp__(.+?)__(.+)$/.exec(text) ?? /^([^/]+)\/(.+)$/.exec(text);
			return {
				...base,
				kind: "mcp",
				action: { server: named?.[1] ?? "x", tool: named?.[2] ?? text },
			};
		}
		case "shell":
		case undefined:
			return { ...base, kind: "shell", action: { command: text } };
		default: {
			const unreachable: never = rule.kind;
			return unreachable;
		}
	}
}

/** Every allow rule of `policy` that would allow were it not for the org. */
export function outrankedAllowRules(
	policy: Policy,
	root: string,
	ctx: GateContext,
): readonly OutrankedRule[] {
	const { managed } = policy;
	if (managed === undefined || managed.askFloor.length === 0) return [];
	const unheld: Policy = { ...policy, managed: { ...managed, askFloor: [] } };
	return policy.rules.allow.flatMap((rule): OutrankedRule[] => {
		const event = exampleOf(rule, root);
		const held = evaluateRules(event, policy, ctx);
		return held.kind === "ask" &&
			evaluateRules(event, unheld, ctx).kind === "allow"
			? [{ rule, reason: held.reason }]
			: [];
	});
}
