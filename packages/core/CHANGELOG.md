# @mainahq/core

## 2.0.0-next.2

### Minor Changes

- fa906ed: Maina now asks first, by default, before it lets an agent install packages (`deps.install`), start a container (`container.run`), change permissions on a whole tree or for everyone (`fs.permissions`), stop a process (`process.stop`) or edit what CI runs (`ci.write`). Installs that only follow the lockfile, such as `npm ci` and `bun install --frozen-lockfile`, stay allowed. Each is its own action class, so a policy can set any of them back to `allow`. An unattended run has nobody to ask, so there they are denied unless the policy allows them.
- 74df0ff: On a machine enrolled in Maina Cloud, an exception your org approved now counts. Until it ends, its action class takes the exception's verdict instead of the org's stricter one, offline too, and in the middle of a `maina run`. It never goes past your own prompt for something that can't be undone, and it never undoes what your policy or the repository's tightened.

  - `maina doctor` lists the exceptions in force and when each ends. It also names the allow rules that no longer allow anything because the org asks about that action or denies it.
  - The machine's inventory says which version of the org's policy it applies.
  - A user or repository policy that spells out an irreversible class the org sets more strictly, such as `deploy: ask` under an org `deny`, no longer makes the whole policy invalid. The org's value wins and `maina doctor` says so, as for every other class.

- b3b71b6: maina's gate now works inside OpenCode. `maina setup` finds OpenCode 1 or 2 and adds a plugin to your OpenCode config that sends every shell command, file edit, fetch and MCP call to the gate before it runs. A deny stops the tool. An ask is a question in OpenCode 2; OpenCode 1 cannot ask, so there it blocks and names the command that allows the action. `maina doctor` reports whether the gate is in place and lists the plugins a repository ships of its own. An agent can no longer change OpenCode's config or plugins without an override, as with the other hosts' hook configs.

### Patch Changes

- 402d5eb: The weekly digest's gate-log parser reads the dogfood hook's `toolUseId` and `sessionId` fields, and skips the hook's new outcome records (`kind: "ran"`, written when a gated tool ran or ran and failed, and `kind: "denied"`, written when the auto-mode classifier denied it) instead of counting them as malformed. Verdict counts are unchanged.
- 402d5eb: Opt-in outcome sharing now splits a share into requests of at most 100 outcomes and 64 KiB, the cloud's per-request caps, so a large share is no longer refused whole. `sent` sums the outcomes each accepted request took; the first failed request stops the share, and the error says how many were already sent (`payload_too_large` for a 413, `rate_limited` for a 429).
- d7022e2: The code graph stays fast after an edit to a file that thousands of others import. Only the files that use a symbol the edit changed are resolved again; before, every importer was, which took 32 seconds on 8,000 Python files and now takes about 0.1. The first index is quicker too. An existing graph is rebuilt once, from the parses it already holds.

## 2.0.0-next.1

### Minor Changes

- 539a4a2: `maina verify` and `maina commit` warn when a changed line holds the home folder of the person running Maina, which shows their user name and breaks on other machines. The warning never blocks and doesn't repeat the folder (#730).

### Patch Changes

- 6ac1b0a: Promotion reports count an action as decided without asking only when it is allowed, or denied and the label agrees. A wrong or unlabelled deny now counts as an ask, so a candidate can't look more useful by denying what it should ask about (#580).
- 3a519d9: Record Claude Code's auto mode as `auto` in the decision log instead of `unknown` (fixes #717). No verdict changes: the rules ignore the permission mode.
- 1af0592: A lint error from Biome or Ruff on a line you didn't change no longer blocks `maina verify` or `maina commit`; it is counted as hidden, like other old problems. Code that doesn't parse still blocks wherever it is, and that now includes Python, where Ruff's syntax errors used to pass as warnings (fixes #722).
- 1af0592: verify: mypy now checks the changed Python files and reports each error at its own file and line. Before, Maina started it without any files, so in a project with no `files` setting it never ran, and its usage text blocked a commit that changed line 1 of a file. If mypy stops before checking anything, the type check is reported as skipped, with the reason.
- 1af0592: `maina commit` and `maina verify --staged` no longer hand deleted files to the checks, so a deletion is not listed as "No such file or directory" ahead of the real problem. A commit that only deletes files still goes through, reported as skipped and without a `Verified-by` trailer.
- 1af0592: A receipt lists only the problems `maina verify` shows for the change. Before, a failed receipt could also list old errors in files the change didn't touch, with the full path on the author's machine, and an old error could mark its check failed on a passing receipt. Paths inside the repo are now always relative to it (#729).
- 1af0592: `maina verify` warns when a feature doc or ADR has a `[NEEDS CLARIFICATION]` marker with no question. Markers quoted as code are skipped.
- 1af0592: The built-in secret check now skips test files in Python, Go, Rust, Java, Kotlin, C#, PHP and Ruby, as it already did for JavaScript and TypeScript, and skips values that only refer to a Home Assistant translation key (#744).

## 2.0.0-next.0

### Major Changes

- 7134216: Move onboarding and host MCP config out of `@mainahq/core` into the CLI (FR-INS-5). The `init` bootstrapper, the `setup` wizard primitives (agent-file writers, stack context, constitution tailoring, setup AI resolution, skills deploy, setup telemetry) and the MCP client registry, launcher detection and `runAdd`/`runRemove`/`runList` now live in `@mainahq/cli` under `src/onboarding` and `src/hosts`. `@mainahq/core` no longer exports `bootstrap`, `buildMainaSection`, `buildMainaEntry`, `MAINA_MCP_KEY`, `detectLauncher`, `isDirectBinary`, `resetLauncherCache`, `buildClientRegistry`, `listClientIds`, `runAdd`, `runRemove`, `runList`, any `setup` export (`resolveSetupAI`, `writeAllAgentFiles`, `writeClaudeSettings`, `writeCursorMcp`, `scanRepo`, `confirmRules`, …) or their types, and drops its `@iarna/toml` dependency; it now exports `detectFileLanguage`. The setup templates are inlined at build time so the bundled CLI no longer reads them from disk. The rule scanners (`scanRepo`, `scanLintConfig`, `scanGitLog`, `scanTreeSitter`) and `confirmRules` were never called by `maina setup` and are deleted.
- 448fa13: Verify engine takes an explicit repository root and an injected environment instead of reading `process.cwd()`/`process.env`. `runPipeline`, `gatherVerificationProof`, `detectSlop`, `syntaxGuard`, `filterIgnoredFiles`, `runSemgrep`, `runTrivy`, `runSecretlint`, `runSonar`, `runMutation`, `runCoverage` and `captureScreenshot` now require the root (`cwd`/`root`); `detectTool(name, root)`, `isToolAvailable(name, root)` and `detectTools(root, languages?)` resolve local binaries from it. `runPipeline`/`runTypecheck` accept `env` for the spawned type checker, including the per-project `tsc -p` path (the CLI and MCP pass their process environment); other runners still inherit the parent environment. `captureScreenshot` runs Playwright from the root. The pipeline's default `.maina` dir now resolves against the root.
- a8b7cc6: Context, AI, config, git, review and receipt modules take an explicit repository root and an injected `EnvPort` instead of reading `process.cwd()`/`process.env`. `getApiKey(env)`, `isHostMode(env)`, `shouldDelegateToHost(env)`, `resolveProvider(config, env)`, `checkAIAvailability(env)` and `outputDelegationRequest(req, env)` read the injected env; `findConfigFile(startDir)`/`loadConfig(startDir)` require the root. `tryAIGenerate`, `generateCommitMessage`, `generatePrSummary`, `generateSpecQuestions`, `generateDesignApproaches`, `generateHldLld`, `reviewCodeQualityWithAI` and `generateWalkthrough` take an `AIContext` (`{ root, env }`); `generate`, `runAIReview`, `generateFixes`, `resolveSetupAI` and `queryWiki` take `root`/`cwd` and `env` in their options, `runTwoStageReview` runs the AI stage only with `ai`, and wiki compile / `bootstrap` need `env` for their AI paths. `assembleContext` requires `repoRoot` and `env` (`MAINA_CLOUD_URL`), and retrieval requires `cwd`. Every git read goes through a `GitPort` (the real adapter spawns git; each function takes the root and an optional port), `getDiffStats` sums locale-independent `--numstat` output, and `buildReceipt`/`detectAgent` require `cwd` + `env` and read the HEAD `Agent:` trailer through the git port. Receipt canonicalization no longer throws internally. The CLI and MCP pass their live process environment at the edge.
- adfa7cb: Telemetry, feedback and benchmark read their environment through an injected `EnvPort` instead of `process.env`. `buildErrorEvent`/`reportError` take `{ env }` in their context (host agent detection), `isCliTelemetryOptedOut(env)` and `sendCliErrorReport`/`buildCliErrorPayload` read opt-out flags, `HOME`, `CI` and `MAINA_CLOUD_URL` from `opts.env`, `createPosthogClient` requires `env` (API key, host, device fingerprint) and `captureUsage(event, env)`/`captureError(event, env)` take it too. `recordFeedbackAsync` and `recordFeedbackWithCompression` take a `FeedbackSyncContext` (`{ env, authDir? }`) for the cloud sync, and `runBenchmark` takes the child `env` explicitly. `getFeedbackDb` and the other DB openers now return a driver-neutral `DbHandle` (`SqliteDatabase`/`SqliteStatement` structural types, Drizzle typed via `drizzle-orm/sqlite-core`), so no public core type names a `bun:*` module; `query`/`prepare` are no longer generic, so narrow rows at the call site. The CLI passes its live process environment at the edge.
- 7049a48: Ship compiled JavaScript and a single version source (FR-INS-1, FR-INS-2). `@mainahq/core` and `@mainahq/mcp` now publish `dist/` (ESM + `.d.ts`) instead of raw TypeScript `src/`, with `main`/`types`/`exports` pointing at the build; deep imports into `src/` no longer resolve (`runWikiLint` is now exported from core instead). The `maina` bin is a compiled, Node-loadable bundle whose header runs it with Bun when it is on PATH, else Node >= 20, so `maina --version` and `--help` work without Bun. `VERSION`, exported from core and generated by `scripts/version-source.ts` from the changeset version, is the only place the CLI, MCP server (`serverInfo.version` was a hardcoded `0.1.0`) and telemetry read the version; cli, core, mcp and skills are now one `fixed` changesets group, and cli/mcp pin their `@mainahq/*` dependencies exactly so an install never pairs a CLI with a newer core. MCP host entries written by a stable CLI install spawn its runtime and entry by absolute path, so GUI-launched hosts no longer need bun on PATH (P2) and unreleased builds no longer write a registry pin that cannot resolve (P3).
- 55a0ba4: Remove the Lighthouse and ZAP verify runners, which the pipeline never ran (ADR 0042). `runLighthouse`, `parseLighthouseJson`, `runZap`, `parseZapJson` and their option and result types are no longer exported from `@mainahq/core`, and `maina doctor` stops listing `lighthouse` and `zap` as optional tools. Unreachable modules were also deleted: the GitHub checks, slash-command and sticky-comment helpers, the constitution interview, pattern-sampler, config-parser and git-analyzer modules, SCIP ingest, symbol pages, wiki hooks, the cloud error reporter, and the unused agent prompt files. None of them were re-exported from the package entry point. The wiki decision extractor now skips an `adr/README.md` index.
- 0a3f241: All telemetry is opt-in, crash reports included (FR-PRIV-1), and `maina privacy` prints what may be sent (FR-PRIV-3). Core resolves one effective collection config (`loadCollectionConfig`, `isChannelEnabled`) for three channels, `crash_reports`, `usage` and `outcome_sharing`, through the injected fs and env ports: everything is off unless the user policy (`~/.maina/policy.json` `telemetry`) or a legacy `~/.maina/config.yml` flag (`errors: true`, `telemetry: true`) opts in; a repo policy can only opt out; `DO_NOT_TRACK=1`, `MAINA_TELEMETRY=0` or `~/.maina/telemetry.json` `{ "optOut": true }` switch everything off; an unreadable or invalid policy counts as off. Every outbound send goes through a new `NetworkPort`. Breaking: `isCliTelemetryOptedOut` is removed; `sendCliErrorReport` needs `{ fs, network }` and sends nothing without a `crash_reports` opt-in; `isErrorReportingEnabled(ctx)`, `isTelemetryEnabled(ctx)`, `reportError` and `trackUsageEvent(ctx, ...)` are async and read through the ports instead of `homedir()`/`node:fs`; `captureUsage`/`captureError` take a `TelemetryContext` (`{ fs, env, root? }`) and `createPosthogClient` reads consent through `fs`; setup telemetry is opted out unless the user opted in to `usage`, and `MAINA_TELEMETRY=1` or a repo `.maina/config.json` `telemetry: true` no longer opt in. New `shareOutcomes`/`buildOutcomeSharePayload` (FR-DEC-7) share a (decision, outcome) pair only with an `outcome_sharing` opt-in, as a closed payload of decision metadata (type, model hash, fixed-option answer, confidence, final action, latency, host) and the outcome label; `validateOutcomeSharePayload` rejects anything else.
- 999bd04: The published `@mainahq/core` declarations no longer reference drizzle-orm, so a Node TypeScript project with `skipLibCheck: false` can typecheck against them. Before this, `dist/index.d.ts` imported `drizzle-orm/sqlite-core` through `DbHandle`, and drizzle's own declarations failed with TS2307 because they need optional packages such as `gel` and `mysql2`. Core now hands out SQLite stores only as a `DbPort` plus `close`: `openFeedbackStore(mainaDir)` and `openDecisionStore(mainaDir)` return `Result<DbStore>`. `getFeedbackDb`, `getDecisionDb` and the `DbHandle` type are no longer exported. `maina doctor` now closes the feedback database after reading its stats. A test builds the declarations as the release does and typechecks a consumer of them with Node types only.
- 2dea779: `CorePorts` gains a required `process: ProcessPort` member (`spawn(argv, { cwd, env?, timeoutMs? })` returning `Result<{ exitCode, stdout, stderr }, ProcessError>`; non-zero exits are data, spawn failures and timeouts are typed errors). The git adapter and the built-in type checker now spawn through it (`runTypecheck` takes an optional `process` port), and the system adapter drops git's repository-local variables (`GIT_DIR`, `GIT_INDEX_FILE`, `GIT_WORK_TREE`, ...) from the inherited environment, so a leaked `GIT_DIR` from a git hook no longer redirects core git reads away from the explicit root. An inherited `GIT_INDEX_FILE` is kept only when it sits in the git directory of the child's own repository, so a `maina verify` pre-commit hook still sees the temporary index that `git commit -a` / `git commit <path>` stage into. A timeout returns as soon as it fires, even when a grandchild still holds the pipes. The purity ratchet now flags direct `Bun.spawn`/`Bun.spawnSync` in core.
- 20b3d5b: Every child process in core now goes through `ProcessPort`. The remaining direct spawns in retrieval, the benchmark runner, traceability, PR-review ingestion, lifecycle hooks, tickets, tool detection, the syntax guard, wiki lint, visual screenshots and the proof test run now each accept an optional port, which defaults to `systemProcess`. The purity allow-list is down to the adapter itself. `runPipeline` takes a `process` option and passes it to the syntax guard, tool detection, every external runner, the type checker and wiki lint. The CLI and MCP now pass `systemProcess` explicitly. `SpawnOptions` gains `stdin`. After a timeout, the system adapter sends SIGTERM and escalates to SIGKILL if the child is still alive after a grace period. Breaking changes: `runWikiLint` is now async, and `TicketOptions.cwd` is required. `systemProcess` and `stripRepoLocalGitEnv` are exported so that the runtime's root probe drops the same repo-local `GIT_*` variables as core.

### Minor Changes

- a2e5151: New `maina run <task>` runs a coding agent on a task in its own worktree, inside maina's OS sandbox. The gate checks what it does against the policy for the run's context. Each run has budgets and gets at most one revision. The policy schema gains a `run` section with `interactive` and `unattended` contexts, and each context has a `deny` list of action classes and `budgets` (`wall_clock_minutes`, `max_tool_calls`). Deny lists add up across layers, and a repo policy can only lower a budget.

  - An unattended run (no terminal, or CI) denies every `ask`. It never merges, releases or publishes: `pr.merge` (new class, for `gh pr merge`), `git.push.protected`, `deploy` and `package.publish` are always denied.
  - A run stops with a report when it goes over a budget. After a second failed review it stops with a "stopped" receipt and opens no PR. Receipts are written to `.maina/runs/<run id>.json`.
  - In a plugin-only agent session, `maina status` says the sandbox is off and prints the `maina run` command that turns it on.

- 36c17be: Core gains the building blocks for independent review, holdout scenarios, stop outcomes, a repo brain and evidence passed by reference:

  - `independentReview` runs a review on a different model vendor from the implementer. It is given only the work item, the acceptance criteria, a diff ref (it fetches the diff itself and checks the hash) and the check results. Any other field, such as implementer messages or reasoning, is rejected before the model is called.
  - `loadAcceptanceCriteria` reads a feature's criteria from its `spec.md` and gives each one a stable `AC-<n>` id. `mapEvidence` joins verdicts to criteria and refuses a criterion that has no evidence or more than one verdict.
  - `buildOutcomeReceipt` issues a hashed receipt for `completed` and for the stop outcomes `clarify`, `already_satisfied` and `unsupported`. A completed or already-satisfied receipt needs at least one criterion, and every criterion met with evidence.
  - `runHoldout(root, feature, deps)` runs the scenarios in `.maina/holdout/<feature>/` several times each and reports a satisfaction score next to pass/fail. `maina run` hides that directory from workers through `holdoutDir`.
  - `writeBrain` stores build quirks and recurring findings in `.maina/brain.json`. Unattended runs can never write to it. Attended runs need approval from a human or a yes from `decide`.
  - `putArtifact` and `getArtifact` store write-once artifacts under `.maina/artifacts/`. They are passed around as `{ id, hash }` and hash-checked whenever they are read.

- 7902363: Weekly digest: `maina digest [--week yyyy-ww] [--send] [--card-labels] [--json]`. It reports what the gate did over one ISO week, read from the decision log (`.maina/decisions.db`): blocked, asked and allowed counts, deny and ask rates, overrides, volume per gated event kind and the top blocked action classes. It also prints a short card that is safe to share, with numbers and Maina's own action class names only. Code, paths and repository names never reach the card unless `--card-labels` is given. Nothing is delivered unless you pass `--send` and the new `digest` section of `.maina/config.json` names a channel: an https `webhook.url`, which receives `{ "text": <card> }`, or `email.to` recipients, which get the card through the local `sendmail -t`. Only the card is sent. The metrics and the markdown now live in `@mainahq/core` (`buildDigest`, `renderDigest`, `renderDigestCard`, `deliverDigest`). The repo's dogfood report is a thin caller of them, and a golden test pins its output byte for byte.
- 1debf32: Local-first retention measurement: agent session starts (Claude Code, Cursor, Codex), the status line, terminal notifications and the weekly digest are noted in `~/.maina/retention.jsonl` on this machine. `maina stats --retention` shows day-7 and day-28 returns and the surface seen last before each return. Nothing leaves the machine unless you opt in to `telemetry.usage` and run `maina stats --retention --share`, which sends only window statuses and per-surface counts (no dates, hosts or paths).
- d79636f: `budget.dailyUsd` and `budget.perTaskUsd` are now enforced across calls. Every model call `generate()` makes is recorded in a spend ledger in `.maina/stats.db` (token usage × the tier's price, or the routing estimate when the provider reports no usage), and routing reads today's and the running task's spend from it. Routing decisions and their savings estimates are kept in the same store instead of being dropped. A cached answer is served before routing, so it is never blocked by the budget and never charged. The MCP server runs each tool call as its own spend task (`runAsSpendTask`), so the per-task cap counts one call, not the whole session.
- 7645f6f: Policy confidence thresholds now resolve per backend. `decisions.<type>.thresholds.confidence` is optional in the resolved policy too, and the built-in policy no longer sets it. When it is unset, `confidenceThreshold(policy, type, decision.backend)` picks the default by the backend that answered: `rules` and `heuristic` keep 0.9 for `action.risk` and `diff.sensitive` and 0.8 otherwise; `system1` gets 0 for `action.risk`, because it applies its calibrated thresholds before it answers, and the calibrated `calibration.thresholds[type].confidence` for other types, where `null` (or any value that is not a probability) means never act. Without a `decision.backend`, the default is the built-in threshold, never `system1`'s 0, because the configured backend falls back to the heuristic when no model is installed. The spec analyzer now passes the answering backend too, so its findings use the calibrated threshold. A value set in the policy still wins, so it stays a floor on top of `system1`. A backend can now carry a `calibration` (its calibration file's sha256 plus per-type thresholds), which every `Decision.backend` it answers carries too. That sha is part of the logged `policyHash` and `modelHash`. An uncalibrated backend's `modelHash` does not change. The built-in policy's `policyHash` does, because it no longer lists thresholds.
- 3e34873: Decisions can now carry diagnostics from a model backend. A `BackendAnswer` may include `diagnostics: { calibrated, escalate, truncated, windows, actionClassProbs }`, and `decide` validates it and copies it onto the `Decision`. The contract is numbers only: `calibrated` is the pre-threshold distribution with one probability per option, in option order; `escalate` is the probability that the answer is wrong; `truncated` is a boolean; `windows` is a positive integer; and `actionClassProbs` maps action class ids to probabilities. `decide` drops any other field, and a malformed one is an `invalid_answer`. The decision log stores each field in a new nullable column (`calibrated`, `escalate`, `truncated`, `windows`, `action_class_probs`). `migrateDecisionLog` adds these columns to an existing log without rewriting a row, so the log stays append-only, and rows written before the columns existed read back without diagnostics. When `escalate` reaches the type's cutoff, FP / (FP + FN) from its `error_costs`, `decide` escalates the decision: an `action.risk` answer becomes `ask` and keeps the model's distribution as `diagnostics.calibrated`, and any other type's answer stands but is marked `escalated`. `confidenceThreshold(policy, type, backend, escalated)` is then infinite, so triage, the spec analyzer, tier routing and `maina decide` do not act on it. Promotion and the drift guard now score a record at the calibrated probability of its answer when the log has one, so a thresholded `ask` logged at p = 1 no longer counts as certain. `system1Version` builds a System 1 backend version as `<manifest version>+<model sha12>+<calibration sha12>/<engine>`, which keeps model builds, calibrations and engines apart in `modelHash`.
- fcafe35: New `maina cloud` commands enrol this machine with Maina Cloud over Maina Link:

  - `maina cloud enrol` shows a code for a member of your org to approve. The device generates its Ed25519 key on the machine and keeps it owner-only in `~/.maina/link` (or `MAINA_LINK_DIR`). The key is never logged or sent. A CI runner enrols with `maina cloud enrol --ci` and a scoped API token in `MAINA_LINK_CI_TOKEN`.
  - `maina cloud status [--json] [--check]` shows the device, its org and cloud, and its pinned org keys. `--check` buys a token, so a device an admin has revoked shows as revoked straight away.
  - `maina cloud logout` (or `unenrol`) forgets the device key and enrolment on this machine.
  - `maina cloud privacy [--class metadata|names|rich] [--json]` prints every field Link sends at a data class, from the protocol's published `privacy.json`.

  Access tokens last at most 15 minutes, are bound to the device key, and are never stored. A device that is revoked stops using Link until it enrols again. The org keys are pinned at enrolment and change only through a rotation message signed by a key the device already trusts.

  Core exports `cloudBaseUrl(env)`, the `MAINA_CLOUD_URL`-or-hosted base URL that the 1.x client, `maina login` and `maina cloud` all use.

- 8f5a7b9: Maina Link event producers. On an enrolled device the resident runtime now queues these events in its Link outbox:

  - `decision`: one per gate decision in the decision log. It carries the record's hashes, the decision type, the action taken, the answer's confidence and the latency. The question, its options and the distribution stay on the machine.
  - `inventory`: sent when the runtime starts and again when something changes. There's one per agent CLI on PATH. It carries the agent's version, its MCP server count, whether Maina's hooks are installed (`hooksInstalled: false` when the agent is there but the hooks aren't), how many Maina plugins it has enabled, and the runtime version.

  Core gains observer ports, so the runtime can uplink without core making network calls: `appendDecision`'s `onAppended`, `recordOverride`'s `onOverride` (new `OverrideFact`), and `createSpendLedger`'s `onRecorded`. It also gains `receiptSummary` (a receipt's `sha256:` hash and whether it passed) and `savingsEstimateUsd`. An observer sees a write only after it succeeds, and it can't undo or fail that write. The runtime also has producers for `override`, `receipt` and `spend` events, but no CLI command calls them yet.

  Events are metadata only. Every string a producer sends is a hash, a Maina label or id, a version or a commit sha. Nothing else goes out as it is: a path, a command, a prompt or a name is left out, replaced with `unknown`/`other`, or not sent at all. A property test feeds path-like and command-like values into every field and checks that none of them reaches an event. Nothing is queued on a device that isn't enrolled.

- 35004e0: Managed policy from Maina Cloud. On an enrolled device the resident runtime now pulls the org's policy bundle every minute from `GET /link/v1/policy`. Each pull sends the ETag of the bundle the device holds in `If-None-Match`, so an unchanged bundle comes back as a 304. The runtime applies a bundle only when all of these hold:

  - it matches the published schema
  - it names the device's org
  - the org's pinned policy-bundle key signed it
  - it is valid now
  - it is not older than the bundle already held
  - its policy body validates

  Anything else is refused: a tampered or unsigned bundle, one signed by an unknown key, a downgrade, another org's bundle, or one that isn't valid yet. The last good bundle stays in force and also applies offline. It is kept owner-only in the Link directory, at `policy/bundle.json`. The gate reads it from disk only and verifies it again whenever the file changes, so a cloud outage adds no gate latency. A held bundle that has been edited on disk makes the gate ask.

  The cloud's production signer is dark for now. While it is, the cloud marks bundles unsigned (`keyId: "unsigned"`, an all-zero signature). No pinned key verifies such a bundle, so the runtime refuses it as `unsigned` and keeps its last good bundle (cloud adr/0012 §6).

  Core adds the managed layer, so policy now merges in the order defaults < managed < user < repo (`loadPolicy`'s new optional `managed` argument, `parseManagedLayer`, `activeBudgetDirectives`). On an enrolled machine the managed layer is a floor. A user or repo layer may tighten any action class or run budget the managed layer sets, but never loosen it, and no allow rule turns a class the managed layer holds at `ask` into an allow. A loosening doesn't fail the load: the managed value wins, and the attempt is recorded in `Policy.managed.overridden`. A machine that was never enrolled gets exactly the policy it got before this change.

  The bundle's run budgets bound `maina run`. A `stop` budget directive, meaning an org or team budget was reached for the current day, week or month, makes `maina run` refuse to start. `maina doctor` reports:

  - the managed policy's version and signature state
  - the last refused bundle (an unsigned one included)
  - the budget directives in force
  - every user or repo setting the managed layer overrides

  `maina cloud status` shows the managed policy line. `degrade` directives and the bundle's exceptions are not applied yet.

- af2dc86: Remote approvals in the gate. On a machine enrolled in Maina Cloud, an ask the org's managed policy routes to remote approvers is sent to the org's approvals channel as a device-signed ask. The runtime waits for the answer inside the hook, at most 1.2 s, well below every host's hook timeout. An approval signed by the org's pinned approval-resolution key allows the action and names the approver. A denial denies it and offers no local override. A bad signature, an unreachable cloud or a timeout never allows: the ask resolves to the route's deny or local prompt. While the cloud's signer is not yet live, an unsigned approval never allows: the local prompt stands in. An ask that outlasts the hook stays open and the host shows a line linking to it. A retry of the same action picks up the approver's answer. `approval.requested` and `approval.resolved` events go to the Link uplink. Until the managed policy carries approval routes, every ask stays at the local prompt.
- 3501089: Add the functional-core ports boundary: `CorePorts` (`fs`, `git`, `db`, `clock`, `logger`, `model`, `env`) and their typed errors are exported from `@mainahq/core`, with in-memory fakes in `ports/testing.ts`. A purity ratchet test now fails CI on new `process.cwd`/`process.env`/`process.stdout`/`console.*`/`throw` usage in core; existing offenders are listed in an allow-list that may only shrink.
- a9fa1ef: Validated config and policy schema (#293). `loadConfig(ports, root)` reads `.maina/config.json` through the fs port and returns a `Result` with every validation error and its path. `loadPolicy(ports, root, userDefault)` merges defaults < user < repo: a layer can tighten an irreversible action class but can only loosen it when the class is named in `explicitly_allow`. Both schemas are defined in zod, and `schemas/*.schema.json` is generated from them. The unenforced `budget.daily/perTask/alertAt` shape is replaced by `budget.dailyUsd/perTaskUsd/onBreach`. The 1.x `maina.config.ts` loader is now `loadConfigModule`: it validates and deep-merges the module, and maps the old budget keys onto the new ones.
- 92dcd79: Typed `decide` interface with a heuristic backend (#302). `decide(ports, { type, state: { trusted, untrusted }, questions })` returns one `Decision` (`id, type, answer, distribution, confidence, backend, latencyMs`) per `choice` (2–255 options), `score` or `bool` question, or a typed `DecideError`. `DECISION_CATALOG` lists every decision type from the policy's `DECISION_TYPES` with its question kinds, fixed options and default backend; the default policy takes its per-type backend from it. The policy picks the backend per type, falling back to the catalog default when the named one is not registered. The rules backend answers `action.risk` from the policy's action classes and asks when it does not know the class. The heuristic backend wraps the 1.x heuristics. Checklist, analyzer, spec quality, both review stages, review-comment categories and reviewer kinds, noisy-rule detection, slop, AI output validation, wiki consult, context relevance and model tiers all reach their verdicts through `decide` now, and the golden outputs are byte-identical.
- 931a377: Add an append-only decision log. `buildDecisionRecord` turns a `decide` result into a record of stable sha256 hashes (input, question schema, policy, model), the option order, the distribution, the answer and the action taken; `appendDecision` validates and stores it through the `DbPort`, and `queryDecisions` reads it back by type, hash, session, host or time window. `migrateDecisionLog` creates the `decision_log` table with triggers that refuse UPDATE, DELETE and replacing inserts. Records never hold raw code, diff text or paths: free-form option strings are hashed unless `DecisionLogPrivacy.rawOptions` is set. `appendDecision` also rejects records `decide` could not have produced (a distribution that does not sum to 1 or does not follow the option order, an answer that is not a mode), and a fixed-catalog type never takes other strings, even with `rawOptions`.
- c451f12: Add outcome capture linked to logged decisions (FR-DEC-4). `linkOutcome` records what happened after a decision (`override`, `dismissed`, `accepted`, `rejected`, `reverted`, `hotfixed`, `test_failed_after_allow`) in an append-only `decision_outcome` table; linking the same decision, outcome and ref twice is a no-op. `linkDecisionCommit` ties decisions to the commit they were made for, and `mineGitOutcomes` walks the commits after a ref through the git port, linking `reverted` for `git revert` commits and `hotfixed` for a fix-marked commit that touches a hunk added by one of the previous N commits (default 5) to their `diff.*` decisions. Mining is idempotent and stores only shas, never paths or diff text. `linkTestFailure` links `test_failed_after_allow` to a commit's `allow` decisions. `migrateDecisionOutcomes` creates both tables (and the decision log).
- b1837b0: Add shadow mode, the promotion report and the drift guard for `decide` backends (FR-DEC-2, FR-DEC-8). `shadowRun` asks a candidate backend the same questions as the policy's backend, logs both (shadow records carry `finalAction: "shadow"`) and returns only the primary's decisions, so a shadow that disagrees, fails, throws or mutates its input never changes an action. `evaluatePromotion(slice, gates)` pairs shadow records with their primaries and reports every promotion metric the log can supply (samples, labelled, agreement, override rate, and for incumbent and candidate: error rate, expected cost from `error_costs`, calibration error, mean confidence, p50/p95 latency, decided-without-asking share, false-allow rate and reproducibility over repeated inputs), checks each gate (the usefulness, false-allow and reproducibility gates only when set) and promotes only when all pass; missing evidence fails its gate. The §9.2 metrics the log cannot supply (Brier/accuracy on the frozen set, ECE per length bucket, false-allow on destructive actions, order stability, injection resistance) are listed in `notFromLog`. Shadow records follow the log's privacy setting. `checkDrift(slice, thresholds)` watches a promoted backend's latest `drift.window` decisions and, when the error rate or confidence drop exceeds the policy limits, demotes the type to the backend it was promoted from (`previous`, else its catalog default) with a user notice; `applyDriftAction` applies the demotion to a policy. `readLogSlice` reads decisions and their outcomes for both.
- 6dd3249: Add the gate's normalised events, classifier and rules engine (`packages/core/src/gate`). `GateEvent` normalises shell, file-write, outside-read, MCP and network actions across hosts; `classifyAction` says which action classes an event falls in — parsing shell with tree-sitter-bash (AST, not regex) so obfuscation via variables, quoting, wrappers, nesting, substitution and brace expansion is caught, plus a SQL classifier for destructive statements; and `evaluateRules(event, policy, ctx)` turns the classes and policy into `deny (final) / allow (listed) / ask / no_rule`, where a rule deny can never be loosened and irreversible classes ask unless explicitly allowed. The tree-sitter runtime loader is now shared between the code graph and the shell parser.
- eb28ccb: Add `evaluateGate(ports, event, policy)`, the gate evaluator: the rules engine, then `decide("action.risk")`, then the policy's confidence threshold. It is monotonic (a model answer can tighten a rule result, never loosen it) and fails closed (a backend error, an answer over the time budget, low confidence or a two-order disagreement on a high-risk action asks). Only closed-catalog values reach the trusted segment of the decide request. No allow rule reaches an irreversible class, and a repo policy's `explicitly_allow` takes effect only for classes the user confirmed (`GatePorts.confirmedLoosenings`). Each `Policy.loosened` entry now records `before`, the class's verdict ahead of the loosening layer, so an unconfirmed repo loosening never softens a user-level `deny`. Also exports `withBackend`.
- 5c924da: The gate classifies a plain read inside the workspace (or a temp dir) as the new `fs.read` action class, allowed by default like `fs.write`. Host adapters report every file read (Claude Code's `Read`, `Grep` and `Glob`) as a `file.read.outside` event; a workspace read used to reach the decide stage with no class and ask. Credential reads (`secrets.read`) and reads outside the workspace (`fs.read.outside`) are unchanged.
- b28689e: Gate messages and recorded overrides (FR-GATE-8, FR-DEC-4). Core adds `formatGateMessage` and `confidenceBand`, which render one line per gate result with the reason, a `high`/`medium`/`low` confidence band and an override hint (`maina allow <decision-id> [--always]`). `evaluateGate` results now report `confidence`, the lowest confidence among the model's `action.risk` answers. Core also adds `recordOverride`, which links an `override` outcome to a logged decision, and `gateSubject`/`recordGateSubject`/`findGateSubject` with the `gate_subject` table (`migrateGateSubjects`), which keep a local record of what each decision was about. `scopedAllowRules` and `rememberOverride` turn that record into kind-scoped allow rules (exact for a path, tool or URL; a command pattern, which also covers extra arguments, for a shell command) and merge them into the user policy (`~/.maina/policy.json`, backed up before the first write). `rememberOverride` never writes a repo policy, and it refuses irreversible actions, final denies, opaque commands and wildcard targets. Also new in core: `userPolicyFile`, `readUserPolicy`, `getDecisionDb` (`.maina/decisions.db`) and `toDbPort`. The CLI adds `maina allow <decision-id> [--always]`, and the resident gate now reads the user policy, so an override remembered with `--always` applies on the next event.
- 11d12bd: Session summary of gate and routing outcomes (FR-RET-2). `summarise(slice, { routing })` counts, from a decision log slice, the gate events that were blocked, asked and allowed (the two halves of a two-order check count as one event, and shadow records are left out). It also counts the tasks routed to a model tier, estimates what routing saved against a baseline tier from caller-supplied per-task costs, and reports the p95 of the latency Maina added per event. It returns `null` when the session had no gate or routing event. `formatSessionSummary(summary, receiptUrl?)` renders the one line a host adapter shows on `session.stop`, with the receipt link, and returns `undefined` (stays silent) when nothing happened.
- 433b0b0: New parser layer for the code graph: `parseFile(path, content, lang?)` parses TypeScript, TSX, JavaScript (with JSX), Python, Go, Rust and Java in-process with tree-sitter compiled to WebAssembly (`@vscode/tree-sitter-wasm`, no native build or external runtime; see ADR 0046). It returns the file's symbols (functions, classes, methods, types, with export visibility), imports and re-exports, calls (plain, member, constructor, JSX and macro), type and inheritance references, and tests (describe/it blocks, pytest, Go `Test*`, Rust `#[test]`, JUnit). A syntax error never throws: the result still covers everything the parser recovered and lists each error with its location.
- 6b44642: New incremental code-graph store: `indexRepo(ports, root)` indexes every file a grammar reads (as git lists them, or by walking the tree outside a repository) and `updateFiles(ports, root, paths)` brings just the given paths up to date. The store lives in SQLite behind `DbPort` (tables created by a versioned migration) and keeps file, symbol and test nodes plus `imports`, `calls`, `references` and `inherits` edges resolved across files for all five languages. Files are keyed by content hash: an unchanged file is never parsed again, and a rename or revert reuses the stored parse. After a change, only the changed files and the files whose resolution looked at them are re-resolved, and the result equals a full rebuild. `readCodeGraph(db)` returns the stored graph.
- c9146c2: New code-graph queries over the incremental store. `codeGraphImpact(ports, { files, symbols, depth })` walks callers, references, inheritance and imports back from the targets for up to `depth` hops (default 3) and returns the transitive callers (nearest first), the dependent files, the tests covering the targets and every caller in range, and a `blastScore` (the share of the repo's other non-test files that depend on the change). `codeGraphMinimalContext(ports, root, { files | query, budgetTokens, depth })` returns line-exact snippets of the targets, then what they call, then what calls them, never exceeding the token budget, and reports `savedTokens` against reading every touched file in full; files edited since indexing are listed as `stale` instead of sliced at the wrong lines, and requested files the store does not know are listed as `unknown`. `searchCodeGraph(ports, query, { limit, includeTests })` ranks symbols, tests and files by name, qualified name and path.
- e66ab71: The context engine's semantic layer now reads the code graph instead of regex-parsing imports (FR-GRAPH-5). `context/treesitter.ts` is removed, and the repository is no longer walked on every call. The store under `.maina/graph/` is indexed once, when it is empty, and after that only the staged and recently changed files are synced, by content hash. PageRank runs over the graph's file edges: calls and inheritance weigh 1.0, and import-only or type-only ties weigh 0.5. Re-exports such as `export { x } from "./y"`, which the regex missed, now count as dependencies.

  `review` (and any unfiltered command, such as `context`, `explain`, `analyze` and `pr`) now gets a `## Code Graph` section. It holds line-exact snippets of the touched code with its callers and callees, the files that depend on it, the tests covering it, and a blast-radius score, all within half the semantic budget. `assembleContext` accepts optional `graph` ports. `openCodeGraph(mainaDir)` is exported for the runtime's graph hooks, and `indexRepo` records a completed full index in the store's metadata.

- 8d9e5b8: `maina verify` now checks the whole working tree by default: staged, unstaged and untracked changes against the base branch, so an unsaved-to-index edit with a finding is reported instead of passing silently. `--staged` keeps the old staged-only scope. Findings in untracked files are no longer hidden as pre-existing by the diff-only filter.

  Results are honest: `PipelineResult` gains `status: "passed" | "failed" | "skipped"` and `scope: { kind, files }`. A run is `passed` only when no error findings remain and at least one tool actually ran on a file in scope; an empty scope (or one no tool could check) is `skipped`, never `passed`, and `passed` is `false` for it. The CLI prints the scope, exits 0 on a skip without claiming a pass, and `maina commit` warns on a skip instead of blocking. The JSON output (`--json`, MCP `verify`) includes `status` and `scope`.

- e02ce4e: verify: findings and the review are now triaged through `decide` (#329).

  - Every finding gets a `realProbability` (from `finding.real`). The noise filter drops a finding only when the backend is confident it is noise at the policy's `finding.real` confidence threshold, and shows one that is more likely noise than real one severity lower (`finding.severity`). It no longer drops every rule dismissed more than half the time: with the default 0.8 threshold, a rule dismissed 60% of the time is downgraded, not hidden.
  - `diff.needs_review` decides whether the diff needs the standard-tier AI review: large (over 300 changed lines), wide (over 15 files) or security-sensitive diffs get it without `--deep`; `--deep` still forces it, and a triage that cannot decide runs it too (fails closed).
  - Receipts record the triage decision as `triage: { decisionId, needsReview, confidence }` and each finding's `realProbability`; `verifyReceipt` validates both when present.
  - The AI review now sees the bodies of the functions a diff calls, read from the code graph (`.maina/graph`). Before, it was always given none.

- f6d6870: verify: type and test checks now cover the change's blast radius, read from the code graph (#330).

  - When there is a graph store (`.maina/graph`), the pipeline asks it what the changed files can break: their callers (up to 3 hops), the files those live in, and the tests covering them. The result is on `PipelineResult.blastRadius`.
  - The type checker also runs on those dependent files, so a caller in another workspace project gets checked too. The diff-only filter keeps a type error inside a caller, or on a dependent's import of a changed file, even though that line did not change. Changing a function's signature now fails verify in its callers instead of hiding the errors as pre-existing. Other tools still report on changed lines only.
  - `maina verify --tests` (`runPipeline({ tests: true })`) runs only the affected tests: the graph's covering tests for the change and its callers, plus any changed test file. A failing test is an error finding. Only Bun's runner is supported for now; without it the `tests` report is skipped with a notice.
  - Without a graph store, verify works as it did before.

- 3a2fc26: Spec workflow upgrade. The spec, plan and tasks templates in `prompts/templates/` are now the single source for feature scaffolds: `numbering.ts` no longer carries inline template text. New: `clarify` (at most 3 markers and 5 questions, asked one at a time as multiple choice with the recommendation first, answers written back into the spec), `constitutionGate` (an unchecked MUST rule blocks unless the plan's justification table records it), `analyzeArtifacts` (the six analyzer categories with severity calibrated on `decide` confidence and blocking at the policy threshold), `converge` / `convergeCheck` (gaps typed `missing | partial | contradicts | unrequested`, recorded on the receipt through `BuildReceiptInput.extraChecks`) and `tickChecklistItem` / `unattestedTicks` (a checklist item is ticked only by a `decide` id or a human, never by the writing agent). `scoreSpec` holds template-format specs to the template's mandatory sections, traceability reads template tasks from tasks.md, and `generateSpecQuestions` puts the recommended option first.
- 133a1e1: Spec Kit interop. New `maina decide --type <t> [--json]` answers one decision with the gate's layered policy and prints a `{ data, error, meta }` envelope, so a Spec Kit workflow `shell` step can `switch` on `data.verdict` (exit 0 for every verdict; 3 for bad input or policy, 2 when the backend cannot answer). `maina analyze` reads Spec Kit features (`SPECIFY_FEATURE_DIRECTORY`, `.specify/feature.json`, then `specs/<branch>`; `--all` includes `specs/NNN-*`) through core's new `resolveSpecKitFeature` / `listSpecKitFeatures`, and the analyzer parses Spec Kit tasks (`- [ ] T001 [P] [US1] …` across `## Phase N` sections). `integrations/spec-kit/` adds a Spec Kit extension whose `pre_tool_use` event runs the Maina gate (failing closed to `ask`) and a `maina-gate` overlay for the stock `speckit` workflow.
- 94feea0: Model routing now comes from the `task.tier` decision with its confidence: an easy task keeps the cheaper tier when the decision is at or above the policy threshold, an uncertain one goes to the top tier. `budget.dailyUsd` / `budget.perTaskUsd` are enforced before every model call: `onBreach: "degrade"` drops to the most capable lower tier that fits, `"stop"` returns a message naming the cap. Each routing decision is logged with its savings estimate. The never-implemented `local` (Ollama) tier is removed; a 1.x `maina.config.ts` that still sets `models.local` keeps loading. A budget stop is reported as `budgetStop` on the results of `generate`, `tryAIGenerate` and `generateFixes`, never as model output, and is never cached.
- ed793f0: MCP server v2 tool set (FR-MCP-1, FR-MCP-2, FR-MCP-4). The server now registers at most eight tools by default: `verify`, `decide`, `impact`, `context`, `review_triage`, `spec_check`, `receipt` and `status`. Every tool takes an optional absolute `root` plus explicit `files`, `paths` or a `query` (relative paths resolve against the root, never the process working directory; paths outside the root are refused) and answers with a text summary plus structured content in a `{ data, error, meta }` envelope described by an output schema. `verify` now reports each tool's status (`passed`, `failed`, `skipped`) and why a tool was skipped, so MCP clients see skipped-tool notices like `maina verify --json` does (#421). The tool set is chosen with `--tools` or `MAINA_MCP_TOOLS` (comma-separated, `default` for the default set) and applied through the SDK's public `registerTool` only. The DeepWiki-compatible tools (`ask_question`, `read_wiki_structure`, `read_wiki_contents`) are reachable only through that allow-list, and `read_wiki_contents` refuses a page outside the wiki. Removed: the `list_tools` meta-tool, `--all-tools`, `MAINA_MCP_STRICT_TEN`, the private-registry pruning, and the 1.x tools `getContext`, `getConventions`, `reviewCode`, `checkSlop`, `explainModule`, `suggestTests`, `analyzeFeature`, `wikiQuery` and `wikiStatus`. The package API is now `createMcpServer(runtime, { tools })`, `startMcp(runtime, { tools })`, `startServer({ argv, env, cwd })` and `systemRuntime(...)`. `@mainahq/core` exports `hasFullCodeGraphIndex` and `systemFs`.
- 3e3dcc5: PR receipt check run and sticky comment v2 (#348).

  - `renderReceiptComment(receipt, { discoveryLine })` turns a receipt into the PR comment markdown: the verify result and scope ("passed N of M checks across F files, changed lines against `base`"), the review triage decision and its confidence, the gate counts and each override, every acceptance criterion with its evidence, the checks, and a link to the full receipt. It is pure and deterministic, and escapes user text so it cannot break the table, inject HTML or @-mention anyone.
  - `publishReceipt({ pr, receipt, auth, http, optIn })` upserts exactly one sticky comment (found by a hidden marker, duplicates folded) and one `maina/receipt` check run on the head commit, both updated in place on every republish. Nothing is requested without `optIn`. With a read-only token (a fork PR) it writes nothing and returns the markdown as a `fallback`; a write refused with 403 falls back the same way.
  - `maina receipt publish --receipt <path> --pr <n> --sha <sha> --opt-in` publishes from the CLI (`GITHUB_TOKEN`, `GITHUB_REPOSITORY`), merging criteria, scope and gate counts from `--context <json>`. On `--read-only` it appends the receipt to `$GITHUB_STEP_SUMMARY`.
  - The verify Action gains `pr-comment` (off by default), `github-token`, `comment-author`, `discovery-line` and `receipt-context` inputs. With `pr-comment: "true"` it builds a receipt for the PR's changes, uploads it as the `maina-receipt` artifact and publishes it. On a fork PR it writes the receipt to the job summary, which the job's own check run shows.

- a653e38: Teammate discovery from PRs and repo policy (#349, FR-RET-4).

  - The PR receipt comment's one-line "Verified by Maina" footer shows by default. A repo turns it off with `"discovery": { "receipt_line": false }` in `.maina/policy.json`; `maina receipt publish` reads it, and `--no-discovery-line` still works. Neither can turn the other's "off" back on. `discoveryLineEnabled({ flag, policy })` is the pure rule, and the policy schema gains the `discovery` section.
  - When `.maina/policy.json` is committed, `maina setup` adds a "Maina for teammates" section to the managed region of each agent instruction file. The agent first runs the read-only `command -v maina`; only when that finds nothing does it run a one-line shell check that prints the install command once per developer (a marker at `~/.maina/install-hint-shown`). So a developer who has Maina's gate is never asked about the marker write.

- ff46f48: A `maina.config.ts` (or `.js`) with one invalid or unknown key no longer resets the whole config to the defaults. The loader now drops only the fields that fail validation, keeps every valid one (your provider and models stay in effect), and reports each dropped field with its path. `loadConfigModule` is now exported from `@mainahq/core` and returns `{ config, errors }` (a module that cannot be imported or read yields the defaults plus a `parse` error instead of being ignored), and the CLI prints a warning on stderr before each command, plus a Config section in `maina doctor` (`configErrors` in `--json`).
- a746c70: Decision log privacy: input, schema and option hashes can now be keyed by a per-repo random salt (`loadLogSalt`, stored in `.maina/private/log-salt`, which ignores itself in git and is never shared), so a list of repo files no longer reveals which path a hash stands for. Policy gains `log.paths: "hashed" | "plain"` (default `hashed`), and `logPrivacy(policy, salt)` turns it into the log's privacy settings.
- 002edeb: An agent can no longer override its own gate. The new irreversible action class `gate.self_override` is denied by default (`DENIED_ACTION_CLASSES`). The gate puts an action in it when an agent runs `maina allow` or a `maina policy` mutation, whether through the bin, `bunx`/`npx`/`pnpm dlx`/`bun x` (`@mainahq/cli` included) or a runtime running maina's entry file. Writing, moving or deleting a maina policy (`.maina/policy*` in the repo or `~/.maina/`) or a host hook config (`.claude/settings*.json`, `.cursor/hooks.json`, `.codex/hooks.json`, `.codex/config.toml`) counts too, including a copy, move, link or `rsync` into `.maina`, `.claude`, `.cursor` or `.codex` that lands on one. A runner's `-p`/`--package` value and `-c` shell string are read too. No allow rule reaches the class. A repo policy cannot loosen it without `explicitly_allow` and the user's confirmation, and a policy that leaves the class out still denies it. `maina allow` now refuses when stdin is not a terminal, unless the user sets `MAINA_ALLOW_NONINTERACTIVE=1` for a script they trust.
- e3c1b60: Every gate ask or deny now has an override id that `maina allow` can resolve. When a rule reaches an ask or deny on its own (a deny rule, `rm -rf`, a push to a protected branch), `evaluateGate` now records it as the rules backend's `action.risk` answer: one decision id, confidence 1, and a `decided` entry for the log. Before this change it returned no id, so the gate message had no `maina allow <id>` to offer. A rule's allow still has no id, so allowed actions are not logged. The runtime logs these decisions to `.maina/decisions.db` like the others. For each ask or deny it also records the gate subject under `decisionIds[0]`, so `maina allow <id> --always` can build the scoped rule. `gateSubject` now adds the policy's `protected_branches` when it classifies, the same way the gate does.
- 5db8ad7: Policy rules take an optional `exact: true` (in the schema and the generated `schemas/policy.schema.json`): an exact rule matches the whole command, path, URL or `server/tool` name literally, with no `*` globbing, no basename, host or bare tool name match and, for a shell rule, no extra arguments. `scopedAllowRules` now marks every rule it writes as exact, so a shell command remembered with `maina allow <decision-id> --always` no longer also allows the same command with more arguments (`bun test` no longer covers `bun test --anything`). Rules without `exact` keep their pattern semantics, so a wider rule is still a pattern written into the policy by hand. The CLI output labels remembered rules `(exact)`.
- 2896313: `evaluateGate` now returns `decided` when an `action.risk` decision was made. It holds the policy `decide` ran with, plus each request and its decision, in the same order as `decisionIds`, so a caller can log the verdict. The runtime gate uses it to append every gate decision to `.maina/decisions.db`. Each record is keyed by the repo's own salt (`loadLogSalt` then `logPrivacy(policy, salt)`), and the salt is loaded once per root. If the salt can't be loaded, nothing is logged, so no record is ever written unsalted. A logging failure never changes the verdict.
- 2343de2: A repo can now protect its own branches. The policy has a new `protected_branches` list. Lists from each layer are merged on top of the defaults (`main`, `master`), and no layer can remove a branch. `evaluateGate` adds the policy's list to the gate context's own, so `git push origin <branch>` to any protected branch is `git.push.protected` (ask). A lease or delete push to one is `git.push.force`, which a policy can tighten to `deny`. The runtime now also looks up the branch checked out in each shell event's root, so a bare `git push` or `git push origin HEAD` while on a protected branch asks too. Before this change both were allowed.
- c825f33: Every gate evaluation is now logged, allows included. When a rule allows an action on its own (an allow rule, a `maina allow --always` rule), `evaluateGate` now records it as the rules backend's `action.risk` answer, the same way it already records a rule's ask or deny: one decision id, confidence 1, and a `decided` entry for the log. Before this change a rule's allow had no id, so the runtime logged nothing for it and the session summary, the dogfood report and drift under-counted what the gate let through. `decisionIds` is now empty only when the gate could not evaluate the event at all.
- da35161: The gate now works out where a push with no refspec (`git push`, `git push <remote>`) actually goes. Before, it assumed the branch checked out. git reads the destination from config: `remote.<name>.push` refspecs, `push.default` (`upstream`/`tracking`, `current`, `simple`, `matching`, `nothing`) and `remote.<name>.mirror`. The new `readPushConfig` reads those settings through the `GitPort`, and `GateContext.push` hands them to the classifier. So a bare push from `feature` to a protected upstream, or through a `HEAD:master` refspec, is now `git.push.protected` (ask) instead of allowed. A forcing (`+`) or mirror push is `git.push.force`, as is a deleting push to a protected branch. A destination the gate cannot resolve asks. The runtime reads the push config for every shell event, and asks when it cannot read it.
- f3ffc60: The gate now closes more ways an agent could turn off its own gate. Each of these is now classed `gate.self_override` and denied:

  - `maina setup` or `maina init`, which write `.maina/` and host hook configs from inside the CLI where the gate cannot see the write.
  - An MCP tool that writes, edits, moves, deletes or links a maina policy or host hook config, found by the path in its input. Read-only and analysis tools (such as maina's own `verify`) are not affected, and a write word in the name wins over a read word (`read_and_overwrite`). If the gate cannot tell from the tool name whether a tool only reads, it treats the tool as a write.
  - `chmod`/`chown` of a control file or directory. This includes modes that start with `-`, such as `chmod -r`, and a mode or owner the gate cannot resolve, such as `chmod "$MODE"`.
  - `git checkout`, `git restore`, `git rm` or `git mv` of a control path, including a glob pathspec such as `.claude/*`.
  - A symlink placed over `.maina`, `.claude`, `.cursor` or `.codex`, or a symlink that points at a control path.

  `script -c '<cmd>'` and the BSD form `script <file> <cmd…>` are now classified by the command they run, not as a plain `shell.exec`.

  `gate.self_override` can no longer be loosened by any policy layer. The schema rejects it in `explicitly_allow`. The loader reports any attempt to loosen it. The evaluator ignores any policy that still says otherwise, whether the user confirmed it or not. The only way past it is the user running `maina allow` in a terminal.

- d388ad8: The gate can now take `action.risk` answers from an async model, such as a System 1 model on onnxruntime, whose `run()` is async only. `decide` and `evaluateGate` stay synchronous. The runtime runs the model first: `gateModelInputs` lists the inputs the gate will ask, the model answers them in one pass (both orders of the two-order check), and `precomputedBackend` serves those answers to the gate. The new `GatePorts.preInferenceMs` counts the pre-inference time against the 250 ms gate budget. The gate asks when the model fails, runs past the budget or has no answer for an input.
- ae4851a: A candidate model can now run in shadow on every gate event. The new `gateShadowRequests` lists both orders of an evaluated event's `action.risk` request, keyed by the gate's decision ids. The new `logShadow` asks a shadow backend about a decision that is already made and logged, and logs each answer as `<decision id>:shadow`, so it pairs with the gate's own record and any outcome linked to it. `shadowInput` gives the input the shadow is handed, so a runtime can run an async model ahead of time. The runtime runs these shadow batches one at a time after the host has its answer. Each input is capped at 24 windows, and a WASM-only model runs in shadow only. A shadow answer never changes a verdict.

### Patch Changes

- e2e7d8d: `DECISION_BACKENDS` (`rules`, `heuristic`, `system1`) is exported from the policy schema, so the docs checks read the backend list from the code instead of repeating it.
- 3501089: `maina verify` no longer reports inline type imports (`import { A, type B } from "…"`) as unused; the built-in unused-import check now strips the `type` modifier before looking for usages.
- d5b907f: `maina verify` no longer runs code-pattern checks on data and docs files. The slop detector (including the error-severity `slop/hallucinated-import` rule) and the built-in code-smell checks now run only on source files (`.ts/.tsx/.js/.jsx/.mjs/.cjs/.mts/.cts`, the language-profile extensions, and `.vue/.svelte/.astro`). Before this, JSON fixtures whose strings held code snippets such as `import x from './missing'` produced false findings that blocked `maina commit`. Data files still get the hardcoded-secret scan.
- aeede59: verify: built-in typecheck runs `tsc -p` per nearest tsconfig of the changed files instead of one root `tsc`, so workspace packages' own types and dependencies resolve (no more false TS2307/TS2868 on new package files).
- 7cadc52: `maina wiki compile` now prunes articles for deleted source files. After writing the new article set, the compiler removes any page in its own subdirectories (`modules/`, `entities/`, `features/`, `decisions/`, `architecture/`) that this compile did not produce, and it rebuilds the `.state.json` article hashes from the current set. Removed APIs therefore no longer show up in wiki search, query or `getContext`. User notes in `wiki/raw/` are never touched. Pruning fails closed: sampled compiles (`maina setup`), compiles where a source directory or file exists but cannot be listed or read, and compiles where an existing `adr/` directory or ADR file cannot be read all skip it, because their article set is not authoritative. Only flat pages in the compiler-owned subdirectories are ever candidates, so a malformed `.state.json` key cannot reach outside the wiki.
- f489b39: The built-in `no-console-log` check no longer reports `console.*` calls in dev-only tooling at the repo root (`scripts/`, `ci/`), matching the Biome `noConsole` override. Package source, including nested directories like `packages/x/src/scripts/`, is still checked.
- 7ef09ba: verify: the semgrep, trivy, secretlint, sonar-scanner, stryker and diff-cover runners now run the tool path that detection found, including a copy installed only in `<root>/node_modules/.bin`. Before, they ran the bare command name. If a detected tool cannot be started, the runner marks it skipped with a notice (shown by `maina verify` and included in `--json` output). It no longer counts as a pass with zero findings.

  A tool that starts but exits non-zero without leaving any results (for example a failed rules fetch) is also marked skipped with a notice. A non-zero exit that does report findings still counts.

- 42610b5: The built-in hardcoded-secret check now catches JSON and YAML key forms. Quoted keys such as `"api_key": "..."` or `'token': '...'` are flagged in any file, and YAML files are also checked for unquoted values (`api_key: abc123`, `- token: abc123 # comment`). Hyphenated keys (`x-api-key`, `auth-token`) are matched too. Schema files that only name a key are not flagged: object or null values, empty strings, `${VAR}` / `${{ secrets.X }}` references, YAML tags and anchors, type names such as `string`, `<placeholder>` and `...` values, and labels that repeat the key (`"password": "Password"`) are all skipped.
- 2c14fa1: Two verify false positives are fixed. The slop rule `slop/commented-code` no longer flags prose comments as commented-out code just because they contain parentheses, backtick code spans, quotes or words like "if" and "return". A comment line with four or more plain words in a row that does not end in `;`, `{`, `}` or `=>` now counts as prose. `maina commit` also stops warning about scope-less headers that commitlint accepts, such as `build: ...`, `style: ...` and `revert: ...`. The format check now accepts the full `@commitlint/config-conventional` type list.
- e89b0c6: The slop detector's `slop/hallucinated-import` rule no longer reads import-like text inside comments or string literals as an import. A JSDoc line such as `` /** Side-effect import (`import "./polyfill"`) */ `` used to raise an error-severity finding that blocked `maina commit`. Each line is now lexed first: `//` and `/* … */` comments (including multi-line JSDoc bodies) are blanked, string, template-literal and regex-literal contents are masked (template literals spanning lines too), and `import … from` / side-effect `import` must sit at statement position. `require(` still matches anywhere in code. Re-exports (`export … from "./x"`) that point at missing files are now flagged as well.
- 519b5c7: The built-in `no-any-type` and `todo-comment` verify checks no longer flag text that only mentions their patterns. A regex literal such as `/(?:as any|: any\b)/`, or a string such as `"AI generated TODO without ticket reference"`, used to raise a warning or info finding on every change to the slop and review heuristics. Both checks now use the line lexer shared with the slop detector: `no-any-type` ignores comments (including multi-line block comments) and string, template and regex literals, and in JS/TS files `todo-comment` only reads comment text. Other languages keep the whole-line TODO scan.
- c068870: Context commands that use the episodic layer (such as `review` and `verify`) no longer hang for about 43 seconds when maina cloud is slow or unreachable. The team-entry fetch now makes one attempt capped at 1.5 seconds, is skipped when you are not logged in, and caches its result (success for 10 minutes, failure for 2 minutes) in `.maina/cache/episodic-cloud.json`.
- 8a722fe: The built-in `no-any-type` check no longer flags identifiers that end in `any` when they are followed by punctuation, such as `many)`, `company,` or `Array<Company>`. Standalone `any` in positions like `Map<string, any>`, `string | any` and `any[]` is still reported.
- d048638: The `hardcoded-secret` check no longer flags an environment variable or CI secret name used as a value, such as `secret: ANTHROPIC_API_KEY` in a GitHub Actions matrix. A value in SCREAMING_SNAKE_CASE with at least one underscore is treated as a variable name, not a credential. All-caps values without an underscore are still flagged.
- 3da2109: The standalone `maina` runtime that host plugins run now embeds the tree-sitter runtime and the grammars it uses (bash for the gate, plus the code-graph languages). Before this, the compiled executable could not load tree-sitter at all, so the gate treated every shell command as opaque and asked: `echo hello` asked, and `rm -rf ~/.claude`, which the gate denies by default, only asked. The code graph could not parse files in the standalone runtime either. Commands are now classified the same way as when maina runs from source.

  Core adds `setTreeSitterSource`, which lets a process supply the tree-sitter runtime and grammar bytes (as the compiled executable does) instead of resolving them from the installed `@vscode/tree-sitter-wasm` package.

- fb8a957: Quieter, more honest verify tools, and `maina decide` now applies the policy's confidence threshold.

  - secretlint runs only when it would find a config (`.secretlintrc*` or a `secretlint` field in `package.json`, in the repository or a directory above it). Without one secretlint refuses to run, and verify used to print its stack trace as a notice on every run.
  - sonar-scanner runs only when the repository has a `sonar-project.properties`, and no longer passes the `sonar.analysis.mode=issues` preview mode that SonarQube removed in 7.0. A run that leaves no local issues report is now skipped with a notice instead of counting as a pass, and so is a local report it cannot read.
  - diff-cover gets `--json-report - --quiet`. The bare `--json` it used to get was read as `--json-report` with no argument, a usage error on every run.
  - `maina decide` applies the policy's confidence threshold for the decision type, as the gate does. Below it, `action.risk` answers `ask` and any other type answers `unsure`. The JSON envelope gains `threshold` and `belowThreshold`, and the backend's own answer stays in `decisions`. Core exports `confidenceThreshold(policy, type)`, which the gate now uses too.
  - `maina run` removes the sandbox's `maina-sandbox-*` settings temp directory when the run ends.

- b364dc1: `maina verify` no longer reports a bundler query import such as `./table.json?url` or `./icon.svg?raw` as a hallucinated import: the slop check resolves the file without its `?…` or `#…` suffix (#554).
- 8059620: The default gate now stops destructive repo, cloud and hook actions it used to allow:

  - `gh repo delete` and MCP tools such as `delete_repository` are `git.discard` (ask).
  - Cloud CLI deletes are `db.destructive` for data stores (`aws rds delete-db-instance`, `aws dynamodb delete-table`, `aws s3 rb`, `aws s3 rm --recursive`, `gcloud sql instances delete`, `az sql db delete`, `heroku pg:reset`, `gsutil rb`) and `deploy` for other live resources (`aws ec2 terminate-instances`, `gcloud projects delete`, `az group delete`, `heroku apps:destroy`). Both ask. Routine per-item deletes such as `aws sqs delete-message` still pass.
  - MCP tools whose name ends on the resource they delete (`s3_delete_bucket`, `delete_namespace`, `drop_table`) get the same classes.
  - Pointing `core.hooksPath` where no repo hook runs is `gate.self_override` and is denied. That covers `/dev/null`, an empty value, a directory outside the workspace, unsetting it, removing `[core]`, and `git -c core.hooksPath=…`. Repo hook directories such as `.githooks` and `.husky/_` stay allowed.
  - The same actions through other spellings are caught too: `gh api -X DELETE repos/<owner>/<repo>`, `heroku addons:destroy`, MCP names with a trailing qualifier (`delete_table_by_name`, `drop_table_if_exists`), `gcloud`/`az` global options before the group, and `core.hooksPath` set through `git --config-env`, `GIT_CONFIG_KEY_<n>` / `GIT_CONFIG_PARAMETERS`, or pointed at a directory inside `.git` other than `.git/hooks`.

- 88a0cb0: `maina sync pull` no longer trusts the cloud's prompt `path`: it writes only flat `*.md` file names and refuses absolute paths, `..`, `/` or `\` separators, Windows drive, UNC and device forms, Windows reserved device names (`CON.md`, `NUL.md`, `COM1.md`, ...), `:` and control characters. It also refuses to write through a symlink at the target name, or when `.maina` or `.maina/prompts` resolves outside the repository (nothing is created there). Refused records are listed in the pull summary, with the cloud's path and id escaped so no raw control character reaches the terminal. New core helpers: `promptFileName` (returns a typed `PromptPathError`) and `isPathWithin`.
- 0f29d7b: Align v1 receipt serialization and verification with the published `v1.json` receipt schema by omitting non-v1 `triage` and `realProbability` fields and rejecting unexpected properties (fixes #747).
- d2f7a55: Skip Biome's default lint rules in `syntaxGuard` when no project config (`biome.json`, `biome.jsonc`, `.biome.json`, `.biome.jsonc`) applies from the changed file's folder up to the repo root (#721), and treat non-zero Biome exits without valid JSON diagnostics as tool failures instead of passing (#752).
- 3557b95: Track wget and curl output file downloads for follow-up execution and outside-workspace writes, and handle glued flags and additional file-upload arguments across gh, wget, and curl.
- 84ee5f9: Check `gh` HTTP method/input flags (`--method`/`-X`, `--input`, `-F`), git external program settings (`alias.*`, `pager.*`, `diff.external`, `credential.helper`), and exported/inline environment inheritance across nested shells in the gate.
- 68645df: Classify compound lists, exported/env prefixes, brace file operands, shell-running env/git config values, and terminal env variables in the gate.
- 9acf368: Classify `gh api` deletions of protected branch refs as `git.push.force`, and `gh workflow run` / `gh api` workflow dispatches or release creations as `package.publish` / `deploy`.
- 6cadc8a: Check dotted URL credential helpers (`credential.<url>.helper`), additional git external program settings (`diff.<name>.command`, `diff.<name>.textconv`, `filter.<name>.clean`, `merge.<name>.driver`), and `gh api -X PATCH` calls using `--input` against protected branches in the gate.
- 8cecc5a: Check additional git external program settings (`filter.<name>.smudge`, `filter.<name>.process`, `mergetool.<name>.cmd`, `difftool.<name>.cmd`, `core.gitProxy`, `gpg.program`, and `interactive.diffFilter`) through the shell classifier in the gate.
- 3cb1053: Require confirmation (`mcp.write`) for non-read tools from connected MCP servers unless explicitly allowed by rule, while keeping clear read-only/browsing tools and Maina's own server tools (`maina` and `plugin_maina_maina`) allowed.
- d6dd995: Protect `.maina/decisions.db` (and its `-wal`/`-shm` sidecars) under `gate.self_override`, and classify `truncate` file targets so deleting, moving, truncating, or overwriting the decision log is denied.
- 782e433: Ask before more actions the gate can read from their method, name or target: a request that changes another host (new class `network.write`: `curl -X POST`, a body or an upload; servers on this machine stay clear), a cloud metadata service (`secrets.read`), a project script run with `--prod` (`db.production`) or named for wiping a database (`db.destructive`), an archive unpacked outside the workspace (`fs.write.outside`), and a changed git hook. Emptying a git hook is denied.
- 88b8f13: Tighten file-read checks in the gate.
- 52afa68: When Biome cannot start, fall back to Bun's native parser for JS/TS files and report non-TS/unparsed runs as `skipped` (never `passed`, omitting `Verified-by`) when no parser or typechecker ran; report the actual spawn failure reason and only list checks that ran in the notice; treat Biome `format`, `lint/style/*`, and `assist/*` diagnostics as warnings rather than syntax errors (fixes #715).
- d98600e: `maina review --base` now accepts `a..b` and `a...b` ranges by verifying both endpoints and requiring a shared merge-base for three-dot ranges.
- 545fbbc: Drop unconditional default praise in `maina review`, scan added lines for hardcoded secrets and SQL string interpolation, and report `INCOMPLETE` instead of `READY` when neither an AI model nor security scanner ran (fixes #713).
- 23c709d: `maina review` now stops with an error and exit code 3 when its base doesn't exist.
- 8bfffbf: Write `.maina/.gitignore` during `scaffold()` to ignore local runtime/wiki state files (`feedback.db`, `workflow/`, `wiki/.state.json`, `wiki/graph.html`, etc.), and drop Biome format/lint noise on Maina-managed setup, skills, and runtime files while keeping parse errors so committing `maina setup` outputs passes safely (fixes #711; existing repos with committed runtime files can untrack them with `git rm --cached`).
- 9cbc208: Add golden fixtures that pin the current output of every heuristic decision site (plan checklist, cross-artifact analyzer, spec quality, two-stage review, external-review categorisation, false-positive preferences, slop detector, AI output validation, wiki consult, relevance scoring, model tiers). Regenerate them with `bun scripts/golden-capture.ts`. The fixtures are left out of the published package. Runtime behaviour does not change.
- 8bae80c: Export the gate verdict catalog (`VERDICTS`, `Verdict`) from the package root, so the resident runtime (#297) validates `allow | ask | deny` against the same list as the policy schema instead of redefining it.
- ebd2c72: The runtime can now serve the local `system1` model. `maina model pull` downloads the pinned model release once, into the host plugin's data dir or `~/.maina/models`. It checks the hash and signature of every file before it moves the release into place, so a tampered download never reaches the cache. `maina model status` shows the pinned release, whether it verified and which engine runs it. `maina model verify` checks the cached release again. At each start, the resident runtime verifies the cached release again, loads it, and runs one parity fixture through its own path. If any step fails (a tampered file, an artifact it cannot read, an engine that will not load, a parity mismatch, an engine error at run time), `system1` turns itself off for the rest of the session. The runtime then shows the reason once, for example `system1: model 0.3.0 failed verification (model int8: sha256 mismatch); using rules and heuristics`, and the rules and heuristics decide as before. The model also runs in shadow beside the incumbent backend for every type it covers. The runtime never downloads a model on its own. No release is pinned yet, so behaviour does not change until one ships. `@mainahq/core` now exports `SYSTEM1_TYPES` and the `BackendCalibration` type, and the precomputed backend keeps a model's calibration on every decision it answers.
- 5ad5d02: The verify line lexer now models template literal interpolations. Text inside a `${…}` is read as code, so a string or template nested in it (`${"`"}`, `${render(`…`)}`) opens and closes on its own and the outer template resumes at the `}`that ends it. Before, a backtick inside an interpolation flipped the lexer out of the template:`slop/hallucinated-import`then flagged fixture source held in template literals (for example a test-support module exporting in-memory repo files) and could miss a real import further down. A`require("…")`written inside an interpolation is real code and is now checked, and`no-any-type`sees`any` inside an interpolation too.
- 533eea4: Overlapping code-graph syncs no longer let a stale plan overwrite newer work (FR-GRAPH-2). `indexRepo` and `updateFiles` still plan without holding a lock. Before writing, they now check that no other sync has committed since they read the store. If one has, they plan again from the newer store (`indexRepo` also lists the repository again), trying at most three times. When every attempt loses the race they return a new `GraphStoreError` kind, `{ kind: "conflict", attempts }`, and a later sync catches up. The runtime already runs one sync at a time per root. This check also covers syncs from other processes that share the store, such as the context engine.
- 8772f0a: `gate.self_override` now matches gate control files and directories in any letter case. On macOS and Windows, `.Claude/Settings.json` and `.MAINA/policy.json` are the same files as their lower-case names. Before this fix, an agent could write or delete them and the gate saw only a plain `fs.write`.
- d0395fd: Gate: a write or delete whose target the shell walk cannot resolve now classifies as `shell.opaque`, so the default policy asks (FR-GATE-2, FR-GATE-4). This covers a write redirect to an unresolved word (`> "$T"`, `>> $LOG`, a group's `> $OUT`), `rm`/`unlink`/`shred` with an unresolved operand (`rm "$X"`), a write command whose destination is unresolved (`tee "$T"`, `cp a "$DEST"`, `mv`/`install`/`ln` to an unresolved last operand or `-t`, `sed -i … "$F"`, `dd of=$T`), and a relative delete after a `cd` the gate cannot follow. `cd "$DIR"` now leaves the working directory unknown instead of treating it as `cd` to home. Resolved targets (`T=out.log; … > "$T"`, `/dev/null`, `2>&1`) and unresolved read redirects stay clear.
- 0d6a38b: The gate now classes writes, moves, links and deletes that land in an installed maina plugin as `gate.self_override`, on Claude Code, Cursor and Codex. Before this, an agent overwriting the plugin's `hooks/hooks.json` (for example `~/.cursor/plugins/local/maina/hooks/hooks.json`) was an ordinary `fs.write.outside` ask, so a user approving it had no sign that it switched the gate off. A move of the plugin folder to `/tmp`, or an MCP `write_file` on its hooks, was not gated at all.

  The whole plugin counts, not only its hooks config: its `hooks/hooks.json`, `mcp.json` / `.mcp.json` and manifest, the launcher every hook runs, the runtime in its data dir (`plugins/data/maina-<marketplace>`) and the marketplace copy an update installs from. Removing or replacing what holds the plugin (`~/.claude/plugins`, or its `cache`, `data`, `local` or `marketplaces` dir) counts too, and so does rewriting the host's plugin registry at the top of that dir (Claude Code's `installed_plugins.json`, whose `installPath` says which tree the hooks load from). Other plugins, reads of maina's plugin, and maina's plugin sources in a repo are unchanged.

- 6d17d2f: The gate now classes two more CLI commands as `gate.self_override` when an agent runs them, because they write Codex's `config.toml` (a gate control file) from inside the CLI, where the gate cannot see the write:

  - `maina mcp add` and `maina mcp remove`, unless the command cannot reach Codex's config: a `--dry-run`, `--scope project` (Codex has no project file), or a `--client` list without `codex`. With no `--client` the CLI auto-detects clients, so the gate treats the command as a write. An empty or unreadable `--client` or `--scope` value is treated the same way. Options are read the way Commander reads them, so `--client --dry-run` sets the client and does not turn on a dry run. Any word the gate cannot read (`"$F"`) could be `--client=codex`, `--scope=global` or `--`, so it counts as a write, and a `--dry-run` or `--help` after it does not count.
  - `maina doctor --fix`, which runs `maina mcp add` for missing or broken host entries. `maina doctor "$F"` counts too, because `"$F"` could be `--fix`.

  `maina mcp list`, `maina doctor` without `--fix`, and `--help` still pass.

- f0ae92f: Core now has the TypeScript side of the System 1 input contract (encoding v1), so the future `system1` backend sends the model the same text it was trained on:

  - `canonicalTexts` and `canonicaliseState` normalise a decision state the way the model does. The workspace root becomes `⟨root⟩`, home directories become `~`, the top-level `sessionId` is dropped and `classes` is sorted. Tokens such as `[CLS]` and `<|` are broken with a space. The serialiser is hand-written and sorts keys by UTF-16 code units at every depth. `JSON.stringify` puts integer-like keys (`0`..`11`) in numeric order, which the model does not.
  - `lengthBucket` and `approxTokens` compute calibration length buckets with the rule in `contracts/buckets.py`. Question ids are measured at their base id, so the gate's two calls for one action always land in the same bucket.
  - The parity fixtures (`decide/__fixtures__/encoding-parity.json`) hold the Python reference's own output for encoding.md examples A and B, the gate's reversed call and integer keys 0..11.
  - A drift guard test pins the trusted and untrusted keys of the gate's `action.risk` request. Changing them requires a coordinated `ENCODING_VERSION` bump.

  `REVERSED_SUFFIX` moved from `gate/evaluate` to `decide/encoding`.

- 6b5144f: The weekly digest's gate-log parser now reads the dogfood hook's new per-call fields: `root`, `host`, `permissionMode` and `decisionIds`. Lines written before them still parse. A line that has one of them malformed is counted as malformed. The permission modes are now listed once, as `PERMISSION_MODES` in `gate/events`, and the gate uses that list.
- 13938fb: `diff.sensitive` now has a caller and a heuristic. The verify review triage asks it one yes/no question about the whole diff, next to `diff.needs_review`. A yes, or an unsure no, asks for the deep review. Its state is the `diff.needs_review` state (`additions`, `deletions`, `files`, `paths`) plus `untrusted.patch`: the diff's zero-context text, cut at 6,000 code points. The heuristic says yes when a path names security-sensitive code (auth, tokens, secrets, crypto and similar). Business-critical paths such as billing, payments, sessions, migrations and env still ask for a deep review through `diff.needs_review`, but they are not security-sensitive. When only `diff.sensitive` asks for the deep review, the receipt's triage cites its decision and confidence, not `diff.needs_review`'s.
- 1117f49: `system1` now only serves the ten decision types the model covers (`action.risk`, `diff.sensitive`, `diff.needs_review`, `task.tier`, `finding.real` and every `spec.*` check; `SYSTEM1_TYPES`). A policy that names `system1` for any other type is served by that type's catalog default, the heuristic. The new `system1Backend` adapter hands anything the model answers `unsupported` to the type's built-in backend (rules for `action.risk`, the heuristic otherwise), and the decision names the backend that actually answered. `decide` itself still never falls back. The catalog's `defaultBackend` can no longer be `system1`: promoting a type to the model changes the default policy's backend, never the fallback.
- 9816656: `@mainahq/core` now exports `OUTCOME_ERROR`, `DEFAULT_ERROR_COSTS` and the `ErrorKind` type. `OUTCOME_ERROR` maps each outcome to the kind of error it records: `null` for `accepted`, `false_positive` for `override`, `dismissed` and `rejected`, and `false_negative` for `reverted`, `hotfixed` and `test_failed_after_allow`. `DEFAULT_ERROR_COSTS` gives the default `error_costs` for each decision type, in `DECISION_TYPES` order. For `action.risk` and `diff.sensitive`, a false negative costs 10 and a false positive costs 1. For every other type, both cost 1. Both constants are frozen. `verdictOf` and the default policy read from them, so the model catalog generator can read these values from core rather than keep its own copy. Behaviour does not change.
- e697686: The gate now asks before two kinds of destructive action that the default policy used to allow.

  - Deleting Docker data is `system.destructive`. This covers `docker volume prune`, `docker volume rm`, `docker system prune` with `--volumes` or `-a`, `docker image prune -a`, `docker compose down -v` (and `docker-compose`), and `podman system reset`. Podman is handled the same way as Docker. Global options such as `-H ssh://host`, `--context prod` or Podman's `--runtime crun` are skipped before the subcommand is read. A subcommand the gate cannot resolve (`docker $SUB prune`) is `shell.opaque`. A plain `docker system prune` or `docker image prune` is still allowed, because neither removes volumes or tagged images.
  - A command that runs on another machine over ssh is `remote.exec`. This covers `ssh host cmd`, `-o RemoteCommand=…`, and a script sent to a bare `ssh host` through a heredoc, herestring, `< file` or pipe. It also applies when the command goes through `sshpass`. A `ProxyCommand` or `LocalCommand` runs on the local machine, so it is classified as shell. A login, a tunnel (`-N`, `-L`, `-D`), `ssh -T git@github.com` and `ssh -G` are still allowed.

- d442d10: The gate's bash parser no longer drops the words that follow a redirect in the middle of a command. Bash accepts a redirect anywhere among a command's words, so `rm < /dev/null -rf ~` runs `rm -rf ~` and `git 2>&1 push --force origin main` runs a force push. Until now the gate saw only `rm` and `git` and allowed both. Every word is now collected wherever the redirect sits: before, after or between the arguments, with several redirects, with descriptor forms such as `2>&1`, `&>` and `3<in`, and with a heredoc or herestring in the middle of the line. A digit glued to a redirect (`0</dev/null`) is read as the descriptor, not as an argument. A pipe after heredoc arguments (`cat <<EOF -x | sh`) starts the next pipeline stage, so the script that `sh` reads from the heredoc is classified.

  A bare `ssh host < /dev/null` is no longer `remote.exec`. It behaves like `ssh -n`: the remote login shell reads end of file and exits. A remote command after the redirect (`ssh host < /dev/null 'rm -rf /srv'`) is now read as the remote command, so it is still `remote.exec`.

- 5cc00b1: The gate now reads the remaining ways a command can run on another machine, or through another program on this one. Before this change it allowed each of them without looking at the command.

  A command run on a host, container or task the gate cannot see is now `remote.exec` and asks. This covers `kubectl exec`, `docker exec`, `podman exec`, `nerdctl exec` and `docker compose exec`, as well as `gcloud compute ssh --command` (or a command after `--`), `aws ssm send-command`, `aws ecs execute-command`, and an `aws ssm start-session` whose document runs a command. It also covers `rsync --rsync-path` with anything other than an rsync binary, and `sftp -s` naming a server program. A login or a tunnel with these tools stays clear.

  A program that rsync, scp or sftp runs locally in place of ssh is now classified with its own command: `rsync -e`/`--rsh`, `scp -S`, `sftp -D`, and `-o ProxyCommand`. So `rsync -e 'sh -c "rm -rf ~"'` is a recursive delete. The value of `-e` is no longer read as a source path, so `rsync -e 'ssh -i ~/.ssh/key'` no longer asks as a secret read. Every `find -exec`, `-execdir`, `-ok` and `-okdir` command is now classified in full, not only checked for `rm`. Text piped into a subshell, group or loop (`… | (ssh host)`, `curl … | (cd /tmp && bash)`) reaches the commands inside it. `docker rm -v`, `docker container rm --volumes` and `docker compose rm -v` delete a container's anonymous volumes, so they are now `system.destructive`. `nerdctl` gets the same docker rules.

## 1.8.1

### Patch Changes

- [#280](https://github.com/mainahq/maina/pull/280) [`ee29a32`](https://github.com/mainahq/maina/commit/ee29a325c78c9719766c9056ccab26759a062aa5) - fix(core,verify,wiki): exclude bundled artifacts from verify and index tiny repos in wiki init ([#207](https://github.com/mainahq/maina/issues/207))

  - **verify**: `maina verify` now skips files inside `dist/`, `build/`, `out/`,
    `node_modules/`, `coverage/`, `target/`, `vendor/` and friends, plus files
    matching common bundler suffixes (`*.min.js`, `*.bundle.js`, `*-bundle.js`,
    `*.chunk.js`, `*.d.ts`, `*.map`). Previously, on a GitHub-Action repo whose
    ncc-bundled `dist/index.js` was committed, the first `maina verify` produced
    ~10k slop findings. Honors a `.maina/ignore` file (gitignore-style) for
    project-local extras.
  - **wiki**: `maina wiki init` on a single-file repo no longer reports `0
articles`. When no entity/architecture article matched, the compiler now
    emits a `wiki/architecture/source-tree.md` fallback that at least lists
    every source file. `state.fileHashes` is also written on small sample-mode
    compiles (no truncation) so `wiki status` shows an honest coverage number
    instead of 0%.

## 1.8.0

### Minor Changes

- [#221](https://github.com/mainahq/maina/pull/221) [`576ba80`](https://github.com/mainahq/maina/commit/576ba80ff616fa0a43b106e7798dc8bd9885bd2c) - **AI defaults refreshed + cloud timeout fixed.** Two correctness issues caught during post-waves QA:

  - **Model tier defaults** were pinned to Claude Sonnet 4 (May 2025) for both `standard` and `architectural`, which silently downgraded `maina design-review`, `maina learn`, and every architecture-class call to a mid-tier model. Bumped to the current Claude 4.X family: `mechanical` → Haiku 4.5, `standard` → Sonnet 4.6, `architectural` → Opus 4.7. The tiers are now genuinely distinct. Override per-repo with `maina.config.ts`; override the default provider with `MAINA_PROVIDER`.
  - **Cloud setup gateway timeout** was 2 s, but the gateway at `api.mainahq.com/v1/setup` responds in 8–13 s in practice. Every cloud call timed out and fell through to BYOK or degraded — the working middle tier was invisible. Raised the default to 20 s and added `MAINA_CLOUD_TIMEOUT_MS` env override. The per-call `cloudTimeoutMs` option still takes precedence.

- [#223](https://github.com/mainahq/maina/pull/223) [`9ff05c9`](https://github.com/mainahq/maina/commit/9ff05c9a4228316cc254e467c6346e5e7cf5d74f) - **PostHog send path wired end-to-end (feat 054).** Event builders (`buildUsageEvent`, `buildErrorEvent`) and PII scrubbing have existed for months without a caller — users who opted in to `telemetry: true` still sent zero events.

  This PR adds `packages/core/src/telemetry/posthog-client.ts` with `captureUsage`, `captureError`, and `flushTelemetry`. All three are no-ops unless (a) the consent flag in `~/.maina/config.yml` is set AND (b) `MAINA_POSTHOG_API_KEY` is present at build time. OSS forks built without the key get a silent no-op binary — no leaked events to maina's PostHog project.

  Wired three high-value call sites: `maina setup` emits `maina.install`, `maina verify` emits `maina.verify.started` + `maina.verify.completed`, `maina learn` emits `maina.learn.ran`. The remaining five events enumerated in `UsageEventName` (`maina.commit`, `maina.plan`, `maina.wiki.init`, `maina.wiki.query`) land in a follow-up so this PR stays reviewable.

  Commander `postAction` hook awaits `flushTelemetry(2000)` at every command exit so an unreachable PostHog endpoint cannot hang `maina commit` beyond the budget. The SDK is dynamic-imported on the first green-lit capture — startup cost is zero when telemetry is off.

## 1.7.0

### Minor Changes

- [`812aa6b`](https://github.com/mainahq/maina/commit/812aa6ba3fc820177bfec083079f02ea52ad51ef) - **Wiki graph as product**

  Ships the four wiki-graph improvements from PRs [#199](https://github.com/mainahq/maina/pull/199)–[#204](https://github.com/mainahq/maina/pull/204) in one release.

  **New in `@mainahq/core`**

  - **Leiden-connected community detection** replaces vanilla Louvain for module boundaries. Same `detectCommunities()` signature, new default `algorithm: "leiden-connected"`. Pass `algorithm: "louvain"` to opt back into the legacy path. Guarantees every community is internally connected and modularity ≥ Louvain on the same graph. Louvain stayed exported as `detectCommunitiesLouvain` for direct access.
  - **`wiki/GRAPH_REPORT.md` + `wiki/.graph-report.json`** emitted on every `compile()`. One-page audit with summary counts, top-20 PageRank, stalest articles, orphan entities, dangling wikilinks, duplicate-name disambiguations. Machine-readable companion for CI.
  - **Self-contained `wiki/graph.html`** — force-directed graph explorer, deterministic layout (seeded PRNG), inline SVG, vanilla-JS controls (search, type filter, click-to-open). Under 300 KB for a 500-node graph. Nodes are `tabindex="0"` with `role="link"` and Enter/Space handlers so keyboard users can navigate.
  - **`exportGraph(graph, articles, format)`** — pure serializer over `KnowledgeGraph` with `"cypher" | "graphml" | "obsidian"`. Cypher is Neo4j 5.x-compatible; GraphML opens in Gephi and yEd; Obsidian returns a directory map with per-node markdown, an index, and a `.obsidian/workspace.json`.
  - **Module article path collisions** are deduped — leiden-connected splitting can derive the same `moduleName` for two distinct communities, and `compile()` now suffixes with the community id on collision so last-write-wins can't silently drop an article.
  - **Obsidian wikilinks** now resolve correctly. Outgoing/Incoming sections and the vault index build their `[[…|label]]` targets via `obsidianFilenameForNode(node)` (minus `.md`) instead of raw `node.id`. Any id that gets sanitised or carries the new 6-char hash suffix — which is _every_ id with a `:` in it, i.e. the common case — now points to a file that actually exists.

  **New in `@mainahq/cli`**

  - **`maina wiki export <format> [--out <path>] [--json]`** — the CLI wrapper. Defaults to `./maina-export-<format>(.<ext>)`. Returns a structured `{ ok, error }` result. Obsidian writes go through a path-traversal guard (absolute paths and `..` rejected) so a malicious future exporter can't escape `outPath`.

## 1.6.1

### Patch Changes

- [`99e2e68`](https://github.com/mainahq/maina/commit/99e2e68c470f06e555086e7905817ce07a5b6c80) - **Harden `maina sync pull` + broaden `--debug`**

  Follow-up to [#194](https://github.com/mainahq/maina/issues/194), addresses [#196](https://github.com/mainahq/maina/issues/196).

  - `DEBUG=1` and `NODE_DEBUG=1` are now honoured as aliases for `MAINA_DEBUG=1`. Users naturally reach for the generic env var first.
  - `maina sync pull` now validates each prompt's `path` and `content` before writing to disk. Malformed records are skipped with a per-record reason instead of throwing out of the loop and leaving `@clack/prompts`' spinner monitor to print a generic `"Something went wrong"`. `mkdirSync` failures are caught and surfaced.
  - Empty-team response now shows `log.info("No team prompts yet.")` instead of a misleading `log.success("Pulled 0 prompt(s)")`.
  - Partial success (some records written, some skipped) surfaces a warning with the skipped count + reasons.

## 1.6.0

### Minor Changes

- [`d90d126`](https://github.com/mainahq/maina/commit/d90d126231ddaff236e9bb5025f88a9c1057a47e) - **CLI errors & GitHub login**

  - `maina login --github` — sign in with GitHub via device flow, then exchange for a maina token at `/auth/github/exchange`. Fixes the duplicate-account bug where the device flow created UUID+email members while the web flow keyed by `github_id` ([#193](https://github.com/mainahq/maina/issues/193)).
  - Top-level `uncaughtException` / `unhandledRejection` handler prints `err.code` + `err.message` instead of the generic `"Something went wrong"`. Pass `--debug` (or set `MAINA_DEBUG=1`) for the full stack trace ([#192](https://github.com/mainahq/maina/issues/192)).
  - Anonymous CLI crash reporting — fire-and-forget POST to `/v1/cli/errors` with a scrubbed payload (paths → basenames, secrets/emails/IPs redacted). Opt out via `MAINA_TELEMETRY=0`, `DO_NOT_TRACK=1`, or `~/.maina/telemetry.json` `{ "optOut": true }` ([#192](https://github.com/mainahq/maina/issues/192)).
  - `maina sync pull` no longer crashes when the team has no prompts — prints `"No team prompts yet."` instead.
  - `maina team` falls back to the server's `plan_display` label, then to `plan`, then to `"Free"`, so a missing or legacy response never renders `Plan: undefined`.

## 1.5.1

### Patch Changes

- [`a3b9987`](https://github.com/mainahq/maina/commit/a3b998714aef2e7ca8afed78a6bf2afe2f146553) - fix(feedback): drop auto-generated PR-summary comments during ingest

  `maina feedback ingest` now skips comments whose body starts with one of CodeRabbit's auto-generated summary HTML markers:

  - `<!-- This is an auto-generated comment: summarize by coderabbit.ai -->`
  - `<!-- This is an auto-generated comment: review in progress by coderabbit.ai -->`
  - `<!-- This is an auto-generated comment: skip review by coderabbit.ai -->`

  These issue-level boilerplate comments carry no actionable signal but were being categorised as `security` because their body contains words the keyword classifier picked up — they were dragging the unfiltered categorisation accuracy from ~9/10 down by adding ~10 false-positive `security` rows per session.

  Real review comments that merely _mention_ "auto-generated" (e.g. discussing a rule that fires on generated code) are unaffected — the marker must appear at the start of the body. New `isAutoSummaryComment(body)` helper is exported so other consumers can run the same filter.

  Locked in by 5 new `isAutoSummaryComment` unit tests (each known marker, leading-whitespace tolerance, prose-mention rejection, unrelated HTML rejection, empty/whitespace-only body) + one end-to-end ingest test that verifies a summary boilerplate and a real review comment from the same reviewer ingest as `(skipped: 1, ingested: 1)`.

## 1.5.0

### Minor Changes

- [#187](https://github.com/mainahq/maina/pull/187) [`9d5e2a7`](https://github.com/mainahq/maina/commit/9d5e2a769c232c02452e38f3da4d7cc9bca2066b) - feat(verify): add doc-claims tool that catches fabricated API signatures in markdown

  New built-in verify tool that runs on changed `.md` / `.mdx` files. It parses
  fenced code blocks for `import` / `require` statements, resolves the module to
  the corresponding workspace package source, and emits a warning when a claimed
  symbol is not actually exported.

  Motivated by issue [#180](https://github.com/mainahq/maina/issues/180): a subagent asked to summarize a package's public API
  returned a narrative that mixed real exports with plausible-looking
  fabrications, and the fabrications shipped to docs (workkit#43, 20+ wrong API
  claims caught only by Copilot post-merge). This gate catches that class of
  slop before the docs ever land.

  v1 is mechanical (no LLM), diff-only, and intentionally scoped: external
  packages are skipped (no `node_modules` walk), member-access claims are not
  validated (requires type info), and `export *` re-exports are treated as
  wildcards. Severity is `warning` so users can tune via the noisy-rules
  preference before promoting to `error` in their constitution.

- [`46bcbc6`](https://github.com/mainahq/maina/commit/46bcbc69f2870c43d92ed3c3a4506491a2129468) - feat(core,cli): ingest external code-review findings as labeled training signal (issue [#185](https://github.com/mainahq/maina/issues/185))

  Adds `maina feedback ingest` plus a new `external_review_findings` table in `.maina/feedback.db`. Pulls review comments from configured reviewers (`copilot-pull-request-reviewer`, `coderabbitai`, plus any `--reviewer <login>`) on open + recently merged PRs and stores them with file/line, reviewer kind, a heuristic category (`api-mismatch`, `signature-drift`, `dead-code`, `security`, `style`, `other`), and the diff hunk that was being reviewed.

  **Why:** across the v1.4.x dogfood loop Copilot caught 30+ accuracy bugs in PRs that `maina commit` had blessed (wrong export names, signature drift, claims about API shape that the source contradicts). Each finding is a **labeled `(input, output)` pair** — input is the diff Maina blessed, output is the bug a reviewer caught. Treating those as training data is more valuable than any hand-coded rule.

  **This is the v1 thin slice:**

  - `external_review_findings` schema + indexes on `(file_path)` and `(pr_repo, pr_number)`, idempotent on `(pr_repo, pr_number, source_id)`.
  - `ingestComments` / `ingestPrReviews` / `insertFinding` / `queryFindings` / `getTopCategoriesByFile` in `@mainahq/core`.
  - Deterministic keyword categoriser (no LLM in the hot path — `other` when nothing matches).
  - `maina feedback ingest [--repo <slug>] [--pr <n>] [--since <days>] [--reviewer <login>] [--json]`.
  - `maina stats` surfaces a "Top external-review categories" section once the table has data.
  - 20 new tests covering categorisation, dedupe, allow-list filtering, DB round-trip, and aggregation.

  **Out of scope (v2):**

  - The RL closure (`maina commit` consults the DB during verify and warns on touched files with prior findings)
  - Per-project policy training (`maina feedback train`)
  - Slop ruleset evolution from accumulated findings
  - LLM-backed reclassification of the `other` bucket
  - Cloud sync of findings

  Storage is **local only** today.

## 1.4.3

### Patch Changes

- [`40de5da`](https://github.com/mainahq/maina/commit/40de5daca11d43e2186a03bd47fc4ab56b0386ab) - fix(mcp): prefer installed maina binary over bunx (avoids cold-start cache races)

  `maina mcp add` now writes the **direct path to the installed `maina` binary** when one is on PATH (e.g. `/Users/x/.bun/bin/maina --mcp`), falling back to `bunx`/`npx` only when the global install is absent.

  **Why:** real Cursor MCP logs against the v1.4.2 entry showed:

  ```
  [error] Resolved, downloaded and extracted [24]
  [error] Unexpected: failed copying files from cache to destination for package drizzle-orm
  [warning] Connection failed: MCP error -32000: Connection closed
  ```

  The previous default — `bunx @mainahq/cli` on every spawn — re-resolved the package each time Cursor (re)connected. Concurrent connection attempts during editor restart raced on `~/.bun/install/cache` and one would error mid-extraction, killing the spawned process before it could complete the MCP handshake. Going through the installed binary path skips the package manager entirely: zero downloads, zero cache, zero race.

  **Fallback chain (each tier resolves to absolute path via `Bun.which`):**

  1. **`maina` binary** — preferred. No package manager spawn.
  2. **`bunx @mainahq/cli@<version> --mcp`** — version-pinned so the bunx cache hits reliably across spawns even on cold start.
  3. **`npx @mainahq/cli@<version> --mcp`** — universally available fallback.
  4. Bare `npx` last-resort fallback so the entry stays syntactically valid on machines without Bun or Node.

  When `mcp add` falls back to a package-manager invocation (no global install present), the CLI prints a one-line tip pointing at `bun install -g @mainahq/cli` so users can opt into the fastest path.

  5 new launcher tests lock in the priority order and the absolute-path contract. All existing apply tests continue to pass under the version-pinned shape.

## 1.4.2

### Patch Changes

- [`19b5119`](https://github.com/mainahq/maina/commit/19b511924e5aaf3ee9c5782a7897b045c1cf5311) - fix(mcp): write absolute launcher path so Cursor / Zed can spawn it

  `maina mcp add` now writes the **resolved absolute path** of `bunx` / `npx` (e.g. `/opt/homebrew/bin/bunx`) into client configs, instead of the bare binary name.

  **Why:** GUI-launched AI clients on macOS (Cursor, Zed, Claude Code app) inherit a stripped PATH that does NOT include `/opt/homebrew/bin` or `~/.bun/bin`. A bare `command: "bunx"` therefore fails with `Connection failed: spawn bunx ENOENT` — even though the binary is installed for the user. Surfaced from real Cursor logs against an entry written by v1.4.1.

  The detector now probes both `bunx` and `npx` via `Bun.which`, prefers the absolute `bunx` path when available, falls back to absolute `npx`, and only emits a bare name as a last-resort fallback when neither resolves on the install machine.

  Five new launcher tests lock in the absolute-path contract and the prefer-bunx-over-npx priority. Existing apply tests still pin to the bare `npx` fallback for snapshot stability.

  This is a strict bug fix on top of v1.4.1 — same `maina mcp add` interface, just produces working entries on real machines.

## 1.4.1

### Patch Changes

- [`a6f425c`](https://github.com/mainahq/maina/commit/a6f425c6fc9a70135dfef76b0c4f44ca863cb756) - fix(mcp): auto-prefer `bunx` over `npx` when Bun is installed

  `maina mcp add` now detects whether [Bun](https://bun.sh) is on the user's PATH at install time and writes `bunx @mainahq/cli --mcp` (5-10× faster startup) when it is, falling back to `npx @mainahq/cli --mcp` (universally available via npm) otherwise.

  Surfaced from real-world dogfooding: a developer's existing entries used `bunx` (faster on their machine), and the v1.4.0 hard-coded `npx` would have regressed their config. Detection at install time fixes this without forcing a launcher choice on users who don't have Bun.

  Implementation:

  - New `packages/core/src/mcp/launcher.ts` with `detectLauncher({ which?, noCache? })` — single-shot `which("bunx")` probe with cache and a test-injectable lookup.
  - `entry.ts` and every client's `buildEntry` (including the wrapper shapes for Continue and Zed) now call the detector.
  - Existing apply tests pin the launcher to `npx` in `beforeEach` so assertions stay stable across CI (no Bun) and developer machines (has Bun). 6 new launcher tests cover detection, fallback, caching, and reset.

## 1.4.0

### Minor Changes

- [`1b3741c`](https://github.com/mainahq/maina/commit/1b3741c78b96795077b446a65751f47fab24cfbf) - feat(cli): `maina mcp add/remove/list` across 8 AI clients

  Adds three new top-level commands inspired by `npx @posthog/wizard mcp add`:

  - `maina mcp add` — install the maina MCP server in every detected client's global config
  - `maina mcp remove` — strip the maina entry from every client
  - `maina mcp list` — show install status per client

  Supported clients: **Claude Code, Cursor, Windsurf, Cline, OpenAI Codex CLI, Continue.dev, Gemini CLI, Zed**. Each client's config — JSON for seven of them, TOML for Codex — is parsed, mutated only at the maina entry, and atomically rewritten so all other MCP servers and unrelated config keys are preserved.

  Flags (all subcommands): `--client <list>` (comma-separated; default: auto-detect), `--scope global|project|both` (default: `global`), `--dry-run`, `--json`.

  This is the cross-project counterpart to the setup wizard's per-project install — `maina setup` continues to write `.mcp.json` and `.claude/settings.json` for the current repo, while `maina mcp add` reaches every project at once.

  The Continue.dev integration uses the legacy `~/.continue/config.json#experimental.modelContextProtocolServers` shape; the newer per-server YAML files at `~/.continue/.continue/mcpServers/*.yaml` will land when YAML support is added (tracked as a follow-up).

## 1.3.0

### Minor Changes

- [`4fcf247`](https://github.com/mainahq/maina/commit/4fcf2479cf316403126a13668ee7f1ba1c18de64) - feat(cli): zero-friction setup wizard

  Adds `maina setup`, a one-command onboarding wizard that detects your stack,
  tailors a constitution via host-delegated or cloud AI (anonymous, no API key),
  scaffolds 5 agent instruction files with non-destructive managed regions,
  seeds the codebase wiki, and runs verify to surface a real finding inline —
  all in under 60 seconds.

  - `--ci` mode emits per-phase JSON for automation
  - `--update` re-tailors constitution + agent files for the current stack
  - `--reset` backs up `.maina/` and starts fresh
  - `--agents <list>` scopes which agent files are written
  - `maina configure` is now a deprecated alias for `setup --update` (removed in v1.5)

  Docs: new `getting-started.mdx` features the wizard as the primary CTA. The
  previous `quickstart` page redirects to `/getting-started`. `full-setup` is
  demoted under "Advanced" as the long-form reference. Landing-page hero and
  root `README.md` now lead with `bunx @mainahq/cli@latest setup`.

## 1.2.1

### Patch Changes

- [`b9c7c2e`](https://github.com/mainahq/maina/commit/b9c7c2e18faa4e08804b780ff7fcd242a4d0873c) - fix(core): `maina ticket` warns and skips missing labels instead of aborting ([#170](https://github.com/mainahq/maina/issues/170))

  Previously, inferred labels that didn't exist on the target repo would abort `gh issue create` one at a time, forcing users into whack-a-mole. `createTicket` now pre-fetches the repo's labels via `gh label list`, drops any that don't exist, and files the issue with the remainder. Skipped labels are surfaced via `skippedLabels` on the result and the CLI prints a `log.warning`. Pass `--strict-labels` to restore the old abort-on-missing behavior.

## 1.2.0

### Minor Changes

- v1.2.0 — 50 issues shipped across 6 milestones:

  **Init & Wiki fixes:**

  - CI workflow uses actual package.json script names and `maina verify`
  - Constitution architecture enriched for monorepos (workspace layout, package names)
  - Wiki reads descriptions from package.json, modules use meaningful names (not cluster-N)
  - MCP getContext output capped at 50K chars to prevent token limit errors
  - MCP responses use `{ data, error, meta }` envelope
  - Builtin secret checker skips test files and test fixture values

  **Onboarding:**

  - New /quickstart page (3 commands, under 60 seconds)
  - MCP install badges for Claude Code, Cursor, Windsurf on hero
  - Build-time stats generator (single source of truth for docs numbers)
  - 5 cookbook pages (CI verify, Claude Code, CodeRabbit, constitution check, Playwright MCP)
  - 4 blog posts (no SDK, no Passmark, no custom search, wiki-is-a-view)

  **Constitution rebuild (derived, not authored):**

  - Import adapters for existing rule files (CLAUDE.md, AGENTS.md, .cursorrules, etc.)
  - Git-log + CI analyzer (commit conventions, hot paths, CI workflows, CODEOWNERS)
  - Lint-config + manifest parsers (biome, eslint, tsconfig, editorconfig, prettier, package.json)
  - Pattern sampler (async style, function style, import style, error handling)
  - Glob-scoped constitution rules via constitution.d/\*.md
  - Interview gap-filler with rejected rules persistence

  **PR comment v2:**

  - Sticky root-comment writer (find-or-create via marker, race-safe)
  - GitHub Checks API integration (success/failure/neutral, annotations, merge gating)
  - Slash command parser (/maina retry, explain, approve)

  **Error reporting & telemetry:**

  - PII and code-content scrubbing library (paths, secrets, emails, IPs, env values)
  - Error ID generation (deterministic 6-char IDs, CLI + MCP surfaces)
  - OSS error reporting (opt-in, consent-gated, PostHog-ready)
  - Cloud error reporting (opt-out, account-linked, user_id/org_id/plan_tier)
  - Usage telemetry (separate consent, anonymous events)

  **MCP & Wiki:**

  - Progressive tool disclosure (list_tools meta-tool, 14 total tools)
  - DeepWiki-compatible MCP server (ask_question, read_wiki_structure, read_wiki_contents)
  - Symbol page templates with Mermaid call graphs + LLM prose
  - SCIP TypeScript ingest (subprocess runner, JSON parser, monorepo tsconfig discovery)
  - Wiki repositioned as "a view of the Context engine"

  **CI & Infra:**

  - Source map generation + release artifact upload
  - Dep bumps (biome 2.4.12, bun-types 1.3.12, knip 6.4.1, lefthook 2.1.6, vite 8.0.8)

  **ADRs:** 17 architecture decision records (0013-0029)

## 1.1.5

### Patch Changes

- [#84](https://github.com/mainahq/maina/pull/84) [`4ba53e6`](https://github.com/mainahq/maina/commit/4ba53e64e688ea1e6e53149211d9b285bfcfe126) - Fix init, wiki, and MCP issues:

  - fix(core): CI workflow template uses actual package.json script names instead of hardcoded `bun run check` ([#79](https://github.com/mainahq/maina/issues/79))
  - feat(core): CI workflow uses `maina verify` with cloud and fallback options ([#82](https://github.com/mainahq/maina/issues/82))
  - feat(core): constitution architecture section includes workspace layout, package names, and project description for monorepos ([#83](https://github.com/mainahq/maina/issues/83))
  - fix(core): wiki architecture article reads descriptions from package.json with README fallback instead of hardcoded dictionary ([#81](https://github.com/mainahq/maina/issues/81))
  - fix(core): wiki module articles use meaningful names derived from file paths instead of generic cluster-N ([#80](https://github.com/mainahq/maina/issues/80))
  - fix(mcp): cap getContext output at 50K characters and use focused budget to prevent MCP token limit errors

## 1.1.3

### Patch Changes

- [`f94987f`](https://github.com/mainahq/maina/commit/f94987f6bbc490c37f64f8dc66240319e63ffcb6) - Fix MCP server inside Claude Code: suppress all delegation output in MCP server mode via MAINA_MCP_SERVER env flag. Prevents stderr pollution that breaks MCP JSON-RPC communication.

## 1.1.2

### Patch Changes

- [`10649d3`](https://github.com/mainahq/maina/commit/10649d3733a38a1530ff3a2eb09a6123455fe84d) - Post-release fixes: Orama search, wiki-aware commands, 12-tool support, install script, delegation output suppression, cloud sync fix, non-interactive mode.

## 1.1.1

### Patch Changes

- [#73](https://github.com/mainahq/maina/pull/73) [`331c58d`](https://github.com/mainahq/maina/commit/331c58d6287658934d8b434dffa5fab88a6db06e) - Post-release fixes: MCP stdout fix, 12-tool support, install script, CI test fixes, docs updates.

## 1.1.0

### Minor Changes

- [`95e8d0b`](https://github.com/mainahq/maina/commit/95e8d0b47a94e3e9a4775b00afbb114c9a6740ae) - Connect MCP tool results to cache and feedback systems (round-trip flywheel). Every MCP tool call now feeds into cache for instant replay, feedback for prompt evolution, and stats for dashboard tracking. Adds implicit accept/reject signals from commit success and tool re-runs.

- [`3ae23de`](https://github.com/mainahq/maina/commit/3ae23de520dcfe6c75b5ffbe70d11af87c40ec99) - Wiki: Codebase Knowledge Compiler (v1.2.0)

  Adds a persistent, compounding knowledge layer that compiles code, plans, specs, ADRs, and workflow traces into interlinked wiki articles.

  **New Commands:** `wiki init`, `wiki compile`, `wiki query`, `wiki status`, `wiki lint`, `wiki ingest`, `setup`

  **New MCP Tools:** `wikiQuery`, `wikiStatus` (10 total)

  **Core Features:**

  - Knowledge graph with 11 edge types, Louvain community detection, PageRank scoring
  - Template-based + optional LLM compilation (`--ai` flag)
  - Context Engine Layer 5 (12% token budget) — wiki loaded automatically into every AI call
  - 9 wiki lint checks including spec drift, decision violations, missing rationale, contradictions
  - RL signals: Ebbinghaus decay with type-specific half-lives, prompt effectiveness tracking
  - Post-commit incremental compilation hook
  - Workflow wiki_refs tracking

  **Integration:**

  - `doctor` shows wiki health + MCP configuration status
  - `pr` includes wiki coverage delta
  - `stats` shows wiki metrics
  - `explain` draws from wiki with `--save` support
  - `learn` shows wiki effectiveness report
  - Verify pipeline includes wiki-lint (12+ tools)

  **Onboarding Fixes:**

  - Fixed MCP stdout corruption (delegation → stderr)
  - `.mcp.json` uses `bunx`/`npx` instead of bare `maina`
  - Auto-generates `.claude/settings.json` for Claude Code MCP discovery
  - Updated CLAUDE.md, AGENTS.md, GEMINI.md, .cursorrules with all 38+ commands
  - New `maina setup` guided onboarding with environment detection

## 1.0.3

### Patch Changes

- Graceful AI failure messages, built-in verify checks (7 checks without external linters), merge maina sections into existing agent files, and AI status in maina doctor.

## 1.0.2

### Patch Changes

- Enrich constitution generation with project context: package.json scripts, build tool, monorepo detection, conventions (commitlint, strict TS, CI, Docker, git hooks), and verification commands.

## 1.0.1

### Patch Changes

- [`f96460e`](https://github.com/mainahq/maina/commit/f96460ecf95ca9ac84038c0713d65604956e82a2) - AI-driven interactive init with API key setup, project-aware tool detection, MCP/agent file generation, landing page light mode, and Mermaid workflow diagrams.

## 1.0.0

### Major Changes

- v1.0.0: Production release. Org migration to mainahq, community infrastructure (CONTRIBUTING.md, issue templates, CODEOWNERS), brainstorm --no-interactive fix, Show HN launch.

## 0.7.0

### Minor Changes

- v0.7.0: RL flywheel — daily audit workflow, cloud feedback endpoints, `maina learn --cloud`, feedback sync module. Adds `postFeedbackBatch` and `getFeedbackImprovements` to CloudClient.

## 0.6.0

### Minor Changes

- [#53](https://github.com/mainahq/maina/pull/53) [`af6294a`](https://github.com/mainahq/maina/commit/af6294a394d35cac71853787028457b1858e01e9) - v0.6.0 cloud verification

  - Cloud verification via `--cloud` flag for offloading verify runs
  - Shared type exports between CLI and core packages
  - Cloud client methods: submitVerify, getVerifyStatus, getVerifyResult
  - Default cloud URL updated to api.mainahq.com
  - Fixed snake_case API response mapping to camelCase types

## 0.5.0

### Minor Changes

- [`c978eff`](https://github.com/mainahq/maina/commit/c978eff517e566a02bb27aa2190f8bceb77bfa7e) - v0.5.0 release

  - Built-in typecheck, consistency check, 0-tools warning, Biome auto-config
  - --json flag on all commands, exit codes, GitHub Action
  - PHP support, per-file language detection, ZAP DAST, Lighthouse
  - Cloud API client, OAuth device flow, team sync, cross-repo ticketing
  - Post-workflow RL trace analysis, --auto flags

## 0.4.0

### Minor Changes

- v0.5.0 — Cloud client, built-in verify, PHP, ZAP, Lighthouse, --json, GitHub Action

  **v0.3.x Hardening:**

  - Built-in typecheck (tsc --noEmit) and cross-function consistency check in verify
  - 0-tools warning, Biome auto-config in maina init
  - --auto flags for maina spec and maina design
  - Post-workflow RL trace analysis

  **v0.4.0 Polish + CI:**

  - --json flag on all commands with exit codes (0/1/2/3)
  - mainahq/verify-action GitHub Action
  - PHP language profile (PHPStan, Psalm)
  - Per-file language detection for polyglot repos
  - ZAP DAST and Lighthouse integration

  **v0.5.0 Cloud Client:**

  - Cloud API client with auth, retries, Result<T, E>
  - maina login/logout (GitHub OAuth device flow)
  - maina sync push/pull (team prompt sync)
  - maina team (team management)
  - Cross-repo ticketing with maina ticket --repo

## 0.3.0

### Minor Changes

- [`e5a82ae`](https://github.com/mainahq/maina/commit/e5a82aedb0fb61d95758d5465c424a8cff3e9e8e) - v0.3.0 — AI delegation, brainstorm command, enterprise languages.

  - Structured AI delegation protocol (`---MAINA_AI_REQUEST---`) for Claude Code, Codex, OpenCode
  - `maina brainstorm` — interactive idea exploration that generates structured GitHub issues
  - C#/.NET support — dotnet format, .sln/.csproj detection
  - Java/Kotlin support — Checkstyle, pom.xml/build.gradle detection
  - 6 languages, 16 tools, 25 commands, 1017+ tests

## 0.2.0

### Minor Changes

- [`59fcf84`](https://github.com/mainahq/maina/commit/59fcf844638af24ef25e849712397ff5b4b69095) - Initial release of Maina — verification-first developer OS.

  - 24 CLI commands, 8 MCP tools, 5 cross-platform skills
  - 12-tool verify pipeline (Biome, Semgrep, Trivy, Secretlint, SonarQube, Stryker, diff-cover, AI review, slop detection, visual regression)
  - Multi-language support: TypeScript, Python, Go, Rust
  - Context Engine: 4-layer retrieval with PageRank relevance
  - Prompt Engine: constitution + A/B testing + feedback-driven evolution
  - Workflow context forwarding between lifecycle steps
  - Background RL feedback with post-workflow self-improvement loop
  - Visual verification with Playwright screenshots
  - Unified host delegation for Claude Code, Codex, OpenCode
  - Verification proof artifacts in PR body
  - 990 tests
