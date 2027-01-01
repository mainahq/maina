/**
 * Policy schema (FR-GATE-4, FR-GATE-9). Zod is the single source of truth:
 * `Policy` / `PolicyLayer` are inferred from it and
 * `schemas/policy.schema.json` is generated from it. See ADR 0043.
 *
 * Policy files use snake_case keys, the names the spec gives them
 * (`explicitly_allow`, `action_classes`, ...).
 */

import { z } from "zod";
import {
	type DeepReadonly,
	type SchemaIssue,
	toSchemaIssues,
} from "../config/schema";
import type { Result } from "../db/index";
import type { PolicyLayers } from "./load";

// ── Catalogs ────────────────────────────────────────────────────────────────

/** Gate outcomes, loosest first: a higher index is stricter. */
export const VERDICTS = ["allow", "ask", "deny"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** Normalised gate event kinds a rule can be scoped to (spec §6.2). */
export const GATE_EVENT_KINDS = [
	"shell",
	"file.write",
	"file.read.outside",
	"mcp",
	"network",
] as const;

/** Every decision type `decide` answers (FR-DEC-1). */
export const DECISION_TYPES = [
	"action.risk",
	"diff.sensitive",
	"diff.needs_review",
	"task.tier",
	"finding.real",
	"finding.severity",
	"spec.coverage",
	"spec.orphan",
	"spec.contradiction",
	"spec.impl_leak",
	"spec.quality",
	"review.category",
	"review.reviewer_kind",
	"slop",
	"wiki.relevance",
	"context.select",
] as const;
export type DecisionType = (typeof DECISION_TYPES)[number];

/** Backends a decision type can be served by. */
export const DECISION_BACKENDS = ["rules", "heuristic", "system1"] as const;
export type DecisionBackend = (typeof DECISION_BACKENDS)[number];

/**
 * Where a layer came from. `managed` is the org's policy bundle pulled over
 * Maina Link on an enrolled machine (#592); it sits between the defaults and
 * the user layer, and is a floor for both layers after it.
 */
export type PolicySource = "managed" | "user" | "repo";

/**
 * Action classes no policy layer can loosen, `explicitly_allow` included
 * (#513): the loader rejects a layer that names one there or loosens one, and
 * the evaluator applies the built-in spec whatever the policy says. Only the
 * user, running `maina allow` in a terminal, can pass one.
 */
export const LOCKED_ACTION_CLASSES = ["gate.self_override"] as const;

const LOCKED: ReadonlySet<string> = new Set(LOCKED_ACTION_CLASSES);

/** Whether no policy layer may loosen `id`. */
export const isLockedClass = (id: string): boolean => LOCKED.has(id);

// ── Building blocks ─────────────────────────────────────────────────────────

/** An action class id: dotted lower-case words, such as `package.publish`. */
export const ACTION_CLASS_ID_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;

const ActionClassId = z
	.string()
	.regex(
		ACTION_CLASS_ID_PATTERN,
		"Expected a dotted lower-case id such as package.publish",
	);

const ActionClassSpec = z.strictObject({
	irreversible: z
		.boolean()
		.describe(
			"Irreversible classes can be tightened by any layer but loosened only when the layer lists them in explicitly_allow.",
		),
	verdict: z
		.enum(VERDICTS)
		.describe("Gate outcome when an action falls in this class."),
});

const Rule = z.strictObject({
	match: z.string().min(1).describe("Command, path glob or tool name."),
	kind: z
		.enum(GATE_EVENT_KINDS)
		.describe("Event kind the rule applies to; every kind when omitted.")
		.optional(),
	exact: z
		.boolean()
		.describe(
			"Match the whole command, path, URL or server/tool name literally: no `*` globbing, no basename, host or bare tool name match and, for a shell rule, no extra arguments. `maina allow --always` writes exact rules.",
		)
		.optional(),
	reason: z.string().min(1).optional(),
});

/**
 * A literal short branch name, as `git push origin <name>` names it. The
 * classifier compares names exactly (after stripping `refs/heads/`), so a
 * name that could only ever fail to match is rejected here instead of
 * silently protecting nothing: a glob (`release/*`), a full ref
 * (`refs/heads/main`), refspec syntax (`+main`, `a:b`) and names git itself
 * refuses (`..`, a trailing `/`, `.` or `.lock`).
 */
const BranchName = z
	.string()
	.regex(
		/^(?![-+/]|refs\/)(?!.*(?:\.\.|\/\/|@\{|\/$|\.$|\.lock$))[^\s*?[\\~^:]+$/,
		"Expected a literal branch name such as main or release/v1 (no globs, refs/heads/ prefix or refspec syntax)",
	);

const ProtectedBranches = z
	.array(BranchName)
	.describe(
		"Branches a plain push to asks (git.push.protected) and a lease or delete push to counts as a force push (git.push.force). Lists accumulate across layers on top of main and master; none can be removed.",
	);

const probability = z.number().min(0).max(1);

const Thresholds = z.strictObject({
	confidence: probability
		.describe(
			"Minimum confidence at which the backend's answer is acted on. Unset, it depends on the backend that answers: rules and heuristic use 0.9 for action.risk and diff.sensitive and 0.8 otherwise; system1 uses 0 for action.risk (its calibrated thresholds are already applied) and its calibrated threshold for other types.",
		)
		.optional(),
});

const ErrorCosts = z.strictObject({
	false_positive: z.number().nonnegative(),
	false_negative: z.number().nonnegative(),
});

const DecisionSpec = z.strictObject({
	backend: z.enum(DECISION_BACKENDS),
	thresholds: Thresholds,
	error_costs: ErrorCosts.describe(
		"Relative cost of each error kind, used by routing and promotion.",
	),
});

const Drift = z.strictObject({
	window: z
		.number()
		.int()
		.positive()
		.describe("Number of recent decisions the drift guard looks at."),
	max_error_rate: probability.describe(
		"Error rate above which a decision type is demoted.",
	),
	max_confidence_drop: probability.describe(
		"Drop in mean confidence above which a decision type is demoted.",
	),
});

const Telemetry = z.strictObject({
	crash_reports: z.boolean(),
	usage: z.boolean(),
	outcome_sharing: z.boolean(),
});

/** How the decision log stores free-form options such as file paths. */
const LOG_PATH_MODES = ["hashed", "plain"] as const;

const Log = z.strictObject({
	paths: z
		.enum(LOG_PATH_MODES)
		.describe(
			"hashed (default): the decision log stores paths and other free-form options only as hashes keyed by a per-repo salt. plain: stores them as-is.",
		),
});

/**
 * Who is there when a harness run (`maina run`) acts (FR-HAR-4):
 * `interactive`, a person at the terminal who started it; `unattended`,
 * nobody (no terminal, CI, a background run), so every `ask` is a `deny`.
 */
export const RUN_CONTEXTS = ["interactive", "unattended"] as const;
export type RunContext = (typeof RUN_CONTEXTS)[number];

const RunBudgets = z.strictObject({
	wall_clock_minutes: z
		.number()
		.positive()
		.describe(
			"Longest a run may take, from its first agent turn to its last review. Unset means unlimited.",
		)
		.optional(),
	max_tool_calls: z
		.number()
		.int()
		.positive()
		.describe(
			"Tool calls a run may make across all its attempts; the next one stops it. Unset means unlimited.",
		)
		.optional(),
});

const RunContextSpec = z.strictObject({
	deny: z
		.array(ActionClassId)
		.describe(
			"Action classes a run in this context never performs, whatever their verdict. Lists accumulate across layers; none can be removed.",
		),
	budgets: RunBudgets.describe(
		"A run in this context stops, with a report, at the first budget it breaches. A repo policy can only lower a budget.",
	),
});

const RunContexts = z.strictObject({
	interactive: RunContextSpec,
	unattended: RunContextSpec,
});

const Discovery = z.strictObject({
	receipt_line: z
		.boolean()
		.describe(
			"Show the one-line Maina footer on PR receipt comments (default true). `maina receipt publish` reads it from the repo policy.",
		),
});

// ── Resolved policy ─────────────────────────────────────────────────────────

const PolicyBody = z.strictObject({
	action_classes: z.record(ActionClassId, ActionClassSpec),
	rules: z.strictObject({ allow: z.array(Rule), deny: z.array(Rule) }),
	protected_branches: ProtectedBranches,
	decisions: z.record(z.enum(DECISION_TYPES), DecisionSpec),
	drift: Drift,
	telemetry: Telemetry,
	log: Log,
	run: RunContexts,
	discovery: Discovery,
});

/**
 * An irreversible class a layer deliberately loosened via `explicitly_allow`.
 * `before` is the class's verdict ahead of that layer, so a consumer that
 * does not trust the layer can restore it (a user-level `deny` stays `deny`).
 */
export type Loosening = Readonly<{
	actionClass: string;
	source: PolicySource;
	before: Verdict;
}>;

/**
 * A user or repo setting that tried to loosen what the managed layer set.
 * The managed value is kept; this records the attempt for `maina doctor`.
 */
export type FloorOverride = Readonly<{
	source: PolicySource;
	file: string | undefined;
	/** Dotted path of the setting, as in a `PolicyError`. */
	path: string;
	/** The managed value that stayed in force. */
	managed: Verdict | boolean | number;
	/** What the layer asked for. */
	attempted: Verdict | boolean | number;
}>;

/** Whether the cloud signed the bundle, or marked it unsigned (signer dark). */
export type ManagedSignature = "signed" | "unsigned";

/**
 * A budget directive from the org's bundle (cloud Task 9.2): an org or team
 * budget for `period` was reached, and runs `stop` or `degrade` to a tier.
 */
export type ManagedBudgetDirective = Readonly<{
	id: string;
	scopeKind: "org" | "team" | "repo";
	scopeId: string;
	period: "day" | "week" | "month";
	limitMicroUsd: number;
	action: "degrade" | "stop";
	degradeTo?: string;
}>;

/**
 * An approved exception from the org's bundle (cloud Task 6.7): until
 * `expiresAt`, the org's floor for `actionClass` is `verdict` (`exceptions.ts`).
 */
export type ManagedException = Readonly<{
	id: string;
	actionClass: string;
	scopeKind: "org" | "team" | "repo" | "member";
	scopeId: string;
	verdict: "allow" | "ask";
	expiresAt: string;
}>;

/** An exception in force, and the org's verdict it stands in for. */
export type AppliedException = ManagedException & Readonly<{ before: Verdict }>;

/** What the effective policy took from the managed layer, when there was one. */
export type ManagedPolicyInfo = Readonly<{
	version: number;
	etag: string;
	signature: ManagedSignature;
	keyId: string;
	issuedAt: string;
	budgetDirectives: readonly ManagedBudgetDirective[];
	/** The approved exceptions in force when the policy was loaded. */
	exceptions: readonly AppliedException[];
	/**
	 * The layers the policy was merged from, kept only while an exception is
	 * in force: once it ends they are merged again without it
	 * (`endExceptions`).
	 */
	mergedFrom?: PolicyLayers;
	/**
	 * The action classes the managed layer holds at `ask`. An allow rule from
	 * any layer cannot turn them into an allow (`evaluateRules`), or a user or
	 * repo rule would loosen the floor without touching the class.
	 */
	askFloor: readonly string[];
	overridden: readonly FloorOverride[];
}>;

/**
 * The effective policy: defaults < managed < user < repo, plus an audit of
 * loosenings. `managed` is present only on an enrolled machine that holds a
 * bundle; without it the policy is exactly the v1 one.
 */
export type Policy = DeepReadonly<z.infer<typeof PolicyBody>> &
	Readonly<{ loosened: readonly Loosening[]; managed?: ManagedPolicyInfo }>;

export type ActionClassPolicy = Policy["action_classes"][string];
export type RulePolicy = Policy["rules"]["allow"][number];
export type DecisionPolicy = Policy["decisions"][DecisionType];
export type RunContextPolicy = Policy["run"][RunContext];
export type RunBudgetsPolicy = RunContextPolicy["budgets"];

/**
 * What makes two rules the same rule: kind, match and exactness. An exact
 * rule and a pattern with the same `match` cover different actions, so
 * neither may stand in for the other when rule lists are merged.
 */
export const ruleKey = (rule: RulePolicy): string =>
	`${rule.kind ?? "*"}\u0000${rule.exact === true ? "=" : "~"}\u0000${rule.match}`;

// ── One layer (a policy file) ───────────────────────────────────────────────

const PolicyLayerSchema = z
	.strictObject({
		$schema: z.string().optional(),
		version: z.literal(1).optional(),
		explicitly_allow: z
			.array(
				ActionClassId.refine((id) => !isLockedClass(id), {
					error: (issue) =>
						`${JSON.stringify(issue.input)} cannot be loosened by any policy: only the user can pass it, by running maina allow in a terminal`,
				}).meta({ not: { enum: [...LOCKED_ACTION_CLASSES] } }),
			)
			.describe(
				"Irreversible action classes this layer is allowed to loosen. Anything else it tries to loosen is an error. gate.self_override can never be listed.",
			)
			.optional(),
		action_classes: z
			.record(ActionClassId, ActionClassSpec.partial())
			.optional(),
		rules: z
			.strictObject({
				allow: z.array(Rule).optional(),
				deny: z.array(Rule).optional(),
			})
			.describe("Rule lists accumulate across layers; none can be removed.")
			.optional(),
		protected_branches: ProtectedBranches.optional(),
		decisions: z
			.partialRecord(
				z.enum(DECISION_TYPES),
				z.strictObject({
					backend: z.enum(DECISION_BACKENDS).optional(),
					thresholds: Thresholds.optional(),
					error_costs: ErrorCosts.partial().optional(),
				}),
			)
			.optional(),
		drift: Drift.partial().optional(),
		telemetry: Telemetry.partial()
			.describe("Opt-ins. Only the user policy can turn one on.")
			.optional(),
		log: Log.partial()
			.describe("What the local decision log keeps in the clear.")
			.optional(),
		run: z
			.strictObject({
				interactive: RunContextSpec.partial().optional(),
				unattended: RunContextSpec.partial().optional(),
			})
			.describe(
				"Per run context (maina run): classes it never performs and the budgets it stops at.",
			)
			.optional(),
		discovery: Discovery.partial()
			.describe("How teammates who do not use Maina find it (FR-RET-4).")
			.optional(),
	})
	.meta({
		title: "Maina policy",
		description:
			"Gate policy read from .maina/policy.json (repo) and the user default. Merge order: defaults < user < repo.",
	});

/** What one policy file may contain: every key optional. */
export type PolicyLayer = DeepReadonly<z.infer<typeof PolicyLayerSchema>>;

type PolicyErrorBase = Readonly<{
	source: PolicySource;
	/** Absolute path of the file, when the layer came from one. */
	file: string | undefined;
	/** Dotted path inside the layer; `""` for the root or a whole-file error. */
	path: string;
	message: string;
}>;

export type PolicyError = PolicyErrorBase &
	(
		| Readonly<{ kind: "invalid" | "parse" | "io" }>
		| Readonly<{ kind: "loosening"; actionClass: string }>
	);

/** Validates one policy layer and reports every violation with its path. */
export function parsePolicyLayer(
	raw: unknown,
	source: PolicySource = "repo",
	file?: string,
): Result<PolicyLayer, readonly PolicyError[]> {
	const parsed = PolicyLayerSchema.safeParse(raw);
	if (parsed.success) return { ok: true, value: parsed.data };
	return {
		ok: false,
		error: toSchemaIssues(parsed.error).map(
			(issue: SchemaIssue): PolicyError => ({
				kind: "invalid",
				source,
				file,
				...issue,
			}),
		),
	};
}

/** JSON Schema for policy files, generated from the zod schema. */
export function policyJsonSchema(): Readonly<Record<string, unknown>> {
	return z.toJSONSchema(PolicyLayerSchema, { io: "input" });
}
