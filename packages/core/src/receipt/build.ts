/**
 * Receipt builder — turns a pipeline result into a v1 receipt object.
 *
 * Pure function. No I/O beyond agent detection + repo slug lookup.
 * Canonicalizes + hashes the resulting receipt per adr/0030.
 */

import { isAbsolute, relative, sep } from "node:path";
import { getRepoSlug } from "../git/index";
import type { EnvPort } from "../ports/env";
import type { GitPort } from "../ports/git";
import type { Finding as PipelineFinding } from "../verify/diff-filter";
import type { PipelineResult, ToolReport } from "../verify/pipeline";
import { detectAgent } from "./agent-id";
import type {
	Check,
	CheckStatus,
	CheckTool,
	Receipt,
	Finding as ReceiptFinding,
} from "./types";
import { computeHash } from "./verify";
import { baselineWalkthrough } from "./walkthrough";

/**
 * Map internal pipeline tool names to the v1 CheckTool enum.
 *
 * Tools with `null` are not part of the v1 wire format and get dropped from
 * the receipt. A future ADR will widen the enum for v2 to include typecheck,
 * consistency, and wiki-lint — for now they're internal signals only.
 */
const TOOL_MAPPING: Record<string, CheckTool | null> = {
	slop: "slop",
	"doc-claims": "doc-claims",
	semgrep: "semgrep",
	trivy: "trivy",
	secretlint: "secretlint",
	sonarqube: "sonar",
	stryker: "stryker",
	"diff-cover": "diff-cover",
	builtin: "biome",
	"ai-review": "review-quality",
	typecheck: null,
	consistency: null,
	"wiki-lint": null,
};

const CHECK_NAMES: Record<CheckTool, string> = {
	biome: "Biome lint + format",
	semgrep: "Semgrep patterns",
	sonar: "SonarQube static analysis",
	trivy: "Trivy dependency scan",
	secretlint: "Secret scan",
	"diff-cover": "Diff coverage",
	stryker: "Mutation testing",
	slop: "AI slop detector",
	"review-spec": "Spec compliance review",
	"review-quality": "Code quality review",
	tests: "Test run",
	visual: "Visual diff",
	"doc-claims": "Doc claims check",
};

export interface BuildReceiptInput {
	prTitle: string;
	pipeline: PipelineResult;
	modelVersion?: string;
	constitutionHash: string;
	promptsHash: string;
	diff?: { additions: number; deletions: number; files: number };
	retries?: number;
	walkthrough?: string;
	/** Repository root: the repo slug and HEAD agent trailer are read here. */
	cwd: string;
	/** Environment for agent detection (`MAINA_AGENT_ID`, `MAINA_AGENT_MODEL`). */
	env: EnvPort;
	/** Git port; defaults to the real git binary. */
	git?: GitPort;
	/** Checks produced outside the pipeline, e.g. `convergeCheck`. */
	extraChecks?: readonly Check[];
}

export type BuildReceiptResult =
	| { ok: true; data: Receipt }
	| { ok: false; code: "canonicalize-failed"; message: string };

const REPO_SLUG_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * Pure helper: turn a pipeline result + retry count into the v1 `checks` array
 * + final `status` that the receipt will carry. Exported so callers (e.g.
 * walkthrough generation in the CLI) can use the same derivation that ends up
 * in the signed receipt — keeps the walkthrough's check counts consistent with
 * the receipt body.
 */
export function deriveChecksAndStatus(
	pipeline: PipelineResult,
	retries = 0,
	extraChecks: readonly Check[] = [],
): { checks: Check[]; status: "passed" | "failed" | "partial" } {
	const shown = shownReports(pipeline);
	const mappedChecks = shown
		.map((report): Check | null => {
			const tool = TOOL_MAPPING[report.tool];
			if (!tool) return null;
			const findings = report.findings.map(mapFinding);
			const status: CheckStatus = report.skipped
				? "skipped"
				: findings.some((f) => f.severity === "error")
					? "failed"
					: "passed";
			return {
				id: `${tool}-check`,
				name: CHECK_NAMES[tool],
				status,
				tool,
				findings,
			};
		})
		.filter((c): c is Check => c !== null);

	const checks = [
		...surfaceHiddenFailures(pipeline, shown, mappedChecks),
		...extraChecks,
	];
	// A failed extra check (e.g. spec convergence) fails a passing run.
	const baseStatus = extraChecks.some((c) => c.status === "failed")
		? "failed"
		: derivePipelineStatus(pipeline, checks);
	const status = retries >= 3 ? "partial" : baseStatus;
	return { checks, status };
}

export async function buildReceipt(
	input: BuildReceiptInput,
): Promise<BuildReceiptResult> {
	const { cwd, env, git } = input;
	const rawSlug = (await getRepoSlug(cwd, git)) || "";
	const repo = REPO_SLUG_PATTERN.test(rawSlug) ? rawSlug : "unknown/unknown";
	const agent = await detectAgent({
		modelVersion: input.modelVersion,
		cwd,
		env,
		git,
	});

	const retries = input.retries ?? 0;
	const { checks: derived, status } = deriveChecksAndStatus(
		input.pipeline,
		retries,
		input.extraChecks,
	);
	const checks = derived.map((check) => ({
		...check,
		findings: check.findings.map((f) => withRepoPaths(f, cwd)),
	}));

	const receiptWithoutHash: Omit<Receipt, "hash"> = {
		prTitle: input.prTitle,
		repo,
		timestamp: new Date().toISOString(),
		status,
		diff: input.diff ?? { additions: 0, deletions: 0, files: 0 },
		agent,
		promptVersion: {
			constitutionHash: input.constitutionHash,
			promptsHash: input.promptsHash,
		},
		checks,
		walkthrough:
			input.walkthrough ??
			baselineWalkthrough({
				prTitle: input.prTitle,
				diff: input.diff ?? { additions: 0, deletions: 0, files: 0 },
				status,
				retries,
				checks: checks.map((c) => ({
					name: c.name,
					tool: c.tool,
					status: c.status,
					findingsCount: c.findings.length,
				})),
			}),
		feedback: [],
		retries,
		...(input.pipeline.triage
			? {
					triage: {
						decisionId: input.pipeline.triage.decisionId,
						needsReview: input.pipeline.triage.needsReview,
						confidence: roundProbability(input.pipeline.triage.confidence),
					},
				}
			: {}),
	};

	const hashResult = computeHash(receiptWithoutHash);
	if (!hashResult.ok) {
		return {
			ok: false,
			code: "canonicalize-failed",
			message: hashResult.message,
		};
	}

	return {
		ok: true,
		data: { ...receiptWithoutHash, hash: hashResult.data },
	};
}

/**
 * A receipt as the Link `receipt` event carries it (#591): its hash, in the
 * `sha256:` form, and whether it passed. The title, findings, file names
 * and walkthrough stay on the machine.
 */
export type ReceiptSummary = Readonly<{ receiptHash: string; passed: boolean }>;

export function receiptSummary(receipt: Receipt): ReceiptSummary {
	return {
		receiptHash: `sha256:${receipt.hash}`,
		passed: receipt.status === "passed",
	};
}

/**
 * A probability rounded to 4 decimal places: short, and never serialised
 * with an exponent (`1e-7`), which the canonical form does not cover.
 */
function roundProbability(p: number): number {
	return Math.round(p * 10_000) / 10_000;
}

const findingKey = (f: PipelineFinding): string =>
	JSON.stringify([f.tool, f.file, f.line, f.column, f.ruleId, f.message]);

/**
 * The tool reports with only the findings the pipeline showed. A report also
 * keeps what the diff filter hid: old problems the change did not cause,
 * which must not reach its receipt (#729).
 */
function shownReports(pipeline: PipelineResult): ToolReport[] {
	const shown = new Set(pipeline.findings.map(findingKey));
	return pipeline.tools.map((report) => ({
		...report,
		findings: report.findings.filter((f) => shown.has(findingKey(f))),
	}));
}

/**
 * `finding` with paths under `root` made relative to it, as adr/0030
 * requires: an absolute one shows the author's user name and folders (#729).
 */
function withRepoPaths(finding: ReceiptFinding, root: string): ReceiptFinding {
	const path = isAbsolute(finding.file) ? relative(root, finding.file) : "";
	const inside = path !== "" && path !== ".." && !path.startsWith(`..${sep}`);
	return {
		...finding,
		file:
			inside && !isAbsolute(path) ? path.replaceAll(sep, "/") : finding.file,
		message: finding.message.replaceAll(
			root.endsWith(sep) ? root : `${root}${sep}`,
			"",
		),
	};
}

function mapFinding(f: PipelineFinding): ReceiptFinding {
	return {
		severity: f.severity,
		file: f.file,
		...(f.line > 0 ? { line: f.line } : {}),
		message: f.message,
		...(f.ruleId ? { rule: f.ruleId } : {}),
		...(f.realProbability !== undefined && Number.isFinite(f.realProbability)
			? { realProbability: roundProbability(f.realProbability) }
			: {}),
	};
}

function derivePipelineStatus(
	pipeline: PipelineResult,
	checks: Check[],
): "passed" | "failed" | "partial" {
	if (pipeline.passed) return "passed";
	const anyFailed = checks.some((c) => c.status === "failed");
	return anyFailed ? "failed" : "partial";
}

/**
 * When pipeline.passed is false but no v1-mapped check captures the failure
 * (typecheck/consistency/wiki-lint/syntax-guard are dropped from v1), emit a
 * synthetic biome-check entry that records the hidden failure(s) so a red
 * receipt always points at *something* the reader can act on.
 */
function surfaceHiddenFailures(
	pipeline: PipelineResult,
	shown: readonly ToolReport[],
	mapped: Check[],
): Check[] {
	if (pipeline.passed) return mapped;
	if (mapped.some((c) => c.status === "failed")) return mapped;

	const hiddenFailures: ReceiptFinding[] = [];

	if (pipeline.syntaxPassed === false && pipeline.syntaxErrors) {
		for (const err of pipeline.syntaxErrors) {
			hiddenFailures.push({
				severity: "error",
				file: err.file,
				...(err.line > 0 ? { line: err.line } : {}),
				message: `Syntax guard: ${err.message}`,
			});
		}
	}

	for (const tool of shown) {
		if (TOOL_MAPPING[tool.tool] !== null) continue; // already mapped
		for (const f of tool.findings) {
			if (f.severity !== "error") continue;
			hiddenFailures.push({
				severity: "error",
				file: f.file,
				...(f.line > 0 ? { line: f.line } : {}),
				message: `${tool.tool}: ${f.message}`,
				...(f.ruleId ? { rule: f.ruleId } : {}),
			});
		}
	}

	if (hiddenFailures.length === 0) return mapped;

	// Synthesize a unique id so this synthetic entry doesn't collide with a
	// real `biome-check` mapped from `builtin`. Suffix is deterministic.
	const baseId = "biome-check";
	const usedIds = new Set(mapped.map((c) => c.id));
	let id = `${baseId}-pipeline-internal`;
	let suffix = 2;
	while (usedIds.has(id)) {
		id = `${baseId}-pipeline-internal-${suffix++}`;
	}

	return [
		...mapped,
		{
			id,
			name: "Pipeline (typecheck / consistency / syntax-guard)",
			status: "failed",
			tool: "biome",
			findings: hiddenFailures,
		},
	];
}
