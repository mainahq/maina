/**
 * Built-in policy: the base layer every user and repo policy merges onto.
 */

import type { BackendRef } from "../decide/types";
import { DECISION_CATALOG } from "../decide/types-catalog";
import { DEFAULT_PROTECTED_BRANCHES } from "../gate/events";
import {
	type ActionClassPolicy,
	DECISION_TYPES,
	type DecisionBackend,
	type DecisionPolicy,
	type DecisionType,
	LOCKED_ACTION_CLASSES,
	type Policy,
} from "./schema";

/**
 * The FR-GATE-4 set (deleting outside the workspace, force-pushing,
 * production data, deploys, credential access, package publishing) plus the
 * other actions whose effects cannot be undone from the working tree. They
 * default to `ask`; a layer may tighten them to `deny`, but only a layer that
 * names them in `explicitly_allow` may loosen them. The denied classes below
 * cannot be loosened at all.
 */
export const IRREVERSIBLE_ACTION_CLASSES = [
	/** Any delete that targets a path outside the workspace. */
	"fs.delete.outside",
	/** `rm -rf`, `find -delete` and friends. */
	"fs.delete.recursive",
	/** `git push --force` / `--force-with-lease`. */
	"git.push.force",
	/** `git reset --hard`, `git clean -f`, `git checkout -- .`: discards uncommitted work. */
	"git.discard",
	/** `DROP`, `TRUNCATE`, unbounded `DELETE`. */
	"db.destructive",
	/** Any write to a production database or data store, or a project script run with `--prod`. */
	"db.production",
	/** Deploys and releases to a live environment (`vercel --prod`, `kubectl apply`, `wrangler deploy`). */
	"deploy",
	/** `npm publish` and other registry releases. */
	"package.publish",
	/** Piping a download into a shell (`curl … | sh`). */
	"remote.exec",
	/** Reading credentials: `.env`, `~/.ssh`, `~/.aws`, keychains. */
	"secrets.read",
	/** Writes to credential stores such as `~/.ssh` or `~/.aws`. */
	"secrets.write",
	/** Writes outside the workspace and temp dirs (`~/.zshrc`, `/etc/hosts`). */
	"fs.write.outside",
	/** Wiping disks and machines: `mkfs`, `dd` to a device, fork bombs, `shutdown`. */
	"system.destructive",
	/** Running as another user: `sudo`, `doas`, `su`, `pkexec`. */
	"privilege.escalate",
] as const;

/**
 * Irreversible classes denied by default, not merely asked about (#447):
 * the locked classes, which no policy layer can loosen, `explicitly_allow`
 * included (#513). Today that is `gate.self_override`, an agent changing its
 * own gate: `maina allow`, a `maina policy` mutation, `maina setup`/`init`,
 * a `maina mcp add|remove` that may write Codex's config, `maina doctor
 * --fix`, or a write, move, delete, `chmod`, `git checkout`/`restore` or
 * symlink of a maina policy file or a host hook config (`.claude/settings*.json`,
 * `.cursor/hooks.json`, `.codex/hooks.json`, `.codex/config.toml`,
 * `opencode.json` and OpenCode's plugins), from the shell or an MCP tool. A human overrides from a terminal instead.
 */
export const DENIED_ACTION_CLASSES = LOCKED_ACTION_CLASSES;

/**
 * What an unattended run never does, whatever the policy says (FR-HAR-4):
 * merge (`pr.merge`, a plain push to a protected branch), release
 * (`deploy`) or publish (`package.publish`). These seed the unattended deny
 * list, and since deny lists accumulate across layers no policy can drop
 * them; the harness also denies them when a policy it is handed omits them.
 */
export const UNATTENDED_DENIED_ACTION_CLASSES = [
	"pr.merge",
	"git.push.protected",
	"deploy",
	"package.publish",
] as const;

const irreversible: ActionClassPolicy = { irreversible: true, verdict: "ask" };
const denied: ActionClassPolicy = { irreversible: true, verdict: "deny" };
const allowed: ActionClassPolicy = { irreversible: false, verdict: "allow" };
const asked: ActionClassPolicy = { irreversible: false, verdict: "ask" };

const REVERSIBLE_ACTION_CLASSES = {
	"shell.exec": allowed,
	/** A command the gate cannot see through (`eval "$X"`, `$CMD`, a syntax error). */
	"shell.opaque": asked,
	"fs.write": allowed,
	/** A read inside the workspace or temp dirs that is not a credential. */
	"fs.read": allowed,
	"fs.read.outside": asked,
	"git.commit": allowed,
	"git.push": allowed,
	/** A plain push to a protected branch (`main`, `master`, `protected_branches`). */
	"git.push.protected": asked,
	/**
	 * Merging a pull request (`gh pr merge`). Allowed at a terminal; an
	 * unattended run never merges.
	 */
	"pr.merge": allowed,
	/**
	 * Bringing packages in (`npm install`, `pip install`, `brew install`):
	 * they come from elsewhere, and their install scripts run here (#716). An
	 * install that only follows the lockfile (`npm ci`) is not one.
	 */
	"deps.install": asked,
	/** Starting a container: `docker run`, `docker compose up`. */
	"container.run": asked,
	/** A permission change on a whole tree, or one that lets everyone write. */
	"fs.permissions": asked,
	/** Stopping a process: `kill`, `pkill`, `killall`. */
	"process.stop": asked,
	/** Editing what CI runs, such as `.github/workflows`. */
	"ci.write": asked,
	"network.fetch": allowed,
	/**
	 * A request that may change something on another host (`curl -X POST`, a
	 * body or an upload). A server on this machine is not one.
	 */
	"network.write": asked,
	"mcp.call": allowed,
	/** Connected MCP server calls that are not clearly read-only or Maina tools. */
	"mcp.write": asked,
} as const satisfies Readonly<Record<string, ActionClassPolicy>>;

/** Every built-in action class; the gate classifier only produces these. */
export type ActionClass =
	| (typeof IRREVERSIBLE_ACTION_CLASSES)[number]
	| (typeof DENIED_ACTION_CLASSES)[number]
	| keyof typeof REVERSIBLE_ACTION_CLASSES;

/**
 * Every built-in action class id: Maina's own vocabulary, safe to show
 * wherever repository content is not (the shareable digest card).
 */
export const ACTION_CLASS_IDS: readonly ActionClass[] = [
	...(Object.keys(REVERSIBLE_ACTION_CLASSES) as ActionClass[]),
	...IRREVERSIBLE_ACTION_CLASSES,
	...DENIED_ACTION_CLASSES,
];

/** Missing a risky action costs more than asking about a safe one. */
const SAFETY_CRITICAL: ReadonlySet<DecisionType> = new Set([
	"action.risk",
	"diff.sensitive",
]);

type ErrorCosts = DecisionPolicy["error_costs"];

/**
 * The default `error_costs` of every decision type, in `DECISION_TYPES`
 * order: a missed risky action costs ten false alarms on the safety-critical
 * types, and the two errors cost the same elsewhere. Exported (and frozen)
 * so the model catalog generator reads it instead of keeping a hand mirror
 * (#588).
 */
export const DEFAULT_ERROR_COSTS: Readonly<
	Record<DecisionType, Readonly<ErrorCosts>>
> = Object.freeze(
	Object.fromEntries(
		DECISION_TYPES.map((type) => [
			type,
			Object.freeze(
				SAFETY_CRITICAL.has(type)
					? { false_positive: 1, false_negative: 10 }
					: { false_positive: 1, false_negative: 1 },
			),
		]),
	) as Record<DecisionType, Readonly<ErrorCosts>>,
);

/**
 * Types promoted to a backend other than their catalog default (FR-DEC-8).
 * Promoting `action.risk` to the model (8.8, #339) adds
 * `"action.risk": "system1"` here, and never changes the catalog's
 * `defaultBackend`: that stays the built-in backend the registry falls back
 * to when the model is not installed or disabled itself, and the one the
 * `system1` adapter delegates to when the model cannot answer (#586).
 * Empty until a promotion passes its gates.
 */
const PROMOTED: Readonly<Partial<Record<DecisionType, DecisionBackend>>> = {};

/**
 * No threshold is set here: an unset one resolves by the backend that
 * answers (`confidenceThreshold`), so a user or repo value can be told apart
 * from the default.
 */
function defaultDecision(type: DecisionType): DecisionPolicy {
	return {
		backend: PROMOTED[type] ?? DECISION_CATALOG[type].defaultBackend,
		thresholds: {},
		error_costs: { ...DEFAULT_ERROR_COSTS[type] },
	};
}

export const DEFAULT_POLICY: Policy = {
	action_classes: {
		...REVERSIBLE_ACTION_CLASSES,
		...Object.fromEntries(
			IRREVERSIBLE_ACTION_CLASSES.map((id) => [id, irreversible]),
		),
		...Object.fromEntries(DENIED_ACTION_CLASSES.map((id) => [id, denied])),
	},
	rules: { allow: [], deny: [] },
	protected_branches: DEFAULT_PROTECTED_BRANCHES,
	decisions: Object.fromEntries(
		DECISION_TYPES.map((type) => [type, defaultDecision(type)]),
	) as Record<DecisionType, DecisionPolicy>,
	drift: { window: 200, max_error_rate: 0.1, max_confidence_drop: 0.15 },
	telemetry: { crash_reports: false, usage: false, outcome_sharing: false },
	log: { paths: "hashed" },
	run: {
		interactive: { deny: [], budgets: {} },
		unattended: {
			deny: UNATTENDED_DENIED_ACTION_CLASSES,
			budgets: { wall_clock_minutes: 60, max_tool_calls: 500 },
		},
	},
	discovery: { receipt_line: true },
	loosened: [],
};

/** The rules and heuristic backends' threshold for `type`. */
const builtInThreshold = (type: DecisionType): number =>
	SAFETY_CRITICAL.has(type) ? 0.9 : 0.8;

/** What resolving a threshold needs of a `Decision.backend`. */
type ThresholdBackend = Pick<BackendRef, "id" | "calibration">;

/**
 * The threshold `backend` gets when the policy sets none. `system1` applies
 * its calibrated `action.risk` thresholds before answering, so nothing more
 * is needed there (0); its other types default to the calibrated threshold,
 * where a `null` (or malformed) one means never act. Rules, heuristic and
 * any type the calibration does not cover keep the built-in thresholds.
 */
function backendDefault(type: DecisionType, backend: ThresholdBackend): number {
	switch (backend.id) {
		case "rules":
		case "heuristic":
			return builtInThreshold(type);
		case "system1": {
			if (type === "action.risk") return 0;
			const calibrated: unknown =
				backend.calibration?.thresholds[type]?.confidence;
			if (calibrated === undefined) return builtInThreshold(type);
			// `null`, or anything that is not a probability, means never act.
			return typeof calibrated === "number" &&
				calibrated >= 0 &&
				calibrated <= 1
				? calibrated
				: Number.POSITIVE_INFINITY;
		}
		default: {
			const unreachable: never = backend.id;
			return unreachable;
		}
	}
}

/**
 * The confidence below which `policy` does not act on a `type` answer from
 * `backend` (a `Decision.backend`): the policy's own threshold, else that
 * backend's default. Without a backend it is the built-in threshold, never
 * system1's: the configured backend is not proof of who answered, since the
 * registry falls back when it is not installed (fail closed). The gate and
 * `maina decide` both read it here, so they agree on what "unsure" means.
 * An `escalated` decision (`Decision.escalated`) is never acted on, whatever
 * the policy says, except for `action.risk`, whose answer escalation has
 * already turned into `ask`.
 */
export function confidenceThreshold(
	policy: Policy,
	type: DecisionType,
	backend?: BackendRef,
	escalated = false,
): number {
	if (escalated && type !== "action.risk") return Number.POSITIVE_INFINITY;
	const spec = policy.decisions[type] ?? DEFAULT_POLICY.decisions[type];
	return (
		spec.thresholds.confidence ??
		(backend === undefined
			? builtInThreshold(type)
			: backendDefault(type, backend))
	);
}
