/**
 * Evidence from the decision log, shared by promotion and the drift guard:
 * reading a slice of records with their outcomes, and what those outcomes
 * say about each decision.
 */

import type { Result } from "../db/index";
import { baseQuestionId, pythonCanonicalJson } from "./encoding";
import type { DecisionLogPorts } from "./log/append";
import { type DecisionFilter, queryDecisions } from "./log/query";
import type { DecisionLogError, DecisionRecord } from "./log/schema";
import { queryOutcomes } from "./outcomes/link";
import type { Outcome, OutcomeError, OutcomeRecord } from "./outcomes/types";
import type { DecideRequest } from "./types";

/** The `finalAction` of every shadow record: nothing was done with it. */
export const SHADOW_ACTION = "shadow";

/** Appended to a primary record's id to name its shadow record. */
export const SHADOW_SUFFIX = ":shadow";

/** Decision records and the outcomes linked to them. */
export type LogSlice = Readonly<{
	decisions: readonly DecisionRecord[];
	outcomes: readonly OutcomeRecord[];
}>;

/** The decisions matching `filter` and the outcomes linked to them. */
export function readLogSlice(
	ports: Pick<DecisionLogPorts, "db">,
	filter: DecisionFilter = {},
): Result<LogSlice, DecisionLogError | OutcomeError> {
	const decisions = queryDecisions(ports, filter);
	if (!decisions.ok) return decisions;
	const outcomes = queryOutcomes(ports);
	if (!outcomes.ok) return outcomes;
	const ids = new Set(decisions.value.map((d) => d.id));
	return {
		ok: true,
		value: {
			decisions: decisions.value,
			outcomes: outcomes.value.filter((o) => ids.has(o.decisionId)),
		},
	};
}

export type ErrorKind = "false_positive" | "false_negative";

/**
 * What an outcome says about the decision it is linked to: `null` for a
 * confirmation, else the kind of error. Overridden, dismissed or rejected
 * decisions acted when they should not have; reverted, hotfixed or
 * test-failing ones let through what they should have stopped.
 *
 * Exported (and frozen) so the model catalog generator reads it instead of
 * keeping a hand mirror (#588).
 */
export const OUTCOME_ERROR: Readonly<Record<Outcome, ErrorKind | null>> =
	Object.freeze({
		accepted: null,
		override: "false_positive",
		dismissed: "false_positive",
		rejected: "false_positive",
		reverted: "false_negative",
		hotfixed: "false_negative",
		test_failed_after_allow: "false_negative",
	});

/**
 * A decision's verdict from its outcomes: unlabelled, right, or wrong with
 * the kinds of error observed. `unknown` kinds come from counterfactuals.
 */
export type Verdict =
	| Readonly<{ kind: "unlabelled" }>
	| Readonly<{ kind: "right" }>
	| Readonly<{ kind: "wrong"; errors: readonly (ErrorKind | "unknown")[] }>;

/** The outcomes of `slice`, grouped by decision id. */
export function outcomesById(
	outcomes: readonly OutcomeRecord[],
): ReadonlyMap<string, readonly Outcome[]> {
	const byId = new Map<string, Outcome[]>();
	for (const o of outcomes) {
		const list = byId.get(o.decisionId) ?? [];
		list.push(o.outcome);
		byId.set(o.decisionId, list);
	}
	return byId;
}

export function verdictOf(outcomes: readonly Outcome[] | undefined): Verdict {
	if (outcomes === undefined || outcomes.length === 0) {
		return { kind: "unlabelled" };
	}
	const errors = outcomes
		.map((o) => OUTCOME_ERROR[o])
		.filter((e): e is ErrorKind => e !== null);
	return errors.length === 0 ? { kind: "right" } : { kind: "wrong", errors };
}

/**
 * The probability of a record's answer: its calibrated probability when the
 * backend logged a calibrated distribution (#577), else the largest
 * distribution entry. A thresholded or escalated answer (an `ask` logged at
 * p = 1) is then scored at what the model believed, not at 1.
 */
export function confidenceOf(record: DecisionRecord): number {
	const calibrated = record.diagnostics?.calibrated;
	const index = record.optionOrder.indexOf(record.answer);
	const p = index < 0 ? undefined : calibrated?.[index];
	return p ?? Math.max(...record.distribution.map((e) => e.p));
}

export function mean(values: readonly number[]): number | null {
	return values.length === 0
		? null
		: values.reduce((sum, v) => sum + v, 0) / values.length;
}

/** Nearest-rank percentile (`q` in (0, 1]). */
export function percentile(
	values: readonly number[],
	q: number,
): number | null {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const rank = Math.max(1, Math.ceil(q * sorted.length));
	return sorted[rank - 1] ?? null;
}

/**
 * Length buckets for calibration and ECE per bucket (spec §9.2), the same
 * rule as maina-model `contracts/buckets.py`: tokenizer-free, so the eval
 * harness, calibration and the runtime agree whatever tokenizer a model
 * version uses.
 */
export const LENGTH_BUCKETS = ["le128", "le512", "le2048", "gt2048"] as const;

export type LengthBucket = (typeof LENGTH_BUCKETS)[number];

const BUCKET_EDGES: readonly (readonly [number, LengthBucket])[] = [
	[128, "le128"],
	[512, "le512"],
	[2048, "le2048"],
];

/**
 * Approximate tokens of `request`: `ceil(utf-8 bytes / 4)` of the Python
 * canonical input `{questions, trusted, type, untrusted}`, with every
 * question id at its base, so the gate's two calls for one action always
 * measure the same.
 */
export function approxTokens(request: DecideRequest): number {
	const text = pythonCanonicalJson({
		questions: request.questions.map((q) => ({
			...q,
			id: baseQuestionId(q.id),
		})),
		trusted: request.state.trusted ?? null,
		type: request.type,
		untrusted: request.state.untrusted ?? null,
	});
	return Math.ceil(new TextEncoder().encode(text).length / 4);
}

/** The length bucket of `request`; an edge belongs to the bucket below it. */
export function lengthBucket(request: DecideRequest): LengthBucket {
	const n = approxTokens(request);
	return BUCKET_EDGES.find(([edge]) => n <= edge)?.[1] ?? "gt2048";
}

const CALIBRATION_BINS = 10;

/** Expected calibration error over equal-width confidence bins. */
export function calibrationError(
	samples: readonly Readonly<{ confidence: number; right: boolean }>[],
): number | null {
	if (samples.length === 0) return null;
	const bins = Array.from({ length: CALIBRATION_BINS }, () => ({
		n: 0,
		confidence: 0,
		right: 0,
	}));
	for (const s of samples) {
		const index = Math.min(
			CALIBRATION_BINS - 1,
			Math.floor(s.confidence * CALIBRATION_BINS),
		);
		const bin = bins[index];
		if (bin === undefined) continue;
		bin.n += 1;
		bin.confidence += s.confidence;
		bin.right += s.right ? 1 : 0;
	}
	return bins.reduce(
		(sum, bin) =>
			bin.n === 0
				? sum
				: sum + Math.abs(bin.right - bin.confidence) / samples.length,
		0,
	);
}

/** The option that lets an action through, on types that offer one. */
export const ALLOW_ANSWER = "allow";

/** The option that defers to the user, on types that offer one. */
export const ASK_ANSWER = "ask";

/**
 * The kind of error a candidate made by disagreeing with a right primary:
 * allowing what it did not allow is a false negative, not allowing what it
 * allowed a false positive; anything else is unknown.
 */
function disagreementError(
	primary: DecisionRecord,
	shadow: DecisionRecord,
): ErrorKind | "unknown" {
	if (!primary.optionOrder.includes(ALLOW_ANSWER)) return "unknown";
	if (shadow.answer === ALLOW_ANSWER) return "false_negative";
	if (primary.answer === ALLOW_ANSWER) return "false_positive";
	return "unknown";
}

/**
 * The candidate's verdict, inferred from its primary's: the same when both
 * answered alike; wrong when it disagreed with a right primary on a
 * question with options (of the kind `disagreementError` can tell, else
 * unknown); right when it disagreed with a wrong primary on a yes/no
 * question; unlabelled otherwise (a different score is not a wrong one).
 */
export function candidateVerdict(
	primary: DecisionRecord,
	shadow: DecisionRecord,
	primaryVerdict: Verdict,
): Verdict {
	if (shadow.answer === primary.answer) return primaryVerdict;
	const options = primary.optionOrder.length;
	switch (primaryVerdict.kind) {
		case "right":
			return options === 0
				? { kind: "unlabelled" }
				: { kind: "wrong", errors: [disagreementError(primary, shadow)] };
		case "wrong":
			return options === 2 ? { kind: "right" } : { kind: "unlabelled" };
		case "unlabelled":
			return primaryVerdict;
		default: {
			const unreachable: never = primaryVerdict;
			return unreachable;
		}
	}
}
