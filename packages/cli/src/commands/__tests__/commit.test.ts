import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	mock,
	test,
} from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { CommitDeps } from "../commit";

// ── Mock State ───────────────────────────────────────────────────────────────

let mockStagedFiles: string[] = ["src/index.ts"];
/** Staged files that still exist; `undefined` means all of them do. */
let mockCheckableFiles: string[] | undefined;
let pipelineFiles: readonly string[] | undefined;
let mockBranch = "main";
let mockStatus: "passed" | "failed" | "skipped" | undefined;
let mockPipelineResult = {
	passed: true,
	syntaxPassed: true,
	tools: [] as Array<{
		tool: string;
		findings: Array<{
			file: string;
			line: number;
			column: number;
			message: string;
			severity: string;
			rule: string;
			tool: string;
		}>;
		skipped: boolean;
		duration: number;
	}>,
	findings: [] as Array<{
		file: string;
		line: number;
		column: number;
		message: string;
		severity: string;
		rule: string;
		tool: string;
	}>,
	hiddenCount: 0,
	detectedTools: [] as Array<{ name: string; available: boolean }>,
	duration: 42,
	syntaxErrors: undefined as
		| Array<{
				file: string;
				line: number;
				column: number;
				message: string;
				severity: string;
		  }>
		| undefined,
};
let mockHookResult: { status: string; message?: string } = {
	status: "continue",
};
let mockGitCommitExitCode = 0;
let mockGitCommitStdout = "[main abc1234] feat: test commit\n 1 file changed";
let mockGitCommitStderr = "";
let trailerCalls = 0;
let recordedOutcomes: Array<{
	mainaDir: string;
	promptHash: string;
	outcome: { accepted: boolean; command: string; context?: string };
}> = [];

// ── Mocks ────────────────────────────────────────────────────────────────────

mock.module("@mainahq/core", () => ({
	systemProcess: {
		spawn: async () => ({
			ok: false as const,
			error: { kind: "spawn_failed" as const, message: "test" },
		}),
	},
	getStagedFiles: async () => mockStagedFiles,
	getCheckableStagedFiles: async () => mockCheckableFiles ?? mockStagedFiles,
	getCurrentBranch: async () => mockBranch,
	getDiff: async () => "+ some diff content",
	// Core derives `status` (#328); most fixtures here only set `passed`.
	runPipeline: async (options: { files?: readonly string[] }) => {
		pipelineFiles = options.files;
		return {
			status: mockStatus ?? (mockPipelineResult.passed ? "passed" : "failed"),
			...mockPipelineResult,
		};
	},
	runHooks: async () => mockHookResult,
	generateCommitMessage: async () => null, // no AI in tests by default
	checkAIAvailability: () => ({ available: true, method: "host-delegation" }),
	recordOutcome: (
		mainaDir: string,
		promptHash: string,
		outcome: { accepted: boolean; command: string; context?: string },
	) => {
		recordedOutcomes.push({ mainaDir, promptHash, outcome });
	},
	recordSnapshot: () => ({ ok: true, value: undefined }),
	assembleContext: async () => ({
		text: "",
		tokens: 1500,
		layers: [],
		mode: "focused",
		budget: {
			total: 200000,
			working: 30000,
			episodic: 0,
			semantic: 0,
			retrieval: 0,
			wiki: 0,
			headroom: 170000,
		},
	}),
	addEpisodicEntry: () => ({
		id: "test",
		content: "",
		summary: "",
		type: "commit",
		relevance: 1,
		accessCount: 0,
		createdAt: "",
		lastAccessedAt: "",
	}),
	setVerificationResult: async () => ({}),
	appendWorkflowStep: () => {},
	getWorkflowId: () => "abc123def456",
	recordFeedbackAsync: () => {},
	emitAcceptSignal: () => {},
	emitRejectSignal: () => {},
	trackToolUsage: () => ({ ok: true, value: undefined }),
	appendVerifiedByTrailer: (message: string, hash: string) => {
		trailerCalls++;
		return {
			ok: true,
			data: `${message}\n\nVerified-by: Maina@sha256:${hash}`,
		};
	},
	computeProofHash: () => ({ ok: true, data: "0".repeat(64) }),
}));

let loggedErrors: string[] = [];
let loggedWarnings: string[] = [];

mock.module("@clack/prompts", () => ({
	intro: () => {},
	outro: () => {},
	log: {
		info: () => {},
		error: (msg: string) => {
			loggedErrors.push(msg);
		},
		warning: (msg: string) => {
			loggedWarnings.push(msg);
		},
		success: () => {},
		message: () => {},
		step: () => {},
	},
	spinner: () => ({
		start: () => {},
		stop: () => {},
	}),
	text: async () => "test commit message",
	confirm: async () => true,
	isCancel: (value: unknown) => typeof value === "symbol",
}));

afterAll(() => {
	mock.restore();
});

// ── Import the module under test AFTER mocks ─────────────────────────────────

const { commitAction, commitCommand } = await import("../commit");
type CommitDepsType = CommitDeps;

// Mock git commit dependency
const mockGitCommitFn = async (_msg: string, _cwd: string) => ({
	exitCode: mockGitCommitExitCode,
	stdout: mockGitCommitStdout,
	stderr: mockGitCommitStderr,
});

const mockDeps: CommitDepsType = {
	gitCommit: mockGitCommitFn,
	prepareStagedWorkspace: async (cwd) => ({
		ok: true,
		cwd,
		cleanup: async () => {},
	}),
};

// ── Tests ────────────────────────────────────────────────────────────────────

let tmpDir: string;

beforeEach(() => {
	tmpDir = join(
		import.meta.dir,
		`tmp-commit-${Date.now()}-${Math.random().toString(36).slice(2)}`,
	);
	mkdirSync(tmpDir, { recursive: true });

	// Reset mock state
	mockStagedFiles = ["src/index.ts"];
	mockCheckableFiles = undefined;
	pipelineFiles = undefined;
	mockBranch = "main";
	mockStatus = undefined;
	mockPipelineResult = {
		passed: true,
		syntaxPassed: true,
		tools: [],
		findings: [],
		hiddenCount: 0,
		detectedTools: [],
		duration: 42,
		syntaxErrors: undefined,
	};
	mockHookResult = { status: "continue" };
	mockGitCommitExitCode = 0;
	mockGitCommitStdout = "[main abc1234] feat: test commit\n 1 file changed";
	mockGitCommitStderr = "";
	recordedOutcomes = [];
	trailerCalls = 0;
	loggedErrors = [];
	loggedWarnings = [];
});

afterEach(() => {
	try {
		const { rmSync } = require("node:fs");
		rmSync(tmpDir, { recursive: true, force: true });
	} catch {
		// ignore
	}
});

// ── Conventional-format warning (#394) ─────────────────────────────────────

describe("commit message format warning", () => {
	const FORMAT_WARNING =
		"Commit message does not follow conventional format: <type>(<scope>): <description>";

	test.each([
		"build: ship compiled JS and a single version source (#294)",
		"style: reformat with biome",
		"revert: undo the launcher change",
		"build(cli)!: drop the node 18 bin",
	])("does not warn on commitlint-accepted header %p", async (message) => {
		const result = await commitAction({ message, cwd: tmpDir }, mockDeps);

		expect(result.committed).toBe(true);
		expect(loggedWarnings).not.toContain(FORMAT_WARNING);
	});

	test("still warns on a non-conventional message", async () => {
		const result = await commitAction(
			{ message: "updated some stuff", cwd: tmpDir },
			mockDeps,
		);

		expect(result.committed).toBe(true);
		expect(loggedWarnings).toContain(FORMAT_WARNING);
	});
});

describe("staged deletions (#724)", () => {
	test("deleted files are not handed to the verify pipeline", async () => {
		mockStagedFiles = ["src/gone.ts", "src/index.ts"];
		mockCheckableFiles = ["src/index.ts"];

		const result = await commitAction(
			{ message: "fix(core): drop gone", cwd: tmpDir },
			mockDeps,
		);

		expect(pipelineFiles).toEqual(["src/index.ts"]);
		expect(result.committed).toBe(true);
	});

	test("a deletion-only commit still goes through, unverified", async () => {
		mockStagedFiles = ["src/gone.ts"];
		mockCheckableFiles = [];
		mockStatus = "skipped";

		const result = await commitAction(
			{ message: "fix(core): drop gone", cwd: tmpDir },
			mockDeps,
		);

		expect(pipelineFiles).toEqual([]);
		expect(result.committed).toBe(true);
		expect(trailerCalls).toBe(0);
	});
});

describe("CommitGate", () => {
	test("a skipped pipeline (nothing checkable staged) warns, never blocks (#328)", async () => {
		mockStatus = "skipped";
		mockPipelineResult = { ...mockPipelineResult, passed: false };

		const result = await commitAction(
			{ message: "test", cwd: tmpDir },
			mockDeps,
		);

		expect(result.committed).toBe(true);
		expect(loggedWarnings).toContain(
			"Verification skipped: no tool could check the staged files.",
		);
	});

	test("a skipped pipeline gets no Verified-by trailer: nothing was verified (#328)", async () => {
		mockStatus = "skipped";
		mockPipelineResult = { ...mockPipelineResult, passed: false };
		let committed = "";
		const result = await commitAction(
			{ message: "feat(cli): skipped", cwd: tmpDir },
			{
				...mockDeps,
				gitCommit: async (msg, cwd) => {
					committed = msg;
					return mockGitCommitFn(msg, cwd);
				},
			},
		);

		expect(result.committed).toBe(true);
		expect(trailerCalls).toBe(0);
		expect(committed).not.toContain("Verified-by");
	});

	test("a passed pipeline still carries the Verified-by trailer", async () => {
		let committed = "";
		await commitAction(
			{ message: "feat(cli): passed", cwd: tmpDir },
			{
				...mockDeps,
				gitCommit: async (msg, cwd) => {
					committed = msg;
					return mockGitCommitFn(msg, cwd);
				},
			},
		);

		expect(trailerCalls).toBe(1);
		expect(committed).toContain("Verified-by: Maina@sha256:");
	});

	test("aborts without committing when staged workspace preparation fails", async () => {
		let commitCalled = false;
		const result = await commitAction(
			{ message: "feat(cli): staged check", cwd: tmpDir },
			{
				gitCommit: async (msg, cwd) => {
					commitCalled = true;
					return mockGitCommitFn(msg, cwd);
				},
				prepareStagedWorkspace: async () => ({
					ok: false,
					reason: "Cannot compare staged and working-tree files: git failed",
				}),
			},
		);

		expect(result.committed).toBe(false);
		expect(result.reason).toContain("Cannot compare staged");
		expect(commitCalled).toBe(false);
	});

	test("cleans up temporary staged workspace when verification fails", async () => {
		let cleaned = false;
		mockPipelineResult = {
			...mockPipelineResult,
			passed: false,
			syntaxPassed: false,
			syntaxErrors: [
				{
					file: "src/index.ts",
					line: 1,
					column: 1,
					message: "Parse error",
					severity: "error",
				},
			],
		};
		const result = await commitAction(
			{ message: "feat(cli): broken staged", cwd: tmpDir },
			{
				gitCommit: mockGitCommitFn,
				prepareStagedWorkspace: async () => ({
					ok: true,
					cwd: join(tmpDir, "staged-copy"),
					cleanup: async () => {
						cleaned = true;
					},
				}),
			},
		);

		expect(result.committed).toBe(false);
		expect(cleaned).toBe(true);
	});

	test("failure message counts only error-severity findings", async () => {
		const f = (severity: "error" | "warning" | "info") => ({
			tool: "tsc",
			file: "src/index.ts",
			line: 1,
			column: 1,
			message: severity,
			severity,
			rule: "test",
		});
		mockPipelineResult = {
			passed: false,
			syntaxPassed: true,
			tools: [],
			findings: [f("error"), f("warning"), f("warning"), f("info")],
			hiddenCount: 0,
			detectedTools: [],
			duration: 10,
			syntaxErrors: undefined,
		};

		const result = await commitAction(
			{ message: "test", cwd: tmpDir },
			mockDeps,
		);

		expect(result.committed).toBe(false);
		expect(loggedErrors).toContain(
			"Verification failed: 1 finding(s) with errors.",
		);
	});

	test("should run syntax guard FIRST, before parallel gates", async () => {
		// When syntax fails, pipeline returns syntaxPassed: false and no tool results
		mockPipelineResult = {
			passed: false,
			syntaxPassed: false,
			syntaxErrors: [
				{
					file: "src/index.ts",
					line: 1,
					column: 1,
					message: "Unexpected token",
					severity: "error",
				},
			],
			tools: [],
			findings: [],
			hiddenCount: 0,
			detectedTools: [],
			duration: 10,
		};

		const result = await commitAction(
			{
				message: "test",
				cwd: tmpDir,
			},
			mockDeps,
		);

		// Should fail due to syntax
		expect(result.committed).toBe(false);
		expect(result.reason).toContain("syntax");
		// No tool results means tools didn't run
		expect(mockPipelineResult.tools.length).toBe(0);
	});

	test("should block on syntax failure without running other gates", async () => {
		mockPipelineResult = {
			passed: false,
			syntaxPassed: false,
			syntaxErrors: [
				{
					file: "src/bad.ts",
					line: 5,
					column: 3,
					message: "Parse error",
					severity: "error",
				},
			],
			tools: [],
			findings: [],
			hiddenCount: 0,
			detectedTools: [],
			duration: 8,
		};

		const result = await commitAction(
			{
				message: "bad commit",
				cwd: tmpDir,
			},
			mockDeps,
		);

		expect(result.committed).toBe(false);
		// Pipeline returns no tool reports when syntax fails
		expect(mockPipelineResult.tools).toEqual([]);
	});

	test("should run remaining gates in parallel after syntax passes", async () => {
		mockPipelineResult = {
			passed: true,
			syntaxPassed: true,
			tools: [
				{ tool: "slop", findings: [], skipped: false, duration: 10 },
				{ tool: "semgrep", findings: [], skipped: true, duration: 5 },
			],
			findings: [],
			hiddenCount: 0,
			detectedTools: [],
			duration: 50,
			syntaxErrors: undefined,
		};

		const result = await commitAction(
			{
				message: "good commit",
				cwd: tmpDir,
			},
			mockDeps,
		);

		expect(result.committed).toBe(true);
	});

	test("should support --skip flag", async () => {
		// Pipeline fails but --skip is set
		mockPipelineResult = {
			passed: false,
			syntaxPassed: true,
			tools: [
				{
					tool: "slop",
					findings: [
						{
							file: "src/index.ts",
							line: 1,
							column: 1,
							message: "slop found",
							severity: "error",
							rule: "slop",
							tool: "slop",
						},
					],
					skipped: false,
					duration: 10,
				},
			],
			findings: [
				{
					file: "src/index.ts",
					line: 1,
					column: 1,
					message: "slop found",
					severity: "error",
					rule: "slop",
					tool: "slop",
				},
			],
			hiddenCount: 0,
			detectedTools: [],
			duration: 50,
			syntaxErrors: undefined,
		};

		const result = await commitAction(
			{
				message: "skip verify",
				skip: true,
				cwd: tmpDir,
			},
			mockDeps,
		);

		// With --skip, verification is skipped entirely, so commit should succeed
		expect(result.committed).toBe(true);
	});

	test("should record results in feedback.db", async () => {
		mockPipelineResult = {
			passed: true,
			syntaxPassed: true,
			tools: [],
			findings: [],
			hiddenCount: 0,
			detectedTools: [],
			duration: 30,
			syntaxErrors: undefined,
		};

		await commitAction(
			{
				message: "record feedback",
				cwd: tmpDir,
			},
			mockDeps,
		);

		// Should have recorded an outcome
		expect(recordedOutcomes.length).toBeGreaterThanOrEqual(1);
		expect(recordedOutcomes[0]?.outcome.command).toBe("commit");
		expect(recordedOutcomes[0]?.outcome.accepted).toBe(true);
	});

	test("should execute .maina/hooks/pre-commit.sh if present", async () => {
		// Hook blocks
		mockHookResult = {
			status: "block",
			message: "Pre-commit hook failed: linting errors",
		};

		const result = await commitAction(
			{
				message: "blocked by hook",
				cwd: tmpDir,
			},
			mockDeps,
		);

		expect(result.committed).toBe(false);
		expect(result.reason).toContain("hook");
	});

	test("should abort when no files are staged", async () => {
		mockStagedFiles = [];

		const result = await commitAction(
			{
				message: "nothing staged",
				cwd: tmpDir,
			},
			mockDeps,
		);

		expect(result.committed).toBe(false);
		expect(result.reason).toContain("staged");
	});

	test("should skip all verification with --no-verify", async () => {
		// Pipeline would fail if it ran
		mockPipelineResult = {
			passed: false,
			syntaxPassed: false,
			syntaxErrors: [
				{
					file: "src/bad.ts",
					line: 1,
					column: 1,
					message: "error",
					severity: "error",
				},
			],
			tools: [],
			findings: [],
			hiddenCount: 0,
			detectedTools: [],
			duration: 10,
		};

		const result = await commitAction(
			{
				message: "no verify",
				noVerify: true,
				cwd: tmpDir,
			},
			mockDeps,
		);

		// With --no-verify, skips hooks and verification entirely
		expect(result.committed).toBe(true);
	});

	test("should record failure in feedback when pipeline rejects", async () => {
		mockPipelineResult = {
			passed: false,
			syntaxPassed: true,
			tools: [
				{
					tool: "slop",
					findings: [
						{
							file: "src/index.ts",
							line: 1,
							column: 1,
							message: "slop found",
							severity: "error",
							rule: "slop",
							tool: "slop",
						},
					],
					skipped: false,
					duration: 10,
				},
			],
			findings: [
				{
					file: "src/index.ts",
					line: 1,
					column: 1,
					message: "slop found",
					severity: "error",
					rule: "slop",
					tool: "slop",
				},
			],
			hiddenCount: 0,
			detectedTools: [],
			duration: 50,
			syntaxErrors: undefined,
		};

		await commitAction(
			{
				message: "should fail",
				cwd: tmpDir,
			},
			mockDeps,
		);

		expect(recordedOutcomes.length).toBeGreaterThanOrEqual(1);
		const lastOutcome = recordedOutcomes.at(-1);
		expect(lastOutcome?.outcome.accepted).toBe(false);
	});

	test("should set non-zero exit code when non-JSON commit aborts (#712)", async () => {
		const prev = process.exitCode;
		try {
			mockStagedFiles = [];
			process.exitCode = 0;
			await commitCommand({ ...mockDeps }).parseAsync(["-m", "wip"], {
				from: "user",
			});
			expect(process.exitCode).toBe(1);

			mockStagedFiles = ["src/bad.ts"];
			mockPipelineResult = {
				...mockPipelineResult,
				passed: false,
				syntaxPassed: false,
			};
			process.exitCode = 0;
			await commitCommand({ ...mockDeps }).parseAsync(["-m", "wip"], {
				from: "user",
			});
			expect(process.exitCode).toBe(1);

			mockPipelineResult = {
				...mockPipelineResult,
				passed: true,
				syntaxPassed: true,
			};
			process.exitCode = 0;
			await commitCommand({ ...mockDeps }).parseAsync(["-m", "feat: ok"], {
				from: "user",
			});
			expect(process.exitCode).toBe(0);
		} finally {
			process.exitCode = prev;
		}
	});
});
