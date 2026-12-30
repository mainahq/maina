import { join } from "node:path";
import { intro, log, outro } from "@clack/prompts";
import {
	type ComprehensiveReviewResult,
	checkAIAvailability,
	comprehensiveReview,
	type Finding,
	getChangedFiles,
	getDiff,
	hasMergeBase,
	recordFeedbackWithCompression,
	refExists,
	runPipeline,
	systemProcess,
} from "@mainahq/core";
import { Command } from "commander";
import { processEnv } from "../env";
import { EXIT_CONFIG_ERROR, exitCodeFromResult, outputJson } from "../json";

// ── Types ────────────────────────────────────────────────────────────────────

interface ReviewActionOptions {
	base?: string;
	planPath?: string;
	json?: boolean;
	cwd?: string;
}

interface ReviewActionResult {
	reviewed: boolean;
	error?: string;
	reason?: string;
	result?: ComprehensiveReviewResult;
}

export interface ReviewDeps {
	refExists?: (ref: string, cwd: string) => Promise<boolean>;
	hasMergeBase?: (left: string, right: string, cwd: string) => Promise<boolean>;
	getDiff: (
		ref1: string | undefined,
		ref2: string | undefined,
		cwd: string,
	) => Promise<string>;
	getChangedFiles: (
		since: string | undefined,
		cwd: string,
	) => Promise<string[]>;
	comprehensiveReview: typeof comprehensiveReview;
	runPipeline?: typeof runPipeline;
}

const defaultDeps: ReviewDeps = {
	refExists,
	hasMergeBase,
	getDiff,
	getChangedFiles,
	comprehensiveReview,
	runPipeline,
};

// ── Display ─────────────────────────────────────────────────────────────────

function displayReview(result: ComprehensiveReviewResult): void {
	// Strengths
	if (result.strengths.length > 0) {
		log.success("Strengths:");
		for (const s of result.strengths) {
			log.message(`  + ${s}`);
		}
		log.message("");
	}

	// Findings by severity
	const critical = result.findings.filter((f) => f.severity === "critical");
	const important = result.findings.filter((f) => f.severity === "important");
	const minor = result.findings.filter((f) => f.severity === "minor");

	if (critical.length > 0) {
		log.error(`Critical (${critical.length}):`);
		for (const f of critical) {
			const loc = f.file ? `${f.file}${f.line ? `:${f.line}` : ""}` : "";
			log.message(`  ${loc}`);
			log.message(`    Issue: ${f.issue}`);
			log.message(`    Why: ${f.why}`);
			if (f.fix) log.message(`    Fix: ${f.fix}`);
		}
		log.message("");
	}

	if (important.length > 0) {
		log.warning(`Important (${important.length}):`);
		for (const f of important) {
			const loc = f.file ? `${f.file}${f.line ? `:${f.line}` : ""}` : "";
			log.message(`  ${loc}`);
			log.message(`    Issue: ${f.issue}`);
			log.message(`    Why: ${f.why}`);
			if (f.fix) log.message(`    Fix: ${f.fix}`);
		}
		log.message("");
	}

	if (minor.length > 0) {
		log.info(`Minor (${minor.length}):`);
		for (const f of minor) {
			const loc = f.file ? `${f.file}${f.line ? `:${f.line}` : ""}` : "";
			log.message(`  ${loc} — ${f.issue}`);
		}
		log.message("");
	}

	// Plan alignment
	if (result.planAlignment.tasksInPlan > 0) {
		log.info(
			`Plan alignment: ${result.planAlignment.tasksWithChanges}/${result.planAlignment.tasksInPlan} tasks implemented`,
		);
		if (result.planAlignment.missingImpl.length > 0) {
			for (const m of result.planAlignment.missingImpl) {
				log.warning(`  Missing: ${m}`);
			}
		}
	}

	// Testing
	log.info(
		`Testing: ${result.testing.testFiles} test / ${result.testing.implFiles} impl (${result.testing.ratio})`,
	);
	if (result.testing.gaps.length > 0) {
		for (const g of result.testing.gaps.slice(0, 5)) {
			log.warning(`  No test: ${g}`);
		}
	}

	// Architecture
	if (result.architecture.notes.length > 0) {
		log.info("Architecture notes:");
		for (const n of result.architecture.notes) {
			log.message(`  ${n}`);
		}
	}

	// Verdict
	log.message("");
	const verdictIcon =
		result.verdict === "ready"
			? "READY"
			: result.verdict === "with-fixes"
				? "WITH FIXES"
				: result.verdict === "incomplete"
					? "INCOMPLETE"
					: "NOT READY";
	log.info(`Verdict: ${verdictIcon} — ${result.verdictReason}`);
}

function parseDiffRange(
	ref: string,
): Readonly<{ left: string; right: string; threeDot: boolean }> | null {
	const threeDot = ref.includes("...");
	const sep = threeDot ? "..." : ref.includes("..") ? ".." : null;
	if (!sep) return null;
	const idx = ref.indexOf(sep);
	const leftRaw = ref.slice(0, idx);
	const rightRaw = ref.slice(idx + sep.length);
	if (rightRaw.includes("..") || (!leftRaw && !rightRaw)) return null;
	return {
		left: leftRaw || "HEAD",
		right: rightRaw || "HEAD",
		threeDot,
	};
}

async function validateBaseRef(
	checkRef: (ref: string, cwd: string) => Promise<boolean>,
	checkMergeBase: (
		left: string,
		right: string,
		cwd: string,
	) => Promise<boolean>,
	base: string,
	cwd: string,
): Promise<string | null> {
	const range = parseDiffRange(base);
	if (!range) {
		return (await checkRef(base, cwd))
			? null
			: `Base ref "${base}" does not exist.`;
	}
	if (
		!(await checkRef(range.left, cwd)) ||
		!(await checkRef(range.right, cwd))
	) {
		return `Base ref "${base}" does not exist.`;
	}
	if (range.threeDot && !(await checkMergeBase(range.left, range.right, cwd))) {
		return `Base range "${base}" has no shared commit between "${range.left}" and "${range.right}"; a deeper git fetch (for example \`git fetch --unshallow\`) is needed.`;
	}
	return null;
}

// ── Core Action ─────────────────────────────────────────────────────────────

export async function reviewAction(
	options: ReviewActionOptions,
	deps: ReviewDeps = defaultDeps,
): Promise<ReviewActionResult> {
	const cwd = options.cwd ?? process.cwd();
	const base = options.base ?? "HEAD~1";

	// Check that the base ref exists first; otherwise git diff fails cleanly
	// to "" and an unverified/missing base would be misread as "no changes".
	const checkRefExists = deps.refExists ?? refExists;
	const checkMergeBase = deps.hasMergeBase ?? hasMergeBase;
	const baseError = await validateBaseRef(
		checkRefExists,
		checkMergeBase,
		base,
		cwd,
	);
	if (baseError) {
		return { reviewed: false, error: baseError, reason: baseError };
	}

	// ── AI availability check ────────────────────────────────────────────
	const ai = checkAIAvailability(processEnv);
	if (!ai.available && !options.json) {
		log.warning("Running without AI — deterministic checks only.");
	}

	// Get diff
	const diff = await deps.getDiff(base, undefined, cwd);
	if (!diff.trim()) {
		return { reviewed: false, reason: "No changes to review" };
	}

	// Get changed files
	const files = await deps.getChangedFiles(base, cwd);

	// Load plan if specified or auto-detect from current feature
	let planContent: string | null = null;
	if (options.planPath) {
		try {
			planContent = await Bun.file(options.planPath).text();
		} catch {
			// Plan file not found — skip plan alignment
		}
	}

	// Pass verify findings into comprehensiveReview, but only treat full security
	// checks as having run when `semgrep` or `ai-review` actually ran unskipped.
	let pipelineFindings: Finding[] | undefined;
	let securityChecked = false;
	let aiReviewed = false;
	if (deps.runPipeline && files.length > 0) {
		const pipelineResult = await deps.runPipeline({
			files,
			baseBranch: base,
			cwd,
			mainaDir: join(cwd, ".maina"),
			env: process.env,
			process: systemProcess,
		});
		const syntaxFindings: Finding[] =
			!pipelineResult.syntaxPassed && pipelineResult.syntaxErrors
				? pipelineResult.syntaxErrors.map((e) => ({
						file: e.file,
						line: e.line,
						column: e.column,
						severity: "error" as const,
						tool: "syntax-guard",
						message: e.message,
					}))
				: [];
		const combined = [...syntaxFindings, ...pipelineResult.findings];
		if (combined.length > 0) {
			pipelineFindings = combined;
		}
		aiReviewed = pipelineResult.tools.some(
			(t) => t.tool === "ai-review" && !t.skipped,
		);
		securityChecked = pipelineResult.tools.some(
			(t) => (t.tool === "semgrep" || t.tool === "ai-review") && !t.skipped,
		);
	}

	// Run comprehensive review
	const result = deps.comprehensiveReview({
		diff,
		files: files.map((f) => join(cwd, f)),
		repoRoot: cwd,
		planContent,
		...(pipelineFindings !== undefined ? { pipelineFindings } : {}),
		...(securityChecked ? { securityChecked: true } : {}),
		...(aiReviewed ? { aiReviewed: true } : {}),
	});

	return { reviewed: true, result };
}

// ── Commander Command ───────────────────────────────────────────────────────

export function reviewCommand(): Command {
	return new Command("review")
		.description("Comprehensive code review (Superpowers-style)")
		.option("--base <ref>", "Base ref to diff against", "HEAD~1")
		.option("--plan <path>", "Plan file for alignment check")
		.option("--json", "Output JSON for CI")
		.action(async (options) => {
			if (!options.json) intro("maina review");

			const result = await reviewAction({
				base: options.base,
				planPath: options.plan,
				json: options.json,
			});

			if (!result.reviewed) {
				if (result.error) {
					if (options.json) {
						outputJson(
							{
								passed: false,
								error: result.error,
								stage1: null,
								stage2: null,
								findings: [],
							},
							EXIT_CONFIG_ERROR,
						);
						return;
					}
					log.error(result.error);
					process.exitCode = EXIT_CONFIG_ERROR;
					outro("Review failed.");
					return;
				}
				if (options.json) {
					outputJson(
						{ passed: true, stage1: null, stage2: null, findings: [] },
						0,
					);
					return;
				}
				log.warning(result.reason ?? "Unknown error");
				outro("Done.");
				return;
			}

			if (result.result) {
				if (options.json) {
					const passed = result.result.verdict !== "not-ready";
					outputJson(
						{
							passed,
							stage1: {
								verdict: result.result.verdict,
								verdictReason: result.result.verdictReason,
								strengths: result.result.strengths,
							},
							stage2: {
								architecture: result.result.architecture,
								testing: result.result.testing,
								planAlignment: result.result.planAlignment,
							},
							findings: result.result.findings,
						},
						exitCodeFromResult({ passed }),
					);
					return;
				}

				displayReview(result.result);

				// Record feedback for RL loop + episodic compression
				const mainaDir = join(process.cwd(), ".maina");
				const accepted = result.result.verdict !== "not-ready";
				try {
					recordFeedbackWithCompression(
						mainaDir,
						{
							promptHash: "review",
							task: "review",
							accepted,
							timestamp: new Date().toISOString(),
							modification: `verdict: ${result.result.verdict}`,
							aiOutput: result.result.verdictReason,
						},
						{ env: processEnv },
					);
				} catch {
					// Feedback recording should never block the review
				}
			}

			if (!options.json) outro("Done.");
		});
}
