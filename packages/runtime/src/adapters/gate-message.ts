/**
 * The gate message a host adapter shows for a gate `ask` or `deny` (#497):
 * core's `formatGateMessage` line, with the decision id to override by
 * (`override: maina allow <id> [--always]`). Pure.
 *
 * Ids arrive over the wire, so one that is not a plain token is never
 * offered as a terminal command: the line falls back to the no-id hint,
 * banded as it would have been with the id.
 */

import { formatGateMessage } from "@mainahq/core";
import type { GateDecision } from "../gate";

/** A decision id safe to paste into a terminal. */
const PLAIN_ID = /^[A-Za-z0-9_-]+$/;

/** The id `maina allow` takes for `decision`, when it is safe to offer. */
export function overrideId(decision: GateDecision): string | undefined {
	const [id] = decision.decisionIds;
	return id !== undefined && PLAIN_ID.test(id) ? id : undefined;
}

/** The one-line gate message for `decision`. */
export function gateMessage(decision: GateDecision): string {
	if (decision.decisionIds.length === 0 || overrideId(decision) !== undefined) {
		return formatGateMessage(decision);
	}
	// Dropping the unsafe id must not lift the band: a decision with an id
	// and no confidence bands `low`, which confidence 0 keeps.
	return formatGateMessage({
		...decision,
		decisionIds: [],
		confidence: decision.confidence ?? 0,
	});
}

/**
 * How the hooks end an ask they raise without the gate (unreadable input, a
 * gate that threw): the gate never ran, so no policy rule can allow a retry.
 */
const UNCHECKED = /;\s*confirm it yourself\.?$/;

/** An `ask` a host cannot put to the user, as the parts of a block. */
export type BlockedAsk = Readonly<{
	/** The reason as a clause. */
	reason: string;
	/** What the user reads: what was blocked, and how to allow it. */
	message: string;
	/** `allowed` by a command, by the `policy`, by an `approver`, or `none`. */
	by: "command" | "policy" | "approver" | "none";
	/** The command that allows it, when there is one. */
	command?: string;
}>;

/**
 * An `ask` where `host` cannot ask before a tool runs, as a block (#469).
 * The message names the override; with no logged decision there is none, so
 * it says what is left. It names `--always` outright: the retry is a new
 * decision, which a one-time override would not reach. An ask the org's
 * approvers still hold (#593) keeps the gate message's link to it.
 */
export function blockedAsk(decision: GateDecision, host: string): BlockedAsk {
	// Without core's trailing "; asking", the hooks' "; confirm it yourself."
	// (maina blocks here) or a final full stop, which the message adds.
	const reason = decision.reason
		.replace(/; asking$/, "")
		.replace(UNCHECKED, "")
		.replace(/[.\s]+$/, "");
	if (decision.approval?.status === "waiting") {
		return {
			reason,
			by: "approver",
			message: `${gateMessage(decision)}. ${host} cannot wait for the approver before this tool runs, so maina blocked it; retry once the ask is approved.`,
		};
	}
	const blocked = `maina: ${reason}. ${host} cannot ask for confirmation before this tool runs, so maina blocked it.`;
	const id = overrideId(decision);
	if (id !== undefined) {
		const command = `maina allow ${id} --always`;
		return {
			reason,
			by: "command",
			command,
			message: `${blocked} To allow it, run \`${command}\` in a terminal, then retry.`,
		};
	}
	return UNCHECKED.test(decision.reason)
		? {
				reason,
				by: "none",
				message: `${blocked} maina could not check this action, so there is nothing to allow: make this change yourself.`,
			}
		: {
				reason,
				by: "policy",
				message: `${blocked} maina logged no decision to override: add an allow rule to your maina policy, or make this change yourself.`,
			};
}
