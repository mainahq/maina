/**
 * Approved policy exceptions (#636, cloud Task 6.7, FR-POL-6): an admin of
 * the org let one action class through for a while. They ride in the signed
 * bundle, each with the time it ends.
 *
 * An exception lowers the org's own floor for its class, and nothing else:
 *
 * - It never tightens, and it never reaches a deny rule or a locked class.
 * - For an irreversible class it goes no further than `ask`: the org can
 *   lift its deny, but the prompt belongs to whoever sits at the machine.
 * - The user and repo layers come after the floor, so what they tightened
 *   stays.
 * - It ends at `expiresAt`, offline too. `activeExceptions` drops an ended
 *   one before the policy is merged; `endExceptions` (`load.ts`) does it for
 *   a policy already merged, such as a run's snapshot.
 */

import {
	type ActionClassPolicy,
	type AppliedException,
	isLockedClass,
	type ManagedException,
	type Policy,
	VERDICTS,
	type Verdict,
} from "./schema";

const strictness = (verdict: Verdict): number => VERDICTS.indexOf(verdict);

const looser = (a: Verdict, b: Verdict): Verdict =>
	strictness(a) <= strictness(b) ? a : b;

const stricter = (a: Verdict, b: Verdict): Verdict =>
	strictness(a) >= strictness(b) ? a : b;

/** Those still running at `now`; a time that cannot be read has passed. */
export function activeExceptions<T extends ManagedException>(
	exceptions: readonly T[],
	now: Date,
): readonly T[] {
	return exceptions.filter((e) => Date.parse(e.expiresAt) > now.getTime());
}

/** `spec` under `exceptions`, all of them for its class. */
function lift(
	spec: ActionClassPolicy,
	exceptions: readonly ManagedException[],
): ActionClassPolicy {
	const limit: Verdict = spec.irreversible ? "ask" : "allow";
	return {
		...spec,
		verdict: exceptions.reduce<Verdict>(
			(verdict, e) => looser(verdict, stricter(e.verdict, limit)),
			spec.verdict,
		),
	};
}

/** The org's action classes with `exceptions` applied, and which ones were. */
export function applyExceptions(
	classes: Policy["action_classes"],
	exceptions: readonly ManagedException[],
): Readonly<{
	classes: Policy["action_classes"];
	applied: readonly AppliedException[];
}> {
	const applied = exceptions.flatMap((e): AppliedException[] => {
		const before = classes[e.actionClass]?.verdict;
		return before === undefined || isLockedClass(e.actionClass)
			? []
			: [{ ...e, before }];
	});
	const lifted = Object.entries(classes).map(([id, spec]) => [
		id,
		lift(
			spec,
			applied.filter((e) => e.actionClass === id),
		),
	]);
	return { classes: Object.fromEntries(lifted), applied };
}
