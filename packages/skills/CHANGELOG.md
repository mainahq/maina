# @mainahq/skills

## 2.0.0-next.2

## 2.0.0-next.1

## 2.0.0-next.0

### Major Changes

- 7991f58: Skills follow the Agent Skills spec and are rewritten around the v1 flows: `gate`, `verify`, `spec`, `triage` and `graph`. Each `SKILL.md` has only the spec's front matter fields (`name` matching its folder, a `description` of at most 1024 characters that says what the skill does and when to use it, `license`, `compatibility`, `metadata`); `triggers` is gone. Breaking: the 1.x skills (`onboarding`, `verification-workflow`, `code-review`, `tdd`, `plan-writing`, `context-generation`, `wiki-workflow`, `cloud-workflow`) are removed. Skills now ship only through the maina plugins and `.agents/skills`: `maina setup` copies them into `.agents/skills/<name>/SKILL.md` instead of `.maina/skills/`, and never overwrites a skill of the same name that maina did not write (one without `metadata.author: mainahq`), warning instead.

### Patch Changes

- e8574a6: The packaged skills now match what the tools do.

  - **gate:** an ask is approved at the host's prompt, not by saying yes in chat. The skill says when a blocked call stays blocked, what the user can run instead, and uses reversible alternatives such as `git stash` in its example.
  - **triage:** a `review_triage` pass means its pattern checks found nothing. The skill now has the agent review the diff itself in two stages and confirm each finding with a trace or a test, and no longer teaches `decide` questions that return `unsupported`.
  - **spec:** `maina plan` and `maina spec` are run with `--no-interactive`, and the generated stubs are placeholders to replace with real tests.
  - **verify:** a run status of `skipped` is not a pass, tests are not weakened to get one, and the agent stops after two failed fixes.

- eaebcd7: One idempotent onboarding flow (FR-INS-4, FR-INS-5). `maina setup` now plans its writes with a pure `planOnboarding(facts, options)` that returns `create`, `merge-region` and `merge-json-key` operations (there is no overwrite), and `applyOps` carries them out through a filesystem port. Re-running setup changes nothing. User files are never overwritten: maina edits only its `<!-- maina-managed -->` region or its `mcpServers.maina` JSON key, backs up the original to `.maina/backups/` before the first edit, and skips (rather than replaces) malformed JSON or containers of the wrong type. An existing `.maina/constitution.md` is kept as-is; `--reset` backs up `.maina/` to regenerate it. Setup now also merges `mcpServers.maina` into `.mcp.json`. `maina init` is a deprecated alias of `maina setup`. The retired agent files (`.clinerules`, `.roo/*`, `.continue/*`, `.amazonq/mcp.json`, `.aider.conf.yml`, `.cursorrules`, `.windsurfrules`, `CONVENTIONS.md`, `GEMINI.md`) are written only with `--legacy-agents`. The CI workflow and `biome.json` that 1.x `init` wrote are no longer generated. New `--plugin` flag: non-interactive mode for host plugins that writes only `.maina/` and managed regions of files that already exist.
- 024d109: Host config merging with correct targets (FR-INS-4, FR-INS-6; fixes P1, P8). Every host config location now comes from one table, `targetsFor(host, scope)`: Claude Code is `<repo>/.mcp.json` (project) and `~/.claude.json` (global), never `settings.json`; Codex honours `$CODEX_HOME`. `maina mcp add` merges maina's entry with a pure `mergeEntry` that keeps every other key (hooks, permissions, other servers) in the file's own layout, edits Codex's TOML as text so comments survive, fails closed on files it cannot parse, and backs the original up once under `.maina/backups/`. `maina mcp remove` plans `uninstall(host, scope)`: it restores the pre-maina bytes exactly when nothing else changed, deletes a file maina created, and otherwise removes only maina's entry. Symlinked configs are written through, not replaced. `maina setup` no longer writes `.claude/settings.json`, and registers maina in the global config of installed hosts that have no project file (Codex, Windsurf, Zed, …). `maina doctor` checks the same targets. `install.sh` is now a thin wrapper: it installs the package and runs `maina setup` (or `maina mcp add` outside a repo), and writes no config itself.
- 01c51c4: Agent files, skills and docs now name the v1 MCP tools (#465). `maina setup` renders the tool list in CLAUDE.md, `.cursor/rules/maina.mdc`, `.github/copilot-instructions.md` and `.windsurf/rules/maina.md` from the MCP catalog instead of hand-typing it, so they no longer tell agents to call the retired 1.x tools (`getContext`, `reviewCode`, `checkSlop`, `getConventions`, `explainModule`, `suggestTests`, `analyzeFeature`, `wikiQuery`, `wikiStatus`). The skills point at `context`, `review_triage`, `spec_check`, `verify` and the allow-listed DeepWiki tools. `@mainahq/mcp` adds a dependency-free `@mainahq/mcp/catalog` entry that exports the tool names, one line of guidance per tool (`TOOL_USAGE`), `RETIRED_TOOLS`, `renderToolList` and `findRetiredTools`. In this repo, markdown tool lists sit between `maina:mcp-tools` markers: `bun run docs:tools` renders them, and `bun run docs:check` fails on a stale list or a retired tool name.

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

## 1.3.0

### Patch Changes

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

## 1.1.2

### Patch Changes

- [`10649d3`](https://github.com/mainahq/maina/commit/10649d3733a38a1530ff3a2eb09a6123455fe84d) - Post-release fixes: Orama search, wiki-aware commands, 12-tool support, install script, delegation output suppression, cloud sync fix, non-interactive mode.

## 1.1.1

### Patch Changes

- [#73](https://github.com/mainahq/maina/pull/73) [`331c58d`](https://github.com/mainahq/maina/commit/331c58d6287658934d8b434dffa5fab88a6db06e) - Post-release fixes: MCP stdout fix, 12-tool support, install script, CI test fixes, docs updates.

## 1.1.0

### Minor Changes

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

## 1.0.1

### Patch Changes

- [`f96460e`](https://github.com/mainahq/maina/commit/f96460ecf95ca9ac84038c0713d65604956e82a2) - AI-driven interactive init with API key setup, project-aware tool detection, MCP/agent file generation, landing page light mode, and Mermaid workflow diagrams.

## 1.0.0

### Major Changes

- v1.0.0: Production release. Org migration to mainahq, community infrastructure (CONTRIBUTING.md, issue templates, CODEOWNERS), brainstorm --no-interactive fix, Show HN launch.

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
