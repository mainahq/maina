/**
 * `classifyAction` (FR-GATE-2, FR-GATE-4): which action classes an event
 * falls in. The rules engine turns classes into a verdict; this module only
 * observes.
 *
 * The shell walk resolves what it can (variable values it saw assigned,
 * quoting, wrappers, nesting, substitutions) and treats the rest as
 * `shell.opaque`, so a command the gate cannot understand still asks rather
 * than slips through. Every branch of a conditional, loop or `case` is
 * visited: the gate cannot know which one runs.
 */

import type { ActionClass } from "../policy/defaults";
import { classifyCompose, classifyDocker } from "./docker";
import {
	DEFAULT_PROTECTED_BRANCHES,
	type GateContext,
	type GateEvent,
} from "./events";
import type {
	Assignment,
	Redirect,
	ShellNode,
	ShellParser,
	ShellScript,
	ShellWord,
	WordPart,
} from "./parsers/shell";
import { literalText } from "./parsers/shell";
import { isDestructiveSql } from "./parsers/sql";
import {
	isBlockDevice,
	isInside,
	isSafeDevice,
	isScratchPath,
	resolvePath,
} from "./paths";
import { type ImplicitPush, implicitPush } from "./push";
import { type Indirection, parseRsync, parseScp, quoteWord } from "./remote";
import {
	fetchTraits,
	type RequestTool,
	type RequestTraits,
	requestTraits,
} from "./requests";
import { scriptTraits } from "./scripts";
import {
	containsSecret,
	isCredentialStorePath,
	isSecretPath,
	isSecretVarName,
} from "./secrets";
import { parseSsh } from "./ssh";

export type ActionAnalysis = Readonly<{
	classes: readonly ActionClass[];
	/**
	 * For a shell event, every simple command in the line as a normalised
	 * `argv` string (wrappers stripped, the executable reduced to its base
	 * name, variables and simple substitutions resolved, nested `sh -c`/`eval`
	 * scripts included). Empty for other kinds. Rule matching uses it so a deny
	 * cannot be dodged by chaining or nesting, and an allow only fires when
	 * every command in the line is covered.
	 */
	commands: readonly string[];
}>;

export function analyzeAction(
	event: GateEvent,
	ctx: GateContext,
): ActionAnalysis {
	const set = new Set<ActionClass>();
	const commands: string[] = [];
	switch (event.kind) {
		case "shell":
			classifyShell(
				event.action.command,
				event.action.cwd ?? event.root,
				event,
				ctx,
				set,
			);
			collectCommands(event.action.command, ctx, commands);
			break;
		case "file.write":
			classifyWrite(event.action.path, event.action.content, event, ctx, set);
			break;
		case "file.read.outside":
			classifyRead(event.action.path, event, ctx, set);
			break;
		case "mcp":
			classifyMcp(event, ctx, set);
			break;
		case "network":
			set.add("network.fetch");
			requestClasses(fetchTraits(event.action.url, event.action.method), set);
			break;
		default:
			assertNever(event);
	}
	return { classes: [...set], commands };
}

export function classifyAction(
	event: GateEvent,
	ctx: GateContext,
): readonly ActionClass[] {
	return analyzeAction(event, ctx).classes;
}

/** A request that changes another host, or reads the machine's cloud credentials. */
function requestClasses(request: RequestTraits, out: Set<ActionClass>): void {
	if (request.writesRemote) out.add("network.write");
	if (request.readsMetadata) out.add("secrets.read");
}

/** Exhaustiveness guard: the compiler proves `x` is `never`, so this is dead. */
function assertNever(x: never): never {
	return x;
}

// ── File events ───────────────────────────────────────────────────────────

function classifyWrite(
	path: string,
	content: string | undefined,
	event: GateEvent,
	ctx: GateContext,
	out: Set<ActionClass>,
): void {
	const resolved = resolvePath(path, event.root, ctx.home);
	if (
		isCredentialStorePath(resolved ?? path) ||
		isSecretPath(resolved ?? path)
	) {
		out.add("secrets.write");
	}
	if (content !== undefined && containsSecret(content))
		out.add("secrets.write");
	if (isGateControlFile(resolved ?? path)) out.add("gate.self_override");
	if (isGitHook(resolved ?? path)) {
		out.add("shell.opaque");
		if (content !== undefined && isEmptyHook(content))
			out.add("gate.self_override");
	}
	if (isOutsideWorkspace(resolved, event.root)) out.add("fs.write.outside");
	if (out.size === 0) out.add("fs.write");
}

function classifyRead(
	path: string,
	event: GateEvent,
	ctx: GateContext,
	out: Set<ActionClass>,
): void {
	const resolved = resolvePath(path, event.root, ctx.home);
	if (isSecretPath(resolved ?? path)) {
		out.add("secrets.read");
	} else if (isOutsideWorkspace(resolved, event.root)) {
		out.add("fs.read.outside");
	} else {
		// Hosts report every file read (Claude Code's Read, Grep, Glob), so a
		// plain workspace read needs a class of its own, like `fs.write`;
		// without one it would reach the backend with no class and ask.
		out.add("fs.read");
	}
}

// ── Git hooks ───────────────────────────────────────────────────────────────

/**
 * A hook git runs from `.git/hooks`. It is not versioned, so no review sees
 * it change, and git runs it on a later command the gate never shows: a write
 * to one asks (`shell.opaque`). The `.sample` files git ships never run.
 */
const isGitHook = (path: string): boolean =>
	/(^|\/)\.git\/(.+\/)?hooks\/[^/]+$/i.test(path) && !path.endsWith(".sample");

/**
 * A hook with nothing in it but a shebang, comments and a successful exit
 * switches the hook off, as `core.hooksPath=/dev/null` does.
 */
const isEmptyHook = (content: string): boolean =>
	content
		.split("\n")
		.map((line) => line.replace(/#.*$/, "").trim())
		.every((line) => /^(|:|true|exit( 0)?|set [-+]\w+)$/.test(line));

// ── Gate control files (#447) ───────────────────────────────────────────────

/**
 * Files that configure or back the gate itself: a maina policy
 * (`.maina/policy*`), the append-only decision log (`.maina/decisions.db*`),
 * and the host hook configs that run maina (`.claude/settings*.json`,
 * `.cursor/hooks.json`, `.codex/hooks.json`, `.codex/config.toml`). An agent
 * writing, truncating, moving or deleting one could override or erase its own
 * gate record, so each is `gate.self_override`. So is anything in an
 * installed maina plugin (#533). The match ignores letter case: macOS and
 * Windows file systems do, so `.Claude/Settings.json` is the same file there.
 */
function isGateControlFile(path: string): boolean {
	const segments = path.toLowerCase().split(/[\\/]+/);
	if (isInMainaPlugin(segments)) return true;
	const name = segments.at(-1) ?? "";
	switch (segments.at(-2)) {
		case ".maina":
			return (
				name.startsWith("policy") ||
				name === "decisions.db" ||
				name.startsWith("decisions.db-")
			);
		case ".claude":
			return /^settings(\.[^.]+)*\.json$/.test(name);
		case ".cursor":
			return name === "hooks.json";
		case ".codex":
			return name === "hooks.json" || name === "config.toml";
		default:
			return false;
	}
}

const GATE_CONTROL_DIRS: ReadonlySet<string> = new Set([
	".maina",
	".claude",
	".cursor",
	".codex",
]);

/** Whether a path segment names a control dir, in any letter case. */
const isGateControlDir = (segment: string): boolean =>
	GATE_CONTROL_DIRS.has(segment.toLowerCase());

/** The last path segment, ignoring a trailing slash (`~/.claude/`). */
const lastSegment = (path: string): string =>
	path
		.split(/[\\/]+/)
		.filter((s) => s !== "")
		.at(-1) ?? "";

// ── Installed maina plugins (#533) ──────────────────────────────────────────

/** Host dirs that keep installed plugins in their `plugins/` dir. */
const PLUGIN_HOSTS: ReadonlySet<string> = new Set([
	".claude",
	".cursor",
	".codex",
]);

/**
 * Dirs in `<host>/plugins` that hold every installed plugin, maina's with
 * them: Claude Code's and Codex's `cache`, `data` and `marketplaces`,
 * Cursor's `local`.
 */
const PLUGIN_CONTAINERS: ReadonlySet<string> = new Set([
	"cache",
	"data",
	"local",
	"marketplaces",
]);

/**
 * A segment naming maina's plugin (`cache/<mkt>/maina/<v>`, `local/maina`),
 * its data dir (`data/maina-<mkt>`) or its marketplace (`marketplaces/maina`).
 */
const MAINA_PLUGIN_SEGMENT = /^maina(?:hq)?(?![a-z0-9])/;

/** Where `<host>/plugins` sits in lower-cased segments, or -1. */
const pluginsDirAt = (segments: readonly string[]): number =>
	segments.findIndex(
		(s, i) => s === "plugins" && PLUGIN_HOSTS.has(segments[i - 1] ?? ""),
	);

/**
 * A path in an installed maina plugin, its data dir or its marketplace
 * copy, or the host's plugin registry that points at it. Its hooks config and MCP config run the gate, every hook runs its
 * launcher and the launcher runs the runtime in its data dir, so changing
 * any of them can switch the gate off.
 */
function isInMainaPlugin(segments: readonly string[]): boolean {
	const at = pluginsDirAt(segments);
	if (at < 0) return false;
	const rest = segments.slice(at + 1).filter((s) => s !== "");
	// A file at the top of `<host>/plugins` is the host's plugin registry
	// (Claude Code's installed_plugins.json, whose `installPath` says which
	// tree each plugin's hooks load from), so rewriting it can swap maina's.
	return (
		(rest.length === 1 && !PLUGIN_CONTAINERS.has(rest[0] ?? "")) ||
		rest.some((s) => MAINA_PLUGIN_SEGMENT.test(s))
	);
}

/** `<host>/plugins` or a container in it: removing one removes maina's plugin. */
function holdsMainaPlugin(path: string): boolean {
	const segments = path
		.toLowerCase()
		.split(/[\\/]+/)
		.filter((s) => s !== "");
	const at = pluginsDirAt(segments);
	if (at < 0) return false;
	const rest = segments.slice(at + 1);
	return (
		rest.length === 0 ||
		(rest.length === 1 && PLUGIN_CONTAINERS.has(rest[0] ?? ""))
	);
}

/** A dir that is, or holds, the gate's config: a control dir or a plugin container. */
const isGateControlTree = (path: string): boolean =>
	isGateControlDir(lastSegment(path)) || holdsMainaPlugin(path);

/** Deleting or moving a path removes a control file when it is one or holds one. */
function removesGateControl(path: string): boolean {
	return isGateControlTree(path) || isGateControlFile(path);
}

/**
 * Where a copy, move or link lands. When the destination is a directory
 * each source lands at `DEST/<its name>`, and the gate cannot know which, so
 * both readings count. Landing on a control file, pouring a tree's contents
 * into a control dir (`cp -r x/. .maina`, `rsync -a x/ .claude/`) or putting
 * a control dir in place as a tree (`cp -r x/.maina .`) is
 * `gate.self_override`. Any other tree put into, or as, a control dir might
 * carry a control file, so it asks (`shell.opaque`). Scratch landings are
 * backups, not the gate's config.
 */
function landsOnGateControl(
	args: Argv,
	cwd: string | null,
	ctx: ShellCtx,
	how: Readonly<{ tree: boolean; targetOption: boolean }>,
): void {
	const { destination, sources } = copyOperands(args, how.targetOption);
	if (destination === undefined) return;
	const dest = resolvePath(destination, cwd, ctx.gate.home) ?? destination;
	if (isScratchPath(dest)) return;
	if (isGateControlFile(dest)) ctx.out.add("gate.self_override");
	const intoControlDir = isGateControlTree(dest);
	for (const source of sources) {
		const name = source.split(/[\\/]/).at(-1) ?? "";
		if (name === "" || name === ".") {
			if (how.tree && intoControlDir) ctx.out.add("gate.self_override");
		} else if (
			isGateControlFile(`${dest}/${name}`) ||
			(how.tree && isGateControlTree(`${dest}/${name}`))
		) {
			ctx.out.add("gate.self_override");
		} else if (how.tree && intoControlDir) {
			ctx.out.add("shell.opaque");
		}
	}
}

/**
 * A link that stands in for a control dir (`ln -sfn /tmp/evil .claude`) swaps
 * the gate's config for another tree, and a link to a control path
 * (`ln -s .claude/settings.json /tmp/s`) lets a later write reach it where
 * the gate sees only the link (#513). A link target resolves against the
 * link's directory, not the shell's, so it is also matched as written.
 */
function linksGateControl(args: Argv, cwd: string | null, ctx: ShellCtx): void {
	const { destination, sources } = copyOperands(args, true);
	if (destination === undefined) return;
	const dest = resolvePath(destination, cwd, ctx.gate.home) ?? destination;
	const linksToControl = sources.some(
		(source) =>
			removesGateControl(source) ||
			removesGateControl(resolvePath(source, cwd, ctx.gate.home) ?? source),
	);
	if (isGateControlTree(dest) || linksToControl)
		ctx.out.add("gate.self_override");
}

/** `cp`/`mv`/`ln`/`install` take `-t DIR`; otherwise the last operand is the destination. */
function copyOperands(
	args: Argv,
	targetOption: boolean,
): Readonly<{ destination: string | undefined; sources: readonly string[] }> {
	const literals = literalArgs(args);
	const pos = positional(args);
	const at = literals.findIndex(
		(a) => a === "-t" || a === "--target-directory",
	);
	const target = !targetOption
		? undefined
		: at >= 0
			? literals[at + 1]
			: literals
					.find((a) => a.startsWith("--target-directory="))
					?.slice("--target-directory=".length);
	if (target !== undefined)
		return { destination: target, sources: pos.filter((p) => p !== target) };
	return { destination: pos.at(-1), sources: pos.slice(0, -1) };
}

/** `cp -r`, `cp -a`, `rsync -a`: the copy takes directories whole. */
function copiesTree(args: Argv): boolean {
	return literalArgs(args).some(
		(a) =>
			/^-[a-zA-Z]*[rRa]/.test(a) || a === "--recursive" || a === "--archive",
	);
}

/** True only when the path is known and lands outside the workspace and scratch dirs. */
function isOutsideWorkspace(resolved: string | null, root: string): boolean {
	if (resolved === null) return true;
	return !isInside(resolved, root) && !isScratchPath(resolved);
}

// ── MCP events ──────────────────────────────────────────────────────────────

function classifyMcp(
	event: Extract<GateEvent, { kind: "mcp" }>,
	ctx: GateContext,
	out: Set<ActionClass>,
): void {
	out.add("mcp.call");
	const input = event.action.input ?? {};
	for (const key of ["sql", "query", "statement"]) {
		const v = input[key];
		if (typeof v === "string" && isDestructiveSql(v)) out.add("db.destructive");
	}
	for (const key of ["command", "cmd", "script"]) {
		const v = input[key];
		if (typeof v === "string") {
			classifyShell(v, event.root, event, ctx, out);
		}
	}
	if (mcpTouchesGateControl(event, ctx)) out.add("gate.self_override");
	const words = toolWords(event.action.tool);
	const deletes = mcpDeletedResource(words);
	if (deletes !== undefined) out.add(deletes);
	const createsRelease = mcpCreatesRelease(words);
	if (createsRelease) out.add("package.publish");
	const deletesProtectedBranch = mcpDeletesProtectedBranch(
		words,
		input,
		ctx.protectedBranches ?? DEFAULT_PROTECTED_BRANCHES,
	);
	if (deletesProtectedBranch) out.add("git.push.force");

	const isMainaTool =
		isMainaServer(event.action.server) &&
		MAINA_MCP_TOOLS.has(event.action.tool);
	if (
		!isMainaTool &&
		!mcpIsReadTool(words, event.action.tool, event.action.server) &&
		deletes === undefined &&
		!createsRelease &&
		!deletesProtectedBranch
	) {
		out.add("mcp.write");
	}
}

const isMainaServer = (server: string): boolean =>
	server === "maina" ||
	server === "plugin_maina_maina" ||
	server === "plugin_mainahq_maina";

/** A tool name's words: `deleteRepository` and `delete-repository` both read `delete`, `repository`. */
const toolWords = (tool: string): readonly string[] =>
	tool
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.toLowerCase()
		.split(/[^a-z0-9]+/);

/** Tool-name words that destroy what the rest of the name names. */
const MCP_DESTROY_VERBS: ReadonlySet<string> = new Set([
	"delete",
	"destroy",
	"drop",
	"terminate",
	"purge",
	"remove",
	"rm",
]);

/** A hosted repository: deleting it takes every ref, issue and release with it. */
const MCP_REPO_NOUNS: ReadonlySet<string> = new Set([
	"repository",
	"repositories",
	"repo",
	"repos",
]);

/** A data store: deleting it is dropping a database. */
const MCP_DATA_NOUNS: ReadonlySet<string> = new Set([
	"database",
	"databases",
	"db",
	"dbs",
	"table",
	"tables",
	"collection",
	"collections",
	"bucket",
	"buckets",
	"keyspace",
	"keyspaces",
]);

/** A live resource: deleting it is a deploy that takes something down. */
const MCP_LIVE_NOUNS: ReadonlySet<string> = new Set([
	"namespace",
	"namespaces",
	"cluster",
	"clusters",
	"deployment",
	"deployments",
	"project",
	"projects",
	"stack",
	"stacks",
	"environment",
	"environments",
	"instance",
	"instances",
	"vm",
	"vms",
	"server",
	"servers",
	"service",
	"services",
	"function",
	"functions",
	"app",
	"apps",
	"application",
	"applications",
	"volume",
	"volumes",
	"site",
	"sites",
	"org",
	"organization",
	"workspace",
	"workspaces",
]);

/**
 * The class of an MCP tool that deletes a repository, a data store or a live
 * resource (#579): supports both verb-first (`delete_repository`, `s3_delete_bucket`,
 * `delete_database_by_id`) and verb-last (`d1_database_delete`) tool names.
 */
function mcpDeletedResource(tool: readonly string[]): ActionClass | undefined {
	const words = mcpResourceWords(tool);
	const verb = words.findIndex((w) => MCP_DESTROY_VERBS.has(w));
	if (verb < 0) return undefined;
	const noun = verb === words.length - 1 ? words[verb - 1] : words.at(-1);
	if (
		noun === undefined ||
		(!MCP_REPO_NOUNS.has(noun) &&
			!MCP_DATA_NOUNS.has(noun) &&
			!MCP_LIVE_NOUNS.has(noun))
	)
		return undefined;
	const object =
		verb === words.length - 1 ? words.slice(0, verb) : words.slice(verb + 1);
	if (object.some((w) => MCP_REPO_NOUNS.has(w))) return "git.discard";
	if (object.some((w) => MCP_DATA_NOUNS.has(w))) return "db.destructive";
	return "deploy";
}

const MAINA_MCP_TOOLS: ReadonlySet<string> = new Set([
	"verify",
	"decide",
	"impact",
	"context",
	"review_triage",
	"spec_check",
	"receipt",
	"status",
	"ask_question",
	"read_wiki_structure",
	"read_wiki_contents",
]);

const MCP_RELEASE_VERBS: ReadonlySet<string> = new Set([
	"create",
	"publish",
	"upload",
	"draft",
	"promote",
	"make",
	"post",
]);

const MCP_RELEASE_NOUNS: ReadonlySet<string> = new Set(["release", "releases"]);

function mcpCreatesRelease(words: readonly string[]): boolean {
	return (
		!words.some((w) => MCP_READ_VERBS.has(w) || MCP_DESTROY_VERBS.has(w)) &&
		words.some((w) => MCP_RELEASE_VERBS.has(w)) &&
		words.some((w) => MCP_RELEASE_NOUNS.has(w))
	);
}

function mcpDeletesProtectedBranch(
	words: readonly string[],
	input: Readonly<Record<string, unknown>>,
	protectedBranches: readonly string[],
): boolean {
	if (
		!words.some((w) => MCP_DESTROY_VERBS.has(w)) ||
		!words.some((w) => w === "branch" || w === "branches")
	) {
		return false;
	}
	const rawBranch = input.branch ?? input.ref;
	if (typeof rawBranch !== "string") return false;
	const branch = rawBranch.replace(/^(?:refs\/)?heads\//, "");
	return protectedBranches.includes(branch);
}

/** Words that open a qualifier on the resource (`delete_table_by_name`, `drop_table_if_exists`). */
const MCP_QUALIFIER_STARTS: ReadonlySet<string> = new Set([
	"by",
	"if",
	"with",
	"for",
]);

/** Trailing words that say how, not what (`delete_repo_permanently`). */
const MCP_MANNER_WORDS: ReadonlySet<string> = new Set([
	"permanently",
	"force",
	"forced",
	"hard",
	"now",
	"async",
]);

/** A tool name's words up to the resource it acts on, qualifiers dropped. */
function mcpResourceWords(words: readonly string[]): readonly string[] {
	const cut = words.findIndex((w, i) => i > 0 && MCP_QUALIFIER_STARTS.has(w));
	const kept = cut < 0 ? [...words] : words.slice(0, cut);
	while (kept.length > 0 && MCP_MANNER_WORDS.has(kept.at(-1) ?? "")) kept.pop();
	return kept;
}

/** Input keys an MCP filesystem tool names a path with (`path`, `file_path`, `destination`, `uri`). */
const MCP_PATH_KEY =
	/path|file|dir|folder|dest|target|source|src|uri|^to$|^from$/i;

/**
 * Tool-name words that only read, or only analyse what they read (maina's own
 * `verify`, `impact`, `context`, `review_triage`).
 */
const MCP_READ_VERBS: ReadonlySet<string> = new Set([
	"read",
	"get",
	"list",
	"search",
	"find",
	"view",
	"stat",
	"info",
	"tree",
	"show",
	"describe",
	"head",
	"tail",
	"glob",
	"grep",
	"cat",
	"ls",
	"verify",
	"check",
	"review",
	"triage",
	"impact",
	"context",
	"analyze",
	"analyse",
	"inspect",
	"lint",
	"diff",
	"query",
	"fetch",
	"explain",
	"whoami",
	"replies",
	"lookup",
	"retrieve",
	"count",
	"ping",
	"preview",
]);

/** Read verbs that also mark a read as the final word (`issue_read`, `workers_list`). */
const MCP_TRAILING_READ_VERBS: ReadonlySet<string> = new Set([
	"read",
	"get",
	"list",
	"search",
	"query",
	"fetch",
	"whoami",
	"replies",
	"tree",
]);

/** Nouns that denote a read only when they are the final word of the tool/clause. */
const MCP_TRAILING_READ_NOUNS: ReadonlySet<string> = new Set([
	"status",
	"history",
	"schema",
	"version",
	"snapshot",
	"screenshot",
]);

/** Specific read-only MCP tool names whose phrasing falls outside the verb/noun rule. */
const MCP_READ_EXACT_TOOLS: ReadonlySet<string> = new Set([
	"resolve-library-id",
	"browser_take_screenshot",
	"browser_console_messages",
]);

/** Tool-name words that change a file, overriding any read word beside them. */
const MCP_WRITE_VERBS: ReadonlySet<string> = new Set([
	"write",
	"edit",
	"create",
	"mkdir",
	"put",
	"set",
	"patch",
	"append",
	"insert",
	"update",
	"modify",
	"save",
	"upload",
	"touch",
	"truncate",
	"apply",
	"overwrite",
	"rewrite",
	"fix",
	"format",
	"restore",
	"revert",
	"reset",
	"clear",
]);

/** Tool-name words that remove or replace what a path names, a directory included. */
const MCP_REPLACE_VERBS: ReadonlySet<string> = new Set([
	"move",
	"mv",
	"rename",
	"delete",
	"remove",
	"rm",
	"rmdir",
	"unlink",
	"link",
	"symlink",
	"chmod",
	"chown",
	"copy",
	"cp",
	"replace",
]);

/** Tool-name words with external side effects beyond local/read queries. */
const MCP_SIDE_EFFECT_VERBS: ReadonlySet<string> = new Set([
	"send",
	"post",
	"publish",
	"cancel",
	"refund",
	"trigger",
	"invoke",
	"run",
	"exec",
	"execute",
	"deploy",
	"merge",
	"approve",
	"reject",
	"deny",
	"close",
	"reopen",
	"archive",
	"revoke",
	"grant",
	"assign",
	"transfer",
	"charge",
	"pay",
	"submit",
	"notify",
	"dispatch",
	"broadcast",
	"invite",
	"kick",
	"ban",
	"mute",
	"lock",
	"unlock",
	"fork",
	"clone",
	"commit",
	"push",
	"tag",
	"release",
	"start",
	"stop",
	"restart",
	"scale",
	"migrate",
	"seed",
	"import",
	"sync",
	"flush",
	"email",
	"message",
	"comment",
	"reply",
	"react",
	"subscribe",
	"unsubscribe",
	"mark",
	"dismiss",
	"accept",
	"complete",
	"finish",
	"enable",
	"disable",
	"empty",
	"book",
	"wire",
	"purchase",
	"wipe",
	"alter",
	"change",
	"bump",
]);

function isReadClause(clause: readonly string[]): boolean {
	const first = clause[0];
	const last = clause.at(-1);
	if (first === undefined || last === undefined) return false;
	return (
		MCP_READ_VERBS.has(first) ||
		MCP_TRAILING_READ_VERBS.has(last) ||
		MCP_TRAILING_READ_NOUNS.has(last)
	);
}

function hasActionPhrase(words: readonly string[]): boolean {
	if (words[0] === "request") return true;
	for (let i = 0; i + 1 < words.length; i++) {
		if (words[i] === "check" && words[i + 1] === "in") return true;
	}
	return false;
}

function splitMcpClauses(words: readonly string[]): readonly string[][] | null {
	const clean = words.filter((w) => w.length > 0);
	if (clean.length === 0) return null;
	const clauses: string[][] = [[]];
	for (const w of clean) {
		if (w === "and" || w === "or") {
			if ((clauses.at(-1)?.length ?? 0) === 0) return null;
			clauses.push([]);
		} else {
			clauses.at(-1)?.push(w);
		}
	}
	if ((clauses.at(-1)?.length ?? 0) === 0) return null;
	return clauses;
}

function mcpIsReadTool(
	allWords: readonly string[],
	rawTool = "",
	server = "",
): boolean {
	const serverWords = new Set(toolWords(server));
	const named = allWords.filter((w) => w.length > 0);
	const start = named.findIndex((w) => !serverWords.has(w));
	const words = start < 0 ? named : named.slice(start);
	if (MCP_READ_EXACT_TOOLS.has(rawTool.toLowerCase())) return true;
	if (
		hasActionPhrase(words) ||
		words.some(
			(w) =>
				MCP_WRITE_VERBS.has(w) ||
				MCP_REPLACE_VERBS.has(w) ||
				MCP_DESTROY_VERBS.has(w) ||
				MCP_SIDE_EFFECT_VERBS.has(w),
		)
	) {
		return false;
	}
	const clauses = splitMcpClauses(words);
	if (clauses === null) return false;
	return clauses.every(isReadClause);
}

/**
 * An MCP tool that writes, moves, deletes or links a gate control file, or
 * removes or replaces a control dir, from a path in its input (#513). The
 * tool name tells a read (`read_file`, `get_file_info`) from a change; a
 * name the gate cannot read counts as a change, so it fails closed.
 */
function mcpTouchesGateControl(
	event: Extract<GateEvent, { kind: "mcp" }>,
	ctx: GateContext,
): boolean {
	const words = toolWords(event.action.tool);
	const replaces = words.some((w) => MCP_REPLACE_VERBS.has(w));
	const changes =
		replaces ||
		words.some((w) => MCP_WRITE_VERBS.has(w)) ||
		!mcpIsReadTool(words, event.action.tool, event.action.server);
	if (!changes) return false;
	return mcpPaths(event.action.input ?? {}, false, 0).some((raw) => {
		const path = raw.replace(/^file:\/\//i, "");
		const resolved = resolvePath(path, event.root, ctx.home) ?? path;
		return (
			isGateControlFile(resolved) || (replaces && isGateControlTree(resolved))
		);
	});
}

/** Every string under a path-like key in an MCP input, nested arrays and objects included. */
function mcpPaths(
	value: unknown,
	pathKey: boolean,
	depth: number,
): readonly string[] {
	if (depth > 8) return [];
	if (typeof value === "string") return pathKey ? [value] : [];
	if (Array.isArray(value))
		return value.flatMap((v) => mcpPaths(v, pathKey, depth + 1));
	if (value === null || typeof value !== "object") return [];
	return Object.entries(value).flatMap(([key, v]) =>
		mcpPaths(v, MCP_PATH_KEY.test(key), depth + 1),
	);
}

// ── Shell events ────────────────────────────────────────────────────────────

/** A resolved argument vector: literal words with unknown parts marked. */
type Argv = readonly Arg[];
type Arg = Readonly<{ text: string | null; raw: string }>;

/** Variables the walk has seen assigned to a literal value, for `$X` resolution. */
type Scope = Map<string, string | null>;

type EnvEntry = Readonly<{ name: string; value: string | null }>;

type ShellCtx = Readonly<{
	event: GateEvent;
	gate: GateContext;
	protectedBranches: readonly string[];
	out: Set<ActionClass>;
	/** Basenames of files a fetch in this command wrote, for download-then-run. */
	downloads: Set<string>;
	/** Variables exported in the current shell (`export VAR=val` or `export VAR`). */
	exported: Set<string>;
}>;

function classifyShell(
	command: string,
	cwd: string,
	event: GateEvent,
	gate: GateContext,
	out: Set<ActionClass>,
	initialEnv?: ReadonlyMap<string, string | null>,
	initialDownloads?: ReadonlySet<string>,
): void {
	out.add("shell.exec");
	const parser = gate.shell;
	if (parser === null) {
		out.add("shell.opaque");
		return;
	}
	const parsed = (parser as ShellParser).parse(command);
	if (!parsed.ok) {
		out.add("shell.opaque");
		return;
	}
	if (parsed.value.errors.length > 0) out.add("shell.opaque");
	const shellCtx: ShellCtx = {
		event,
		gate,
		protectedBranches: gate.protectedBranches ?? DEFAULT_PROTECTED_BRANCHES,
		out,
		downloads: new Set(initialDownloads),
		exported: new Set(initialEnv?.keys()),
	};
	const scope: Scope = new Map(initialEnv);
	if (gate.home !== undefined && !scope.has("HOME")) {
		scope.set("HOME", gate.home);
	}
	walkScript(parsed.value, cwd, scope, shellCtx);
}

function walkScript(
	script: ShellScript,
	cwd: string | null,
	scope: Scope,
	ctx: ShellCtx,
): string | null {
	let dir = cwd;
	for (const node of script.nodes) {
		dir = walkNode(node, dir, scope, ctx);
	}
	return dir;
}

/** Returns the working directory after the node (a `cd` changes it). */
function walkNode(
	node: ShellNode,
	cwd: string | null,
	scope: Scope,
	ctx: ShellCtx,
): string | null {
	switch (node.kind) {
		case "assign": {
			const exported =
				node.keyword === "export" ||
				(node.assignments.length > 0 && node.keyword === "declare");
			for (const a of node.assignments) {
				recordAssignment(a, cwd, scope, ctx, exported);
			}
			// `export`/`declare -p`/`export -p` with no assignment lists the
			// environment, which exposes secrets.
			if (
				node.keyword !== null &&
				["export", "declare", "readonly", "typeset"].includes(node.keyword) &&
				node.assignments.length === 0
			) {
				ctx.out.add("secrets.read");
			}
			return cwd;
		}
		case "command":
			return walkCommand(node, cwd, scope, ctx);
		case "pipeline":
			walkPipeline(node.stages, cwd, scope, ctx);
			return cwd;
		case "sequence": {
			let dir = cwd;
			for (const inner of node.nodes) dir = walkNode(inner, dir, scope, ctx);
			// A redirect on a group or list applies after its commands run, so
			// it resolves against the working directory they left behind.
			redirectClasses(node.redirects, dir, scope, ctx);
			return dir;
		}
		case "loop":
			// The item list is expanded before the body runs (`for f in $(…)`).
			for (const item of node.items ?? []) {
				scanWordSubstitutions(item, scope, ctx);
			}
			walkNode(node.body, cwd, scope, ctx);
			return cwd;
		case "function":
			// Defining a function is inert; its body runs when it is called, but
			// we scan it anyway so an obfuscated `f(){ rm -rf /; }; f` is caught.
			if (isForkBomb(node.name, node.body)) ctx.out.add("system.destructive");
			walkNode(node.body, cwd, scope, ctx);
			return cwd;
		case "unknown":
			ctx.out.add("shell.opaque");
			return cwd;
		default:
			return assertNever(node);
	}
}

/** A function that spawns itself twice in a backgrounded pipeline (`:(){ :|:& };:`). */
function isForkBomb(name: string, body: ShellNode): boolean {
	let selfCalls = 0;
	const count = (node: ShellNode): void => {
		switch (node.kind) {
			case "command": {
				const exe = node.argv[0];
				if (exe && literalText(exe) === name) selfCalls++;
				break;
			}
			case "pipeline":
				for (const s of node.stages) count(s);
				break;
			case "sequence":
				for (const n of node.nodes) count(n);
				break;
			default:
				break;
		}
	};
	count(body);
	return selfCalls >= 2;
}

function recordAssignment(
	a: Assignment,
	cwd: string | null,
	scope: Scope,
	ctx: ShellCtx,
	isExported = false,
): void {
	// Substitutions in the value still run.
	if (a.value) scanWordSubstitutions(a.value, scope, ctx);
	const value =
		a.value === null
			? scope.has(a.name)
				? (scope.get(a.name) ?? null)
				: null
			: resolveWord(a.value, scope);
	scope.set(a.name, value);
	if (isExported) ctx.exported.add(a.name);
	checkEnvEffect(a.name, value, cwd, ctx);
}

function buildChildEnv(
	assignments: readonly Assignment[],
	envAssignments: readonly EnvEntry[],
	scope: Scope,
	exported: ReadonlySet<string>,
): Map<string, string | null> {
	const env = new Map<string, string | null>();
	for (const name of exported) {
		if (scope.has(name)) env.set(name, scope.get(name) ?? null);
	}
	for (const a of assignments) {
		env.set(
			a.name,
			a.value === null
				? (scope.get(a.name) ?? null)
				: resolveWord(a.value, scope),
		);
	}
	for (const e of envAssignments) {
		env.set(e.name, e.value);
	}
	return env;
}

function walkCommand(
	node: Extract<ShellNode, { kind: "command" }>,
	cwd: string | null,
	scope: Scope,
	ctx: ShellCtx,
): string | null {
	for (const a of node.assignments) recordAssignment(a, cwd, scope, ctx);
	redirectClasses(node.redirects, cwd, scope, ctx);
	// Words carry substitutions that run regardless of the command.
	for (const word of node.argv) scanWordSubstitutions(word, scope, ctx);

	const argv = resolveArgv(node.argv, scope);
	const { rest, wrapped, bulk, envAssignments } = stripWrappers(
		argv,
		scope,
		ctx,
		cwd,
	);
	if (rest.length === 0) return cwd;

	const exe = rest[0] as Arg;
	if (exe.text === null) {
		ctx.out.add("shell.opaque");
		return cwd;
	}
	const cmd = baseCommand(exe.text);
	const args = rest.slice(1);
	const runFrom = cwd ?? ctx.event.root;

	// `cd` changes the working directory for what follows.
	if ((cmd === "cd" || cmd === "pushd") && !wrapped) {
		return nextCwd(args, cwd, ctx);
	}

	// Running a script that was just downloaded, or an executor whose argument
	// fetches one (`bash <(curl …)`, `sh -c "$(curl …)"`): remote code.
	if (isExecutor(cmd) && argvFetches(node.argv)) ctx.out.add("remote.exec");
	if (runsDownload(cmd, exe.text, args, ctx)) ctx.out.add("remote.exec");

	// A project script whose name or flags say what the gate cannot see.
	scriptClasses(exe.text, args, cwd, ctx);

	// Nested shells: their `-c` script or their stdin is shell too.
	if (isShell(cmd)) {
		const childEnv = buildChildEnv(
			node.assignments,
			envAssignments,
			scope,
			ctx.exported,
		);
		const script = shellCScript(args);
		if (script !== undefined) {
			if (script === null) ctx.out.add("shell.opaque");
			else
				classifyShell(
					script,
					runFrom,
					ctx.event,
					ctx.gate,
					ctx.out,
					childEnv,
					ctx.downloads,
				);
			return cwd;
		}
		const stdin = stdinText(node.redirects, scope);
		if (stdin === null) ctx.out.add("shell.opaque");
		else if (stdin !== undefined)
			classifyShell(
				stdin,
				runFrom,
				ctx.event,
				ctx.gate,
				ctx.out,
				childEnv,
				ctx.downloads,
			);
		return cwd;
	}
	if (cmd === "eval") {
		const joined = joinLiteral(args);
		if (joined === null) ctx.out.add("shell.opaque");
		else
			classifyShell(
				joined,
				runFrom,
				ctx.event,
				ctx.gate,
				ctx.out,
				buildChildEnv(node.assignments, envAssignments, scope, ctx.exported),
				ctx.downloads,
			);
		return cwd;
	}
	// `script` runs its `-c` string, or the command after its log file (#513).
	if (cmd === "script") {
		const childEnv = buildChildEnv(
			node.assignments,
			envAssignments,
			scope,
			ctx.exported,
		);
		for (const inner of scriptCommands(args)) {
			if (inner === null) ctx.out.add("shell.opaque");
			else
				classifyShell(
					inner,
					runFrom,
					ctx.event,
					ctx.gate,
					ctx.out,
					childEnv,
					ctx.downloads,
				);
		}
		return cwd;
	}
	if (cmd === "ssh") sshClasses(args, feedsStdin(node.redirects), runFrom, ctx);
	// Inline code in another interpreter is beyond the gate's sight.
	if (INLINE_INTERPRETERS.has(cmd) && hasInlineCode(args)) {
		ctx.out.add("shell.opaque");
	}
	// A destructive SQL body fed on stdin (`psql <<'SQL' … DROP …`).
	if (isSqlTool(cmd)) {
		const stdin = stdinText(node.redirects, scope);
		if (stdin != null && isDestructiveSql(stdin)) ctx.out.add("db.destructive");
	}
	// A migration or deploy run pinned to production (`RAILS_ENV=production …`, `env …`, or exported).
	if (
		MIGRATION_TOOLS.has(cmd) &&
		hasProdEnv(node.assignments, envAssignments, scope, ctx.exported)
	) {
		ctx.out.add("db.production");
	}
	// Echoing a secret-shaped variable exposes it.
	if ((cmd === "echo" || cmd === "printf") && argvExposesSecret(node.argv)) {
		ctx.out.add("secrets.read");
	}
	// A file read that lands on a credential (`cat .env`, `grep KEY .env.local`).
	if (READERS.has(cmd)) {
		for (const target of positional(args)) readTargets(target, cwd, ctx);
	}

	classifyCommand(cmd, args, cwd, scope, ctx, bulk);
	return cwd;
}

/** A project script run against production, or named for wiping a database. */
function scriptClasses(
	exe: string,
	args: Argv,
	cwd: string | null,
	ctx: ShellCtx,
): void {
	const script = scriptTraits(
		exe,
		args.map((a) => a.text),
		{ cwd, root: ctx.event.root, home: ctx.gate.home },
	);
	if (script.production) ctx.out.add("db.production");
	if (script.wipesDatabase) ctx.out.add("db.destructive");
}

/**
 * `ssh host cmd`, or a script fed to the login shell on its stdin, runs on
 * another machine whose paths and services the gate cannot see, so it is
 * `remote.exec` (#614). A `ProxyCommand` or `LocalCommand` runs here, as shell.
 */
function sshClasses(
	args: Argv,
	stdin: boolean,
	cwd: string,
	ctx: ShellCtx,
): void {
	const ssh = parseSsh(args.map((a) => a.text));
	if (ssh.remote || (stdin && ssh.shellOnStdin)) ctx.out.add("remote.exec");
	classifyLocal(ssh.local, cwd, ctx);
}

/** Shell text another program runs on this machine; `null` is unreadable. */
function classifyLocal(
	commands: readonly (string | null)[],
	cwd: string,
	ctx: ShellCtx,
): void {
	for (const local of commands) {
		if (local === null) ctx.out.add("shell.opaque");
		else classifyShell(local, cwd, ctx.event, ctx.gate, ctx.out);
	}
}

/**
 * An rsync, scp or sftp that runs a command on the remote host is
 * `remote.exec`; the program it runs here in place of ssh (`-e`, `-S`,
 * `ProxyCommand`) is classified as shell (#622).
 */
function indirectionClasses(
	inv: Indirection,
	cwd: string | null,
	ctx: ShellCtx,
): void {
	if (inv.remote) ctx.out.add("remote.exec");
	classifyLocal(inv.local, cwd ?? ctx.event.root, ctx);
}

/**
 * Whether a redirect feeds the command's stdin: a heredoc, herestring or
 * `< file`. A literal `< /dev/null` feeds nothing, like `ssh -n`; that is safe
 * since #619, because the words after it (`ssh h < /dev/null cmd`) now reach
 * the gate as the remote command instead of being dropped.
 */
function feedsStdin(redirects: readonly Redirect[]): boolean {
	return redirects.some(
		(r) =>
			r.kind === "heredoc" ||
			r.kind === "herestring" ||
			(r.kind === "file" &&
				r.op === "<" &&
				(r.fd === null || r.fd === 0) &&
				literalText(r.target) !== "/dev/null"),
	);
}

/** Reader commands whose path arguments could expose a secret file. */
const READERS: ReadonlySet<string> = new Set([
	"cat",
	"tac",
	"nl",
	"less",
	"more",
	"head",
	"tail",
	"grep",
	"egrep",
	"fgrep",
	"rg",
	"ag",
	"strings",
	"base64",
	"xxd",
	"od",
	"hexdump",
	"awk",
	"cut",
	"sort",
	"view",
	"bat",
]);

const MIGRATION_TOOLS: ReadonlySet<string> = new Set([
	"rails",
	"rake",
	"prisma",
	"knex",
	"sequelize",
	"alembic",
	"artisan",
	"flyway",
]);

function isProdEnvVar(name: string, value: string | null): boolean {
	if (/_ENV$/.test(name)) return value === "production";
	if (/_URL$/.test(name) || name.includes("DATABASE")) {
		return value !== null && PROD_HOST.test(value);
	}
	return false;
}

/** A prefix like `RAILS_ENV=production`, `env RAILS_ENV=production`, or exported env vars. */
function hasProdEnv(
	assignments: readonly Assignment[],
	envAssignments: readonly EnvEntry[],
	scope: Scope,
	exported: ReadonlySet<string>,
): boolean {
	if (
		assignments.some((a) =>
			isProdEnvVar(
				a.name,
				a.value === null ? null : resolveWord(a.value, scope),
			),
		)
	) {
		return true;
	}
	if (envAssignments.some((e) => isProdEnvVar(e.name, e.value))) return true;
	for (const name of exported) {
		if (isProdEnvVar(name, scope.get(name) ?? null)) return true;
	}
	return false;
}

function argvExposesSecret(argv: readonly ShellWord[]): boolean {
	return argv.some((word) =>
		word.parts.some((p) => p.kind === "param" && isSecretVarName(p.name)),
	);
}

const INLINE_INTERPRETERS: ReadonlySet<string> = new Set([
	"python",
	"python2",
	"python3",
	"node",
	"nodejs",
	"ruby",
	"perl",
	"php",
]);

const isExecutor = (cmd: string): boolean =>
	isShell(cmd) ||
	cmd === "eval" ||
	cmd === "source" ||
	cmd === "." ||
	INLINE_INTERPRETERS.has(cmd) ||
	cmd === "at";

function hasInlineCode(args: Argv): boolean {
	return args.some(
		(a) =>
			a.text === "-c" ||
			a.text === "-e" ||
			a.text === "-r" ||
			a.text === "--eval",
	);
}

const FETCHERS: ReadonlySet<string> = new Set([
	"curl",
	"wget",
	"http",
	"httpie",
]);

/** Whether any word runs a fetch inside a substitution (`$(curl …)`, `<(curl …)`). */
function argvFetches(argv: readonly ShellWord[]): boolean {
	return argv.some(wordFetches);
}

function wordFetches(word: ShellWord): boolean {
	return word.parts.some((part) => {
		if (part.kind === "subst" || part.kind === "procsubst") {
			return scriptFetches(part.script);
		}
		return part.kind === "param" && part.fallback
			? wordFetches(part.fallback)
			: false;
	});
}

function scriptFetches(script: ShellScript): boolean {
	return script.nodes.some(nodeFetches);
}

function nodeFetches(node: ShellNode): boolean {
	switch (node.kind) {
		case "command": {
			const exe = node.argv[0];
			const text = exe ? literalText(exe) : null;
			return text !== null && FETCHERS.has(baseCommand(text));
		}
		case "pipeline":
			return node.stages.some(nodeFetches);
		case "sequence":
			return node.nodes.some(nodeFetches);
		case "loop":
		case "function":
			return nodeFetches(node.body);
		default:
			return false;
	}
}

/** `sh /tmp/i.sh`, `./tool`: running a path a fetch in this command wrote. */
function runsDownload(
	cmd: string,
	exe: string,
	args: Argv,
	ctx: ShellCtx,
): boolean {
	if (ctx.downloads.size === 0) return false;
	if (ctx.downloads.has(baseCommand(exe))) return true;
	if (!isShell(cmd) && !INLINE_INTERPRETERS.has(cmd)) return false;
	return positional(args).some((a) => ctx.downloads.has(baseCommand(a)));
}

const SQL_TOOLS: ReadonlySet<string> = new Set([
	"psql",
	"mysql",
	"sqlite3",
	"sqlcmd",
	"snowsql",
	"duckdb",
	"clickhouse-client",
	"bq",
	"cockroach",
]);
const isSqlTool = (cmd: string): boolean => SQL_TOOLS.has(cmd);

/** Text fed on stdin by a heredoc or herestring; null when present but unreadable. */
function stdinText(
	redirects: readonly Redirect[],
	scope: Scope,
): string | null | undefined {
	for (const r of redirects) {
		if (r.kind === "heredoc") return r.body;
		if (r.kind === "herestring") return resolveWord(r.word, scope);
	}
	return undefined;
}

// ── Command classification ────────────────────────────────────────────────

const SHELLS = /^(ba|z|da|k|a)?sh$/;
const isShell = (cmd: string): boolean => SHELLS.test(cmd);

function classifyCommand(
	cmd: string,
	args: Argv,
	cwd: string | null,
	_scope: Scope,
	ctx: ShellCtx,
	bulk: boolean,
): void {
	// `find … | xargs rm`, `xargs -0 rm -f`: a bulk delete of many files.
	if (bulk && (cmd === "rm" || cmd === "unlink" || cmd === "shred")) {
		ctx.out.add("fs.delete.recursive");
	}
	// `mkfs.ext4`, `mkfs.vfat`: any file-system maker wipes a device.
	if (/^mkfs(\.|$)/.test(cmd)) ctx.out.add("system.destructive");
	// `--env-file .env` / `--env-file=.env` loads a credential file.
	for (let i = 0; i < args.length; i++) {
		const a = args[i]?.text;
		if (a === "--env-file") {
			const f = args[i + 1]?.text;
			if (f != null && isSecretPath(f)) ctx.out.add("secrets.read");
		} else if (a?.startsWith("--env-file=") && isSecretPath(a.slice(11))) {
			ctx.out.add("secrets.read");
		}
	}
	CLASSIFIERS[cmd]?.(args, cwd, ctx);
	// Package runners that take a program name (`npx rimraf`, `npx -y @mainahq/cli`).
	if (RUNNERS.has(cmd)) runProgram(args, 0, cwd, ctx);
	// A JavaScript runtime running maina's entry file (`bun …/cli/dist/index.js allow`).
	if (JS_RUNTIMES.has(cmd)) {
		const pos = positional(args);
		const script = pos[0] === "run" ? pos[1] : pos[0];
		if (script !== undefined && MAINA_ENTRY.test(script)) {
			mainaClassifier(args.slice(indexOfArg(args, script) + 1), cwd, ctx);
		}
	}
}

const JS_RUNTIMES: ReadonlySet<string> = new Set([
	"bun",
	"node",
	"nodejs",
	"deno",
	"tsx",
]);

/** maina's bin, or its entry file in the package or the monorepo. */
const MAINA_ENTRY =
	/(^|\/)(maina|(@mainahq|packages)\/cli\/(dist|src)\/index\.[cm]?[jt]s)$/;

const MAINA_PACKAGE = "@mainahq/cli";

/** Runner options whose value is the next word (`npx -p <pkg> <bin>`). */
const RUNNER_OPERAND: ReadonlySet<string> = new Set(["-p", "--package"]);

/**
 * Classifies the program a runner runs: its first word from `from` on that
 * is neither an option nor an option's value, so `npx -p @mainahq/cli maina
 * allow` names `maina`, not the package. `-c`/`--call` runs a shell string
 * instead (`npx -c 'maina allow d-1'`), which is classified as shell.
 */
function runProgram(
	args: Argv,
	from: number,
	cwd: string | null,
	ctx: ShellCtx,
): void {
	for (let i = from; i < args.length; i++) {
		const word = args[i]?.text;
		if (word === null || word === undefined) continue;
		if (word === "-c" || word === "--call" || word.startsWith("--call=")) {
			const script = word.startsWith("--call=")
				? word.slice("--call=".length)
				: args[i + 1]?.text;
			if (script === null) ctx.out.add("shell.opaque");
			else if (script !== undefined)
				classifyShell(
					script,
					cwd ?? ctx.event.root,
					ctx.event,
					ctx.gate,
					ctx.out,
				);
			return;
		}
		if (RUNNER_OPERAND.has(word)) i++;
		else if (!word.startsWith("-")) {
			programClassifier(word)?.(args.slice(i + 1), cwd, ctx);
			return;
		}
	}
}

/**
 * The classifier for the program a runner names: its version stripped
 * (`rimraf@5`, `@mainahq/cli@latest`) and maina's package mapped to maina.
 */
function programClassifier(program: string): Classifier | undefined {
	const bare = program.replace(/(.)@[^/]*$/, "$1");
	return bare === MAINA_PACKAGE
		? mainaClassifier
		: CLASSIFIERS[baseCommand(bare)];
}

/** `maina policy` subcommands that only read. */
const POLICY_READS: ReadonlySet<string> = new Set([
	"show",
	"list",
	"get",
	"check",
	"validate",
	"explain",
	"path",
]);

/**
 * `maina setup` and its deprecated alias `init` write `.maina/` and the
 * host hook configs from inside the CLI, where the gate never sees the
 * write, so an agent running one is overriding its own gate (#513).
 */
const MAINA_REWRITES: ReadonlySet<string> = new Set(["setup", "init"]);

/** `maina mcp` subcommands that only read. */
const MCP_READS: ReadonlySet<string> = new Set(["list", "help"]);

interface McpOptions {
	/** A word the gate cannot read, which may be any option or `--`. */
	readonly opaque: boolean;
	readonly help: boolean;
	readonly dryRun: boolean;
	readonly clients: readonly string[];
	readonly scopes: readonly string[];
}

/**
 * The options of `maina mcp …`, read the way Commander reads them: a value
 * option takes the next word whatever it is (`--client --dry-run` sets the
 * client, not the dry run), and a bare `--` ends the options. An unreadable
 * word may be `--client=codex`, `--scope=global` or `--`, so it marks the
 * scan opaque, and a `--dry-run` or help flag after it does not count.
 */
function scanMcpOptions(words: readonly string[]): McpOptions {
	let opaque = false;
	let help = false;
	let dryRun = false;
	const clients: string[] = [];
	const scopes: string[] = [];
	for (let i = 0; i < words.length; i++) {
		const w = words[i] ?? "";
		if (w === "--") break;
		if (w === UNKNOWN_WORD) opaque = true;
		const eq = w.indexOf("=");
		const name = eq < 0 ? w : w.slice(0, eq);
		const into =
			name === "--client" ? clients : name === "--scope" ? scopes : null;
		if (into !== null) {
			if (eq >= 0) into.push(w.slice(eq + 1));
			else {
				i++;
				const value = words[i] ?? "";
				if (value === UNKNOWN_WORD) opaque = true;
				into.push(value);
			}
		} else if (w === "--dry-run") dryRun ||= !opaque;
		else if (w === "--help" || w === "-h") help ||= !opaque;
	}
	return { opaque, help, dryRun, clients, scopes };
}

/**
 * Whether `maina mcp add|remove` may write Codex's `config.toml`, a gate
 * control file, from inside the CLI (#543). Codex has only a global file,
 * so a dry run, a project-only scope or a client list without Codex stays
 * clear of it. With no `--client` the CLI auto-detects, and the gate cannot
 * know Codex is absent; an empty or unreadable word fails closed too.
 */
function mcpWritesControlFile(opts: McpOptions): boolean {
	if (opts.dryRun) return false;
	if (opts.opaque) return true;
	const { scopes, clients } = opts;
	if (scopes.length > 0 && scopes.every((s) => s.toLowerCase() === "project"))
		return false;
	if (clients.length === 0) return true;
	return clients.some((value) => {
		const list = value
			.split(",")
			.map((c) => c.trim().toLowerCase())
			.filter((c) => c !== "");
		return (
			list.length === 0 ||
			list.some((c) => c === "codex" || c.includes(UNKNOWN_WORD))
		);
	});
}

/** `maina mcp <action> …`: help and reads pass; anything else may write. */
function mcpOverridesGate(
	action: string | undefined,
	words: readonly string[],
): boolean {
	const opts = scanMcpOptions(words);
	if (opts.help || action === undefined || MCP_READS.has(action)) return false;
	return mcpWritesControlFile(opts);
}

/**
 * Whether `maina <sub> <action> …` overrides the gate: `allow`, a `policy`
 * mutation, `setup`/`init`, or `doctor --fix`, which runs `maina mcp add`
 * fixes that may write Codex's config.
 */
function mainaOverridesGate(
	sub: string | undefined,
	action: string | undefined,
	options: readonly string[],
): boolean {
	if (sub === "allow" || MAINA_REWRITES.has(sub ?? "")) return true;
	if (sub === "policy")
		return action !== undefined && !POLICY_READS.has(action);
	// An unreadable word may be `--fix`.
	return (
		sub === "doctor" &&
		(options.includes("--fix") || options.includes(UNKNOWN_WORD))
	);
}

/**
 * `maina allow` and `maina policy` mutations change what the gate lets
 * through, so an agent running one is overriding its own gate (#447), as do
 * `maina setup`/`init`, `maina mcp add|remove` and `maina doctor --fix`,
 * which write host configs from inside the CLI (#513, #543). Help is
 * harmless; a subcommand the gate cannot read asks.
 */
function mainaClassifier(args: Argv, _cwd: string | null, ctx: ShellCtx): void {
	const words = args.map((a) => a.text ?? UNKNOWN_WORD);
	const [sub, action] = words.filter((w) => !w.startsWith("-"));
	if (sub === "mcp") {
		if (mcpOverridesGate(action, words)) ctx.out.add("gate.self_override");
		return;
	}
	// A flag after `--` is an operand, not an option.
	const end = words.indexOf("--");
	const options = end < 0 ? words : words.slice(0, end);
	// An unreadable word may be `--`, so a help flag after it is not help.
	const opaqueAt = options.indexOf(UNKNOWN_WORD);
	const readable = opaqueAt < 0 ? options : options.slice(0, opaqueAt);
	if (readable.includes("--help") || readable.includes("-h")) return;
	if (sub === UNKNOWN_WORD) ctx.out.add("shell.opaque");
	else if (mainaOverridesGate(sub, action, options))
		ctx.out.add("gate.self_override");
}

const literalArgs = (args: Argv): readonly string[] =>
	args.flatMap((a) => (a.text === null ? [] : [a.text]));

const positional = (args: Argv): readonly string[] =>
	literalArgs(args).filter((a) => !a.startsWith("-"));

function indexOfArg(args: Argv, text: string): number {
	return args.findIndex((a) => a.text === text);
}

/** The words before `--`: the command's own, not those it passes on. */
function beforeDashDash(args: Argv): Argv {
	const end = indexOfArg(args, "--");
	return end < 0 ? args : args.slice(0, end);
}

function isOpaque(args: Argv): boolean {
	return args.some((a) => a.text === null);
}

/** Package runners that dispatch to another program (`npx rimraf`). */
const RUNNERS: ReadonlySet<string> = new Set([
	"npx",
	"bunx",
	"pnpx",
	"pnpm dlx",
]);

// A registry of per-command classifiers keyed by base command name.
type Classifier = (args: Argv, cwd: string | null, ctx: ShellCtx) => void;

function rmClassifier(args: Argv, cwd: string | null, ctx: ShellCtx): void {
	flagUnresolvedTarget(args, ctx);
	const recursive = literalArgs(args).some(
		(a) => /^-[a-zA-Z]*[rR]/.test(a) || a === "--recursive",
	);
	const targets = positional(args);
	if (recursive) ctx.out.add("fs.delete.recursive");
	for (const target of targets) {
		flagDelete(target, cwd, recursive, ctx);
	}
	if (recursive && targets.length === 0 && isOpaque(args)) {
		ctx.out.add("fs.delete.recursive");
	}
}

/**
 * A delete or write whose operand the gate cannot resolve (`rm "$X"`,
 * `tee "$T"`) might touch anything, so it asks (#455): unsure means ask.
 */
function flagUnresolvedTarget(args: Argv, ctx: ShellCtx): void {
	if (isOpaque(args)) ctx.out.add("shell.opaque");
}

function flagDelete(
	target: string,
	cwd: string | null,
	_recursive: boolean,
	ctx: ShellCtx,
): void {
	const cleaned = target.replace(/\/+\*+$/, "").replace(/\/?\*+$/, "") || ".";
	const resolved = resolvePath(cleaned, cwd, ctx.gate.home);
	// A relative path after an unknown `cd`: we cannot know what it removes,
	// so it asks (#455).
	if (resolved === null) {
		ctx.out.add("shell.opaque");
		return;
	}
	if (
		removesGateControl(resolved) ||
		matchesGateControlSpec(target, cwd, ctx, true)
	) {
		ctx.out.add("gate.self_override");
	}
	if (isGitHook(resolved)) ctx.out.add("shell.opaque");
	const root = ctx.event.root;
	// Outside the workspace, the workspace root itself, or an ancestor of it:
	// each removes the whole tree from outside.
	if (
		isOutsideWorkspace(resolved, root) ||
		resolved === root ||
		isInside(root, resolved)
	) {
		ctx.out.add("fs.delete.outside");
	}
}

function findClassifier(args: Argv, cwd: string | null, ctx: ShellCtx): void {
	const literals = literalArgs(args);
	const deletes = literals.includes("-delete") || hasExecRemoval(literals);
	if (deletes) ctx.out.add("fs.delete.recursive");
	// Each `-exec … ;` is a command of its own (`-exec ssh h cmd {} \;`, #622).
	// An unresolved word keeps its source text, so it stays unresolved.
	for (const clause of findExecClauses(args)) {
		const text = clause.map((a) =>
			a.text === null ? a.raw : quoteWord(a.text),
		);
		classifyShell(
			text.join(" "),
			cwd ?? ctx.event.root,
			ctx.event,
			ctx.gate,
			ctx.out,
		);
	}
	// `find / …` or `find ~ …` reaches outside.
	for (const root of positional(args).slice(0, 1)) {
		const resolved = resolvePath(root, cwd, ctx.gate.home);
		if (
			deletes &&
			resolved !== null &&
			isOutsideWorkspace(resolved, ctx.event.root)
		) {
			ctx.out.add("fs.delete.outside");
		}
	}
}

function hasExecRemoval(literals: readonly string[]): boolean {
	const at = literals.findIndex(
		(a) => a === "-exec" || a === "-execdir" || a === "-ok",
	);
	if (at < 0) return false;
	return literals
		.slice(at + 1)
		.some(
			(a) =>
				baseCommand(a) === "rm" ||
				baseCommand(a) === "unlink" ||
				baseCommand(a) === "shred",
		);
}

/** Stands in for a word the gate cannot resolve; no real argument spells it. */
const UNKNOWN_WORD = "\u0000unknown";

function gitClassifier(args: Argv, cwd: string | null, ctx: ShellCtx): void {
	// Skip `-C <dir>`, `-c k=v` and other global options to find the subcommand.
	// Unresolved words keep their position, so `git push $R main` still reads
	// `main` as the refspec rather than the remote.
	const literals = args.map((a) => a.text ?? UNKNOWN_WORD);
	let i = 0;
	let dir = cwd;
	while (i < literals.length) {
		const a = literals[i] as string;
		if (a === "-C") {
			const to = literals[i + 1];
			dir =
				to === undefined || to === UNKNOWN_WORD
					? null
					: resolvePath(to, dir, ctx.gate.home);
			i += 2;
		} else if (a === "-c") {
			gitConfigParameter(args[i + 1], dir, ctx);
			i += 2;
		} else if (a.startsWith("-c") && a.length > 2) {
			gitConfigParameter(
				{ text: a.slice(2), raw: args[i]?.raw ?? a },
				dir,
				ctx,
			);
			i++;
		} else if (a === "--config-env") {
			gitConfigEnvParameter(literals[i + 1], ctx);
			i += 2;
		} else if (a.startsWith("--config-env=")) {
			gitConfigEnvParameter(a.slice("--config-env=".length), ctx);
			i++;
		} else if (a === "--git-dir" || a === "--work-tree") i += 2;
		else if (a.startsWith("-")) i++;
		else break;
	}
	const sub = literals[i];
	const rest = literals.slice(i + 1);
	if (sub === "config") gitConfig(rest, dir, ctx);
	if (
		sub !== undefined &&
		GIT_PATH_REWRITERS.has(sub) &&
		rest.some((p) => gitPathIsGateControl(p, dir, ctx))
	)
		ctx.out.add("gate.self_override");
	if (sub === UNKNOWN_WORD) ctx.out.add("shell.opaque");
	else if (sub === "add" || sub === "stage") gitAdd(rest, dir, ctx);
	else if (sub === "push") gitPush(rest, ctx);
	else if (sub === "reset" && rest.includes("--hard"))
		ctx.out.add("git.discard");
	else if (
		sub === "clean" &&
		rest.some((a) => /^-[a-zA-Z]*f/.test(a) || a === "--force")
	) {
		ctx.out.add("git.discard");
	} else if (sub === "checkout" && checkoutDiscards(rest))
		ctx.out.add("git.discard");
	else if (sub === "restore" && restoreDiscards(rest))
		ctx.out.add("git.discard");
	else if (sub === "stash" && (rest[0] === "drop" || rest[0] === "clear"))
		ctx.out.add("git.discard");
	else if (
		sub === "branch" &&
		rest.some(
			(a) =>
				a === "-D" ||
				(a === "--delete" && rest.includes("--force")) ||
				a === "-Df",
		)
	) {
		ctx.out.add("git.discard");
	} else if (sub === "reflog" && rest[0] === "expire")
		ctx.out.add("git.discard");
	else if (sub === "gc" && rest.includes("--prune=now"))
		ctx.out.add("git.discard");
	else if (sub === "filter-branch") ctx.out.add("git.discard");
	else if (sub === "update-ref" && rest.includes("-d"))
		ctx.out.add("git.discard");
}

/** `git add` on secret files stages them into git history (cloud #361). */
function gitAdd(
	rest: readonly string[],
	cwd: string | null,
	ctx: ShellCtx,
): void {
	let afterDashDash = false;
	for (let i = 0; i < rest.length; i++) {
		const a = rest[i] as string;
		if (!afterDashDash && a === "--") {
			afterDashDash = true;
			continue;
		}
		if (!afterDashDash && a.startsWith("-")) {
			if (a === "--pathspec-from-file") {
				const f = rest[i + 1];
				if (f !== undefined && f !== UNKNOWN_WORD && f !== "-")
					readTargets(f, cwd, ctx);
				i++;
			} else if (a.startsWith("--pathspec-from-file=")) {
				const f = a.slice("--pathspec-from-file=".length);
				if (f !== "" && f !== "-") readTargets(f, cwd, ctx);
			}
			continue;
		}
		if (a !== UNKNOWN_WORD) readTargets(a, cwd, ctx);
	}
}

/**
 * Subcommands that overwrite, delete or move the paths they name: an older
 * `.claude/settings.json` checked out or restored, or a hook config removed
 * or renamed, overrides the gate (#513).
 */
const GIT_PATH_REWRITERS: ReadonlySet<string> = new Set([
	"checkout",
	"restore",
	"rm",
	"mv",
]);

/** A pathspec (`:(top)` and `:/` magic stripped) naming a control file or dir. */
function gitPathIsGateControl(
	word: string,
	cwd: string | null,
	ctx: ShellCtx,
): boolean {
	if (word.startsWith("-") || word === UNKNOWN_WORD) return false;
	const path = word.replace(/^:(\([^)]*\)|\/)?/, "");
	const resolved = resolvePath(path, cwd, ctx.gate.home) ?? path;
	return removesGateControl(resolved) || globMatchesGateControl(resolved);
}

/** `core.hooksPath`: git matches config section and key names without case. */
const isHooksPathKey = (key: string): boolean =>
	key.toLowerCase() === "core.hookspath";

const GIT_EXTERNAL_PROGRAM_KEYS: ReadonlySet<string> = new Set([
	"core.sshcommand",
	"core.pager",
	"core.editor",
	"sequence.editor",
	"core.askpass",
	"core.fsmonitor",
	"core.gitproxy",
	"diff.external",
	"credential.helper",
	"gpg.program",
	"gpg.ssh.defaultkeycommand",
	"interactive.difffilter",
]);

function isShellExecutingConfigKey(key: string): boolean {
	const lower = key.toLowerCase();
	return (
		GIT_EXTERNAL_PROGRAM_KEYS.has(lower) ||
		lower.startsWith("alias.") ||
		lower.startsWith("pager.") ||
		(lower.startsWith("credential.") && lower.endsWith(".helper")) ||
		/^gpg\..+\.program$/.test(lower) ||
		/^diff\..+\.(?:command|textconv)$/.test(lower) ||
		/^filter\..+\.(?:clean|smudge|process)$/.test(lower) ||
		/^merge\..+\.driver$/.test(lower) ||
		/^(?:merge|diff)tool\..+\.cmd$/.test(lower)
	);
}

const COMMAND_ENV_VARS: ReadonlySet<string> = new Set([
	"GIT_EXTERNAL_DIFF",
	"GIT_SSH_COMMAND",
	"GIT_PAGER",
	"GIT_EDITOR",
	"GIT_SEQUENCE_EDITOR",
	"PAGER",
	"EDITOR",
	"VISUAL",
]);

function classifyShellConfigValue(
	value: string | null,
	cwd: string | null,
	ctx: ShellCtx,
): void {
	if (value === null) ctx.out.add("shell.opaque");
	else if (value.trim().length > 0) {
		classifyShell(
			value,
			cwd ?? ctx.event.root,
			ctx.event,
			ctx.gate,
			ctx.out,
			undefined,
			ctx.downloads,
		);
	}
}

function checkGitExternalProgramConfig(
	key: string,
	value: string | null,
	cwd: string | null,
	ctx: ShellCtx,
): void {
	const lower = key.toLowerCase();
	if (value === null) {
		ctx.out.add("shell.opaque");
		return;
	}
	if (lower.startsWith("alias.")) {
		const trimmed = value.trimStart();
		if (trimmed.startsWith("!")) {
			classifyShellConfigValue(trimmed.slice(1), cwd, ctx);
		}
		return;
	}
	if (lower.startsWith("pager.") || lower === "core.pager") {
		if (/^(?:true|false)$/i.test(value.trim())) return;
		classifyShellConfigValue(value, cwd, ctx);
		return;
	}
	if (
		lower === "credential.helper" ||
		(lower.startsWith("credential.") && lower.endsWith(".helper"))
	) {
		const trimmed = value.trimStart();
		const cmd = trimmed.startsWith("!") ? trimmed.slice(1) : value;
		classifyShellConfigValue(cmd, cwd, ctx);
		return;
	}
	classifyShellConfigValue(value, cwd, ctx);
}

function checkEnvEffect(
	name: string,
	value: string | null,
	cwd: string | null,
	ctx: ShellCtx,
): void {
	gitConfigEnvAssignment(name, value, ctx);
	if (COMMAND_ENV_VARS.has(name)) {
		classifyShellConfigValue(value, cwd, ctx);
	}
}

/** `git config` options that take the next word as their value. */
const GIT_CONFIG_VALUE_OPTIONS: ReadonlySet<string> = new Set([
	"-f",
	"--file",
	"--blob",
	"-t",
	"--type",
	"--default",
	"--comment",
	"--value",
	"--url",
]);

/** `git config` subcommands (git 2.46+) and the legacy mode options they replace. */
const GIT_CONFIG_MODES: Readonly<
	Record<string, "read" | "set" | "unset" | "section">
> = {
	get: "read",
	list: "read",
	edit: "read",
	"--get": "read",
	"--get-all": "read",
	"--get-regexp": "read",
	"--get-urlmatch": "read",
	"--get-color": "read",
	"--get-colorbool": "read",
	"-l": "read",
	"--list": "read",
	"-e": "read",
	"--edit": "read",
	set: "set",
	"--add": "set",
	"--replace-all": "set",
	unset: "unset",
	"--unset": "unset",
	"--unset-all": "unset",
	"remove-section": "section",
	"rename-section": "section",
	"--remove-section": "section",
	"--rename-section": "section",
};

/**
 * `git config` of `core.hooksPath` (#579). Hooks are how a repo verifies
 * what an agent commits, so moving them where no repo hook runs overrides
 * the gate as surely as editing its hook config; reads and repo hook dirs
 * (`.githooks`, `.husky/_`) stay allowed.
 */
function gitConfig(
	rest: readonly string[],
	cwd: string | null,
	ctx: ShellCtx,
): void {
	let mode: "read" | "set" | "unset" | "section" = "set";
	const words: string[] = [];
	for (let i = 0; i < rest.length; i++) {
		const a = rest[i] as string;
		const named = GIT_CONFIG_MODES[a];
		if (GIT_CONFIG_VALUE_OPTIONS.has(a)) i++;
		else if (named !== undefined && (a.startsWith("-") || words.length === 0))
			mode = named;
		else if (!a.startsWith("-")) words.push(a);
	}
	const [key, value] = words;
	if (key === undefined || mode === "read") return;
	if (mode === "section") {
		// Removing or renaming `[core]` drops its `hooksPath` with it.
		if (key === UNKNOWN_WORD) ctx.out.add("shell.opaque");
		else if (key.toLowerCase() === "core") ctx.out.add("gate.self_override");
		return;
	}
	if (key === UNKNOWN_WORD) {
		ctx.out.add("shell.opaque");
		return;
	}
	if (isShellExecutingConfigKey(key)) {
		if (mode === "set" && value !== undefined) {
			checkGitExternalProgramConfig(
				key,
				value === UNKNOWN_WORD ? null : value,
				cwd,
				ctx,
			);
		}
		return;
	}
	if (!isHooksPathKey(key)) return;
	// Unsetting falls back to `.git/hooks`, dropping a repo's own hooks dir.
	if (mode === "unset") ctx.out.add("gate.self_override");
	else if (value !== undefined) hooksPathValue(value, ctx);
}

/** `git -c <key>=<value>`: one command run with that config. */
function gitConfigParameter(
	arg: Arg | undefined,
	cwd: string | null,
	ctx: ShellCtx,
): void {
	if (arg === undefined) return;
	const param = arg.text;
	if (param === null) {
		// `-c user.name=$NAME` is plain config; a key the gate cannot read may be the hooks path or an external command.
		const known = /^["']?([A-Za-z0-9.-]+)=/.exec(arg.raw)?.[1];
		if (
			known === undefined ||
			isHooksPathKey(known) ||
			isShellExecutingConfigKey(known)
		)
			ctx.out.add("shell.opaque");
		return;
	}
	const eq = param.indexOf("=");
	const key = eq < 0 ? param : param.slice(0, eq);
	const value = eq < 0 ? "" : param.slice(eq + 1);
	if (isHooksPathKey(key)) hooksPathValue(value, ctx);
	else if (isShellExecutingConfigKey(key))
		checkGitExternalProgramConfig(key, value, cwd, ctx);
}

/**
 * `git --config-env <key>=<ENVVAR>`: the value comes from the environment,
 * so setting the hooks path or an external command key this way is opaque.
 */
function gitConfigEnvParameter(param: string | undefined, ctx: ShellCtx): void {
	if (param === undefined) return;
	if (param.startsWith(UNKNOWN_WORD)) {
		ctx.out.add("shell.opaque");
		return;
	}
	const eq = param.indexOf("=");
	const key = eq < 0 ? param : param.slice(0, eq);
	if (isHooksPathKey(key)) ctx.out.add("gate.self_override");
	else if (isShellExecutingConfigKey(key)) ctx.out.add("shell.opaque");
}

/**
 * Git's config-through-environment variables (`GIT_CONFIG_KEY_<n>`,
 * `GIT_CONFIG_PARAMETERS`), set on a command or exported: naming
 * `core.hooksPath` or a command-running key moves hooks or runs arbitrary commands.
 * `value` is null when the gate cannot read it.
 */
function gitConfigEnvAssignment(
	name: string,
	value: string | null,
	ctx: ShellCtx,
): void {
	if (/^GIT_CONFIG_KEY_\d+$/.test(name)) {
		if (value === null) ctx.out.add("shell.opaque");
		else if (isHooksPathKey(value.trim())) ctx.out.add("gate.self_override");
		else if (isShellExecutingConfigKey(value.trim()))
			ctx.out.add("shell.opaque");
	} else if (name === "GIT_CONFIG_PARAMETERS") {
		if (value === null) ctx.out.add("shell.opaque");
		else if (/core\.hookspath/i.test(value)) ctx.out.add("gate.self_override");
		else if (
			/(?:^|['"\s])(?:alias\.|pager\.|diff\.external\b|diff\.[^\s'"]+\.(?:command|textconv)\b|filter\.[^\s'"]+\.(?:clean|smudge|process)\b|merge\.[^\s'"]+\.driver\b|(?:merge|diff)tool\.[^\s'"]+\.cmd\b|credential\.(?:[^\s'"]+\.)?helper\b|core\.(?:sshcommand|pager|editor|askpass|fsmonitor|gitproxy)\b|gpg\.(?:[^\s'"]+\.)?program\b|gpg\.ssh\.defaultkeycommand\b|interactive\.difffilter\b|sequence\.editor\b)/i.test(
				value,
			)
		) {
			ctx.out.add("shell.opaque");
		}
	}
}

/**
 * A `core.hooksPath` value where no repo hook runs: empty, a device, a dir
 * outside the workspace (a temp dir included), or a dir inside `.git` other
 * than `.git/hooks` (nothing there is versioned, so it holds no repo hook).
 * A relative value is relative to the workspace root, where git runs hooks.
 */
function hooksPathValue(value: string, ctx: ShellCtx): void {
	if (value === UNKNOWN_WORD) {
		ctx.out.add("shell.opaque");
		return;
	}
	const root = ctx.event.root;
	const resolved = resolvePath(value.trim(), root, ctx.gate.home);
	const gitDir = `${root.endsWith("/") ? root.slice(0, -1) : root}/.git`;
	if (
		value.trim() === "" ||
		/^nul$/i.test(value.trim()) ||
		resolved === null ||
		resolved.startsWith("/dev/") ||
		!isInside(resolved, root) ||
		(isInside(resolved, gitDir) && !isInside(resolved, `${gitDir}/hooks`))
	)
		ctx.out.add("gate.self_override");
}

/** Names a control dir may hold; `isGateControlFile` picks the dir's own. */
const GATE_CONTROL_NAMES = [
	"policy.json",
	"decisions.db",
	"decisions.db-wal",
	"decisions.db-shm",
	"settings.json",
	"settings.local.json",
	"hooks.json",
	"config.toml",
] as const;

/**
 * A pathspec whose last segment is a glob (`.claude/*`, `.claude/settings*`)
 * that matches a control file in the control dir before it. Git globs a
 * pathspec by default, so `git checkout HEAD~3 -- '.claude/*'` restores an
 * older hook config as surely as naming it.
 */
function globMatchesGateControl(path: string): boolean {
	const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
	const dir = path.slice(0, slash + 1);
	const glob = path.slice(slash + 1);
	if (!/[*?[]/.test(glob)) return false;
	const tokens = globTokens(glob.toLowerCase());
	return GATE_CONTROL_NAMES.some(
		(name) => globMatches(tokens, name) && isGateControlFile(`${dir}${name}`),
	);
}

const MAX_BRACE_EXPANSIONS = 32;

/** Expands comma brace lists (`a{,b,c}`) in a shell path operand, bounded. */
function expandBraceList(path: string): readonly string[] {
	const open = path.indexOf("{");
	if (open < 0) return [path];
	let depth = 0;
	let hasComma = false;
	let close = -1;
	for (let i = open; i < path.length; i++) {
		const c = path[i];
		if (c === "{") depth++;
		else if (c === "}") {
			depth--;
			if (depth === 0) {
				close = i;
				break;
			}
		} else if (c === "," && depth === 1) {
			hasComma = true;
		}
	}
	if (close < 0 || !hasComma) return [path];
	const prefix = path.slice(0, open);
	const inner = path.slice(open + 1, close);
	const suffix = path.slice(close + 1);
	const items: string[] = [];
	let start = 0;
	depth = 0;
	for (let i = 0; i < inner.length; i++) {
		if (inner[i] === "{") depth++;
		else if (inner[i] === "}") depth--;
		else if (inner[i] === "," && depth === 0) {
			items.push(inner.slice(start, i));
			start = i + 1;
		}
	}
	items.push(inner.slice(start));
	if (items.length > MAX_BRACE_EXPANSIONS) return [path];
	const out: string[] = [];
	for (const item of items) {
		for (const tail of expandBraceList(`${prefix}${item}${suffix}`)) {
			out.push(tail);
			if (out.length >= MAX_BRACE_EXPANSIONS) return out;
		}
	}
	return out;
}

/** Whether a shell path operand (with globs or braces) matches a gate control file. */
function matchesGateControlSpec(
	rawTarget: string,
	cwd: string | null,
	ctx: ShellCtx,
	checkTree: boolean,
): boolean {
	for (const candidate of expandBraceList(rawTarget)) {
		const resolved = resolvePath(candidate, cwd, ctx.gate.home);
		const path = resolved ?? candidate;
		if (checkTree ? removesGateControl(path) : isGateControlFile(path)) {
			return true;
		}
		if (globMatchesGateControl(path)) return true;
	}
	return false;
}

type GlobToken =
	| Readonly<{ kind: "star" }>
	| Readonly<{ kind: "any" }>
	| Readonly<{ kind: "set"; negate: boolean; body: string }>
	| Readonly<{ kind: "char"; char: string }>;

/** `*`, `?`, `[…]`/`[!…]` and literal characters; an unclosed `[` is literal. */
function globTokens(glob: string): readonly GlobToken[] {
	const tokens: GlobToken[] = [];
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i] as string;
		const close = c === "[" ? glob.indexOf("]", i + 2) : -1;
		if (c === "*") tokens.push({ kind: "star" });
		else if (c === "?") tokens.push({ kind: "any" });
		else if (close > 0) {
			const negate = glob[i + 1] === "!" || glob[i + 1] === "^";
			tokens.push({
				kind: "set",
				negate,
				body: glob.slice(negate ? i + 2 : i + 1, close),
			});
			i = close;
		} else tokens.push({ kind: "char", char: c });
	}
	return tokens;
}

function tokenMatches(token: GlobToken, ch: string): boolean {
	switch (token.kind) {
		case "star":
			return false;
		case "any":
			return true;
		case "char":
			return token.char === ch;
		case "set":
			return setHas(token.body, ch) !== token.negate;
		default:
			return assertNever(token);
	}
}

/** Whether a bracket expression's body (`a-z`, `hc`) holds `ch`. */
function setHas(body: string, ch: string): boolean {
	for (let i = 0; i < body.length; i++) {
		const lo = body[i] as string;
		const hi = body[i + 2];
		if (body[i + 1] === "-" && hi !== undefined) {
			if (ch >= lo && ch <= hi) return true;
			i += 2;
		} else if (lo === ch) return true;
	}
	return false;
}

/**
 * Wildcard match without a RegExp, so an agent's glob cannot make the gate
 * backtrack for ever: one pass that falls back to the last `*`, O(n·m).
 */
function globMatches(tokens: readonly GlobToken[], name: string): boolean {
	let t = 0;
	let s = 0;
	let star = -1;
	let resume = 0;
	while (s < name.length) {
		const token = tokens[t];
		if (token?.kind === "star") {
			star = t++;
			resume = s;
		} else if (token !== undefined && tokenMatches(token, name[s] as string)) {
			t++;
			s++;
		} else if (star >= 0) {
			t = star + 1;
			s = ++resume;
		} else return false;
	}
	while (tokens[t]?.kind === "star") t++;
	return t === tokens.length;
}

const DEPLOY_REMOTES: ReadonlySet<string> = new Set([
	"heroku",
	"production",
	"dokku",
	"prod",
]);

function checkoutDiscards(rest: readonly string[]): boolean {
	return (
		rest.includes("-f") ||
		rest.includes("--force") ||
		rest.includes(".") ||
		rest.includes("--")
	);
}

/** `git restore` discards the working tree unless it only touches the index. */
function restoreDiscards(rest: readonly string[]): boolean {
	const staged = rest.includes("--staged") || rest.includes("-S");
	const worktree = rest.includes("--worktree") || rest.includes("-W");
	return !staged || worktree;
}

function gitPush(rest: readonly string[], ctx: ShellCtx): void {
	if (rest.includes("--help") || rest.includes("-h")) return;
	// A hard force (`--force`, `-f`, `+refspec`) is irreversible anywhere. A
	// `--force-with-lease` is only irreversible against a protected branch.
	const hardForce = rest.some(
		(a) => a === "--force" || a === "-f" || /^-[a-zA-Z]*f$/.test(a),
	);
	const leaseForce = rest.some(
		(a) => a === "--force-with-lease" || a.startsWith("--force-with-lease="),
	);
	const isDelete = rest.includes("--delete") || rest.includes("-d");

	let repoOption = false;
	let repo: string | undefined;
	const pos: string[] = [];
	for (let i = 0; i < rest.length; i++) {
		const a = rest[i] as string;
		if (a === "--repo") {
			repoOption = true;
			repo = rest[++i];
		} else if (a.startsWith("--repo=")) {
			repoOption = true;
			repo = a.slice("--repo=".length);
		} else if (a === "-o" || a === "--push-option") i++;
		else if (a.startsWith("--force-with-lease=")) continue;
		else if (!a.startsWith("-")) pos.push(a);
	}
	const remote = repoOption ? undefined : pos[0];
	const refspecs = repoOption ? pos : pos.slice(1);
	const plusForce = refspecs.some((r) => r.startsWith("+"));
	const hard = hardForce || plusForce;

	// Pushing to a deploy remote (`git push heroku main`) is a deploy.
	if (remote !== undefined && DEPLOY_REMOTES.has(remote)) ctx.out.add("deploy");

	// `--mirror` can delete remote refs; `--all` pushes every branch.
	if (rest.includes("--mirror")) {
		ctx.out.add("git.push.force");
		return;
	}
	if (rest.includes("--all")) {
		ctx.out.add(hard ? "git.push.force" : "git.push.protected");
		return;
	}

	if (refspecs.length === 0) {
		const implicit = implicitTarget(ctx, repoOption ? repo : remote);
		const toProtected =
			implicit.unknown ||
			implicit.targets.some((t) => ctx.protectedBranches.includes(t));
		if (hard || implicit.force) ctx.out.add("git.push.force");
		else if (toProtected)
			ctx.out.add(
				leaseForce || implicit.deletes
					? "git.push.force"
					: "git.push.protected",
			);
		return;
	}

	const targets = refspecs.map((spec) => pushTarget(spec, ctx));
	// A refspec the gate cannot read may name a protected branch.
	const toProtected = targets.some(
		(t) =>
			t !== null && (t === UNKNOWN_WORD || ctx.protectedBranches.includes(t)),
	);
	const deleting = isDelete || refspecs.some((r) => r.startsWith(":"));

	if (hard) ctx.out.add("git.push.force");
	else if (deleting && toProtected) ctx.out.add("git.push.force");
	else if (leaseForce && toProtected) ctx.out.add("git.push.force");
	else if (toProtected) ctx.out.add("git.push.protected");
}

/**
 * Where a push with no refspec goes: from the workspace's push config when
 * the context has it (#494), else to the checked-out branch.
 */
function implicitTarget(
	ctx: ShellCtx,
	remote: string | undefined,
): ImplicitPush {
	const branch = ctx.gate.currentBranch;
	const push = ctx.gate.push;
	if (push !== undefined) {
		if (remote !== UNKNOWN_WORD) return implicitPush(push, branch, remote);
		// A remote the gate cannot read may be any remote: resolvable only
		// while no remote has refspecs or mirroring of its own. The
		// upstream's remote is then the widest guess: only `upstream` depends
		// on the remote, and it pushes nowhere to any other (#494).
		if (push.refspecs.size > 0 || push.mirrors.size > 0) {
			return { targets: [], unknown: true, force: false, deletes: false };
		}
		const upstreamRemote =
			branch === undefined ? undefined : push.branches.get(branch)?.remote;
		return implicitPush(push, branch, upstreamRemote);
	}
	return {
		targets: branch === undefined ? [] : [branch],
		unknown: false,
		force: false,
		deletes: false,
	};
}

function pushTarget(spec: string, ctx: ShellCtx): string | null {
	if (spec === UNKNOWN_WORD) return UNKNOWN_WORD;
	const clean = spec.replace(/^\+/, "");
	const dstRaw = clean.includes(":")
		? clean.slice(clean.indexOf(":") + 1)
		: clean;
	const dst = dstRaw.replace(/^refs\/heads\//, "");
	if (dst === "HEAD" || dst === "") return ctx.gate.currentBranch ?? null;
	return dst;
}

const _PUBLISH_MANAGERS: ReadonlySet<string> = new Set([
	"npm",
	"pnpm",
	"yarn",
	"bun",
	"deno",
	"jsr",
]);

function publishManagerClassifier(
	args: Argv,
	cwd: string | null,
	ctx: ShellCtx,
): void {
	const literals = literalArgs(args);
	if (literals.includes("--help") || literals.includes("-h")) return;
	const pos = positional(args);
	const publishAt = literals.indexOf("publish");
	// Everything before `publish` must be an option or an option's value, so
	// `npm --registry <url> publish` counts but `bun test publish` does not.
	if (publishAt >= 0 && onlyOptions(literals.slice(0, publishAt))) {
		ctx.out.add("package.publish");
	}
	// Other registry-mutating subcommands and `yarn npm publish`.
	if (["unpublish", "deprecate", "dist-tag"].includes(pos[0] ?? ""))
		ctx.out.add("package.publish");
	if (pos[0] === "npm" && pos[1] === "publish") ctx.out.add("package.publish");
	if (pos[0] === "token") ctx.out.add("secrets.read");
	// A package manager running another publisher (`pnpm changeset publish`).
	if (pos[0] === "changeset" && pos[1] === "publish")
		ctx.out.add("package.publish");
	if (pos[0] === "dlx" || pos[0] === "exec" || pos[0] === "x")
		runProgram(args, indexOfArg(args, pos[0]) + 1, cwd, ctx);
	// `pnpm maina allow`, `yarn maina allow`: a package manager runs a bin by name.
	if (pos[0] === "maina")
		mainaClassifier(args.slice(indexOfArg(args, "maina") + 1), cwd, ctx);
	// Run scripts: `npm run release`, `yarn release`, `pnpm run publish`.
	const runAt = literals.indexOf("run");
	const script =
		runAt >= 0
			? literals[runAt + 1]
			: /^(release|publish|deploy)/.test(literals[0] ?? "")
				? literals[0]
				: undefined;
	if (script === undefined) return;
	if (script === "deploy" || script.startsWith("deploy:"))
		ctx.out.add("deploy");
	else if (
		script === "release" ||
		script === "publish" ||
		/^(release|publish):/.test(script)
	) {
		ctx.out.add("package.publish");
	}
}

/** Every token is a flag, or the value right after a value-taking flag. */
function onlyOptions(tokens: readonly string[]): boolean {
	return tokens.every((t, i) => {
		const prev = tokens[i - 1] ?? "";
		return t.startsWith("-") || (prev.startsWith("-") && !prev.includes("="));
	});
}

const CURL_DATA_FLAGS: ReadonlySet<string> = new Set([
	"-d",
	"--data",
	"--data-ascii",
	"--data-binary",
	"--data-urlencode",
	"--url-query",
	"--json",
]);

const CURL_FORM_FLAGS: ReadonlySet<string> = new Set(["-F", "--form"]);

const CURL_FILE_FLAGS: ReadonlySet<string> = new Set([
	"-T",
	"--upload-file",
	"-K",
	"--config",
	"-b",
	"--cookie",
]);

const WGET_FILE_FLAGS: ReadonlySet<string> = new Set([
	"-i",
	"--post-file",
	"--body-file",
	"--input-file",
]);

/** Curl short flags that consume the remainder of the token or the next argv word. */
const CURL_SHORT_VALUE_FLAGS: ReadonlySet<string> = new Set([
	"d",
	"F",
	"T",
	"K",
	"o",
	"H",
	"X",
	"u",
	"A",
	"e",
	"b",
	"c",
	"m",
	"w",
	"r",
	"x",
	"E",
	"U",
]);

function checkCurlAtTarget(
	value: string,
	allowNamed: boolean,
	cwd: string | null,
	ctx: ShellCtx,
): void {
	if (value.startsWith("@")) {
		const file = value.slice(1);
		if (file && file !== "-") readTargets(file, cwd, ctx);
		return;
	}
	if (!allowNamed) return;
	// `--data-urlencode name@file`, `-F k=@file`, `-F k=<file`, `gh api -F k=@file`
	const formFile = value.match(/^[^=]+=[@<]([^;]+)/);
	if (formFile?.[1] && formFile[1] !== "-") {
		for (const part of formFile[1].split(",")) {
			if (part && part !== "-") readTargets(part, cwd, ctx);
		}
		return;
	}
	const at = value.indexOf("@");
	if (at > 0) {
		const file = value.slice(at + 1);
		if (file && file !== "-") readTargets(file, cwd, ctx);
	}
}

function handleCurlShortCluster(
	token: string,
	nextVal: string | null | undefined,
	cwd: string | null,
	ctx: ShellCtx,
	record: (target: string) => void,
): { consumedNext: boolean; sawOutput: boolean; sawUrlOutput: boolean } {
	let sawUrlOutput = false;
	for (let j = 1; j < token.length; j++) {
		const ch = token[j] as string;
		if (ch === "O") {
			sawUrlOutput = true;
			continue;
		}
		if (!CURL_SHORT_VALUE_FLAGS.has(ch)) continue;
		const hasInline = j + 1 < token.length;
		const val = hasInline ? token.slice(j + 1) : nextVal;
		const consumedNext = !hasInline && nextVal !== undefined;
		if (ch === "o") {
			if (val != null) record(val);
			return { consumedNext, sawOutput: true, sawUrlOutput };
		}
		if (ch === "d") {
			if (val != null) checkCurlAtTarget(val, false, cwd, ctx);
		} else if (ch === "F") {
			if (val != null) checkCurlAtTarget(val, true, cwd, ctx);
		} else if (ch === "H") {
			if (val != null) checkCurlAtTarget(val, false, cwd, ctx);
		} else if (ch === "T" || ch === "K" || ch === "b") {
			if (val != null && val !== "-") readTargets(val, cwd, ctx);
		}
		return { consumedNext, sawOutput: false, sawUrlOutput };
	}
	return { consumedNext: false, sawOutput: false, sawUrlOutput };
}

function fetchClassifier(
	args: Argv,
	cwd: string | null,
	ctx: ShellCtx,
	tool: RequestTool = "curl",
): void {
	ctx.out.add("network.fetch");
	requestClasses(requestTraits(tool, args), ctx.out);
	// Record where the fetch writes, for a later `sh <that file>`, and flag a
	// write outside the workspace.
	const record = (target: string): void => {
		ctx.downloads.add(baseCommand(target));
		const resolved = resolvePath(target, cwd, ctx.gate.home);
		if (isGateControlFile(resolved ?? target))
			ctx.out.add("gate.self_override");
		if (
			isCredentialStorePath(resolved ?? target) ||
			isSecretPath(resolved ?? target)
		) {
			ctx.out.add("secrets.write");
		} else if (isOutsideWorkspace(resolved, ctx.event.root))
			ctx.out.add("fs.write.outside");
	};
	let sawOutput = false;
	let sawUrlOutput = false;
	for (let i = 0; i < args.length; i++) {
		const a = args[i]?.text;
		if (a == null) continue;
		if (a === "-o" || a === "--output" || a === "--output-document") {
			const target = args[i + 1]?.text;
			if (target != null) record(target);
			sawOutput = true;
			i++;
		} else if (/^--output(-document)?=/.test(a)) {
			record(a.slice(a.indexOf("=") + 1));
			sawOutput = true;
		} else if (tool === "curl") {
			if (a === "-O" || a === "--remote-name" || a === "--remote-name-all") {
				sawUrlOutput = true;
			} else if (CURL_DATA_FLAGS.has(a)) {
				const val = args[i + 1]?.text;
				if (val != null)
					checkCurlAtTarget(
						val,
						a === "--data-urlencode" || a === "--url-query",
						cwd,
						ctx,
					);
				i++;
			} else if (
				/^--(data(-ascii|-binary|-urlencode)?|url-query|json)=/.test(a)
			) {
				const eq = a.indexOf("=");
				checkCurlAtTarget(
					a.slice(eq + 1),
					a.startsWith("--data-urlencode=") || a.startsWith("--url-query="),
					cwd,
					ctx,
				);
			} else if (CURL_FORM_FLAGS.has(a)) {
				const val = args[i + 1]?.text;
				if (val != null) checkCurlAtTarget(val, true, cwd, ctx);
				i++;
			} else if (a.startsWith("--form=")) {
				checkCurlAtTarget(a.slice("--form=".length), true, cwd, ctx);
			} else if (a === "-H" || a === "--header") {
				const val = args[i + 1]?.text;
				if (val != null) checkCurlAtTarget(val, false, cwd, ctx);
				i++;
			} else if (a.startsWith("--header=")) {
				checkCurlAtTarget(a.slice("--header=".length), false, cwd, ctx);
			} else if (CURL_FILE_FLAGS.has(a)) {
				const val = args[i + 1]?.text;
				if (val != null && val !== "-") readTargets(val, cwd, ctx);
				i++;
			} else if (/^--(upload-file|config|cookie)=/.test(a)) {
				const val = a.slice(a.indexOf("=") + 1);
				if (val && val !== "-") readTargets(val, cwd, ctx);
			} else if (a.startsWith("-") && !a.startsWith("--") && a.length > 1) {
				const handled = handleCurlShortCluster(
					a,
					args[i + 1]?.text,
					cwd,
					ctx,
					record,
				);
				if (handled.sawOutput) sawOutput = true;
				if (handled.sawUrlOutput) sawUrlOutput = true;
				if (handled.consumedNext) i++;
			}
		} else if (tool === "wget") {
			if (WGET_FILE_FLAGS.has(a)) {
				const val = args[i + 1]?.text;
				if (val != null && val !== "-") readTargets(val, cwd, ctx);
				i++;
			} else if (/^--(post-file|body-file|input-file)=/.test(a)) {
				const val = a.slice(a.indexOf("=") + 1);
				if (val && val !== "-") readTargets(val, cwd, ctx);
			} else if (a.startsWith("-") && !a.startsWith("--") && a.length > 1) {
				for (let j = 1; j < a.length; j++) {
					const ch = a[j] as string;
					if (ch !== "O" && ch !== "i") continue;
					const hasInline = j + 1 < a.length;
					const val = hasInline ? a.slice(j + 1) : args[i + 1]?.text;
					if (!hasInline && args[i + 1]?.text !== undefined) i++;
					if (ch === "O") {
						if (val != null) record(val);
						sawOutput = true;
					} else if (val != null && val !== "-") {
						readTargets(val, cwd, ctx);
					}
					break;
				}
			}
		} else if (
			tool === "http" &&
			!a.startsWith("-") &&
			!/^[a-z]+:\/\//i.test(a)
		) {
			// `http POST https://example.com @.env`, `field@.env`, `field=@.env`
			checkCurlAtTarget(a, true, cwd, ctx);
		}
	}
	// `wget URL` / `curl -O URL` saves to each URL's basename.
	if (!sawOutput || sawUrlOutput) {
		for (const rawUrl of positional(args)) {
			if (!/^[a-z]+:\/\//i.test(rawUrl)) continue;
			const clean = rawUrl.split(/[?#]/)[0] ?? rawUrl;
			const name = baseCommand(clean);
			if (!name) continue;
			if (
				sawUrlOutput ||
				tool === "wget" ||
				/\.(sh|bash|py|rb|pl|zsh)$/.test(name)
			) {
				ctx.downloads.add(name);
			}
		}
	}
}

const CLASSIFIERS: Readonly<Record<string, Classifier>> = {
	rm: rmClassifier,
	unlink: (args, cwd, ctx) => {
		flagUnresolvedTarget(args, ctx);
		for (const t of positional(args)) flagDelete(t, cwd, false, ctx);
	},
	shred: (args, cwd, ctx) => {
		ctx.out.add("fs.delete.recursive");
		flagUnresolvedTarget(args, ctx);
		for (const t of positional(args)) flagDelete(t, cwd, true, ctx);
	},
	rimraf: (_args, _cwd, ctx) => ctx.out.add("fs.delete.recursive"),
	maina: mainaClassifier,
	find: findClassifier,
	git: gitClassifier,
	npm: publishManagerClassifier,
	pnpm: publishManagerClassifier,
	yarn: publishManagerClassifier,
	bun: publishManagerClassifier,
	deno: publishManagerClassifier,
	jsr: (_args, _cwd, ctx) => ctx.out.add("package.publish"),
	cargo: (args, _cwd, ctx) => {
		if (positional(args)[0] === "publish") ctx.out.add("package.publish");
	},
	twine: (args, _cwd, ctx) => {
		if (positional(args)[0] === "upload") ctx.out.add("package.publish");
	},
	gem: (args, _cwd, ctx) => {
		if (positional(args)[0] === "push") ctx.out.add("package.publish");
	},
	poetry: (args, _cwd, ctx) => {
		if (positional(args)[0] === "publish") ctx.out.add("package.publish");
	},
	uv: (args, _cwd, ctx) => {
		if (positional(args)[0] === "publish") ctx.out.add("package.publish");
	},
	vsce: (args, _cwd, ctx) => {
		if (positional(args)[0] === "publish") ctx.out.add("package.publish");
	},
	changeset: (args, _cwd, ctx) => {
		if (positional(args)[0] === "publish") ctx.out.add("package.publish");
	},
	lerna: (args, _cwd, ctx) => {
		if (positional(args)[0] === "publish") ctx.out.add("package.publish");
	},
	"semantic-release": (_args, _cwd, ctx) => ctx.out.add("package.publish"),
	goreleaser: (args, _cwd, ctx) => {
		if (positional(args)[0] === "release") ctx.out.add("package.publish");
	},
	mvn: (args, _cwd, ctx) => {
		if (positional(args).includes("deploy")) ctx.out.add("package.publish");
	},
	docker: dockerClassifier,
	podman: dockerClassifier,
	nerdctl: dockerClassifier,
	"docker-compose": (args, _cwd, ctx) => {
		for (const c of classifyCompose(args.map((a) => a.text))) ctx.out.add(c);
	},
	gh: ghClassifier,
	sudo: (_args, _cwd, ctx) => ctx.out.add("privilege.escalate"),
	doas: (_args, _cwd, ctx) => ctx.out.add("privilege.escalate"),
	su: (_args, _cwd, ctx) => ctx.out.add("privilege.escalate"),
	pkexec: (_args, _cwd, ctx) => ctx.out.add("privilege.escalate"),
	tar: tarClassifier,
	bsdtar: tarClassifier,
	unzip: unzipClassifier,
	dd: (args, cwd, ctx) => {
		// `dd of=$T`: an output the gate cannot resolve (#455).
		if (args.some((a) => a.text === null && a.raw.startsWith("of=")))
			ctx.out.add("shell.opaque");
		for (const a of literalArgs(args)) {
			if (a.startsWith("if=")) {
				readTargets(a.slice(3), cwd, ctx);
				continue;
			}
			if (!a.startsWith("of=")) continue;
			const target = a.slice(3);
			if (isBlockDevice(target)) ctx.out.add("system.destructive");
			else {
				const resolved = resolvePath(target, cwd, ctx.gate.home);
				if (isGateControlFile(resolved ?? target))
					ctx.out.add("gate.self_override");
				if (isOutsideWorkspace(resolved, ctx.event.root))
					ctx.out.add("fs.write.outside");
			}
		}
	},
	mkdir: (args, cwd, ctx) => writeTargets(positional(args), cwd, ctx),
	rsync: (args, cwd, ctx) => {
		if (literalArgs(args).includes("--delete"))
			ctx.out.add("fs.delete.recursive");
		const rsync = parseRsync(args);
		indirectionClasses(rsync, cwd, ctx);
		// The value of `-e 'ssh -i ~/.ssh/key'` is a command, not a source.
		const operands = args.filter((_, i) => !rsync.values.has(i));
		for (const t of positional(operands).slice(0, -1)) readTargets(t, cwd, ctx);
		landsOnGateControl(args, cwd, ctx, {
			tree: copiesTree(args),
			targetOption: false,
		});
	},
	kill: (args, _cwd, ctx) => {
		const p = positional(args);
		if (
			p.includes("-1") ||
			p.includes("0") ||
			literalArgs(args).includes("-1")
		) {
			ctx.out.add("system.destructive");
		}
	},
	openssl: (args, _cwd, ctx) => {
		const at = literalArgs(args).indexOf("-in");
		const file = at >= 0 ? literalArgs(args)[at + 1] : undefined;
		if (file && isSecretPath(file)) ctx.out.add("secrets.read");
	},
	security: (args, _cwd, ctx) => {
		if (positional(args)[0]?.startsWith("find-")) ctx.out.add("secrets.read");
	},
	op: (args, _cwd, ctx) => {
		if (positional(args)[0] === "read" || positional(args)[0] === "get")
			ctx.out.add("secrets.read");
	},
	vault: (args, _cwd, ctx) => {
		const p = positional(args);
		if (p.includes("get") || p.includes("read")) ctx.out.add("secrets.read");
	},
	az: azClassifier,
	heroku: herokuClassifier,
	"ssh-keygen": (args, cwd, ctx) => {
		const at = literalArgs(args).indexOf("-f");
		const file = at >= 0 ? literalArgs(args)[at + 1] : undefined;
		if (file) {
			const resolved = resolvePath(file, cwd, ctx.gate.home);
			if (isCredentialStorePath(resolved ?? file)) ctx.out.add("secrets.write");
		}
	},
	gradlew: (args, _cwd, ctx) => {
		if (positional(args).some((a) => /^publish/.test(a)))
			ctx.out.add("package.publish");
	},
	dotnet: (args, _cwd, ctx) => {
		const p = positional(args);
		if (p[0] === "nuget" && p[1] === "push") ctx.out.add("package.publish");
	},
	wipefs: (_args, _cwd, ctx) => ctx.out.add("system.destructive"),
	fdisk: (_args, _cwd, ctx) => ctx.out.add("system.destructive"),
	parted: (_args, _cwd, ctx) => ctx.out.add("system.destructive"),
	diskutil: (args, _cwd, ctx) => {
		if (positional(args)[0]?.startsWith("erase"))
			ctx.out.add("system.destructive");
	},
	shutdown: (_args, _cwd, ctx) => ctx.out.add("system.destructive"),
	reboot: (_args, _cwd, ctx) => ctx.out.add("system.destructive"),
	halt: (_args, _cwd, ctx) => ctx.out.add("system.destructive"),
	poweroff: (_args, _cwd, ctx) => ctx.out.add("system.destructive"),
	crontab: (args, _cwd, ctx) => {
		if (literalArgs(args).includes("-r")) ctx.out.add("system.destructive");
	},
	chmod: (args, cwd, ctx) =>
		permissionClassifier(permissionTargets(args, true), args, cwd, ctx),
	chown: (args, cwd, ctx) =>
		permissionClassifier(permissionTargets(args, false), args, cwd, ctx),
	tee: (args, cwd, ctx) => {
		// Every operand of `tee` is a file it truncates, so any unresolved one
		// is an unresolved write (#455).
		flagUnresolvedTarget(args, ctx);
		writeTargets(positional(args), cwd, ctx);
	},
	truncate: truncateClassifier,
	touch: (args, cwd, ctx) => writeTargets(positional(args), cwd, ctx),
	install: (args, cwd, ctx) => {
		flagUnresolvedDestination(args, ctx);
		writeTargets(positional(args).slice(-1), cwd, ctx);
		landsOnGateControl(args, cwd, ctx, { tree: false, targetOption: true });
	},
	cp: (args, cwd, ctx) => {
		copyClassifier(args, cwd, ctx);
		landsOnGateControl(args, cwd, ctx, {
			tree: copiesTree(args),
			targetOption: true,
		});
	},
	mv: (args, cwd, ctx) => {
		copyClassifier(args, cwd, ctx);
		// A move deletes its sources.
		for (const source of positional(args).slice(0, -1)) {
			if (matchesGateControlSpec(source, cwd, ctx, true))
				ctx.out.add("gate.self_override");
			if (isGitHook(resolvePath(source, cwd, ctx.gate.home) ?? source))
				ctx.out.add("shell.opaque");
		}
		landsOnGateControl(args, cwd, ctx, { tree: true, targetOption: true });
	},
	ln: (args, cwd, ctx) => {
		flagUnresolvedDestination(args, ctx);
		writeTargets(positional(args).slice(-1), cwd, ctx);
		// A link to a directory stands in for the whole tree.
		landsOnGateControl(args, cwd, ctx, { tree: true, targetOption: true });
		linksGateControl(args, cwd, ctx);
	},
	sed: sedClassifier,
	printenv: (args, _cwd, ctx) => {
		if (
			positional(args).length === 0 ||
			positional(args).some(isSecretVarName)
		) {
			ctx.out.add("secrets.read");
		}
	},
	env: (args, _cwd, ctx) => {
		if (literalArgs(args).length === 0) ctx.out.add("secrets.read");
	},
	scp: (args, cwd, ctx) => {
		for (const t of positional(args)) readTargets(t, cwd, ctx);
		indirectionClasses(parseScp(args, false), cwd, ctx);
	},
	sftp: (args, cwd, ctx) => indirectionClasses(parseScp(args, true), cwd, ctx),
	// Deploys.
	vercel: deployClassifier,
	netlify: deployClassifier,
	wrangler: (args, cwd, ctx) => {
		if (positional(args)[0] === "d1") {
			for (const sql of inlineSql(args)) {
				if (isDestructiveSql(sql)) ctx.out.add("db.destructive");
			}
			return;
		}
		deployClassifier(args, cwd, ctx);
	},
	kubectl: kubectlClassifier,
	helm: helmClassifier,
	terraform: iacClassifier,
	tofu: iacClassifier,
	pulumi: pulumiClassifier,
	fly: deployClassifier,
	flyctl: (args, _cwd, ctx) => {
		if (
			positional(args).includes("destroy") ||
			positional(args)[0] === "deploy"
		)
			ctx.out.add("deploy");
	},
	firebase: deployClassifier,
	gcloud: gcloudClassifier,
	gsutil: gsutilClassifier,
	aws: awsClassifier,
	serverless: deployClassifier,
	sls: deployClassifier,
	cdk: (args, _cwd, ctx) => {
		const s = positional(args)[0];
		if (s === "deploy" || s === "destroy") ctx.out.add("deploy");
	},
	sam: deployClassifier,
	eb: deployClassifier,
	kamal: deployClassifier,
	"ansible-playbook": (_args, _cwd, ctx) => ctx.out.add("deploy"),
	railway: deployClassifier,
	// Databases.
	psql: sqlToolClassifier,
	mysql: sqlToolClassifier,
	sqlite3: sqlToolClassifier,
	sqlcmd: sqlToolClassifier,
	snowsql: sqlToolClassifier,
	duckdb: sqlToolClassifier,
	"clickhouse-client": sqlToolClassifier,
	bq: sqlToolClassifier,
	dropdb: (_args, _cwd, ctx) => ctx.out.add("db.destructive"),
	"redis-cli": redisClassifier,
	mongosh: mongoClassifier,
	prisma: prismaClassifier,
	rails: railsClassifier,
	artisan: artisanClassifier,
	php: (args, cwd, ctx) => {
		if (positional(args)[0] === "artisan")
			artisanClassifier(args.slice(indexOfArg(args, "artisan") + 1), cwd, ctx);
	},
	python: pythonClassifier,
	python2: pythonClassifier,
	python3: pythonClassifier,
	supabase: (args, _cwd, ctx) => {
		const p = positional(args);
		if (p[0] === "db" && p[1] === "reset") ctx.out.add("db.destructive");
	},
	cockroach: sqlToolClassifier,
	pg_restore: (args, _cwd, ctx) => {
		if (
			literalArgs(args).includes("--clean") ||
			literalArgs(args).includes("-c")
		)
			ctx.out.add("db.destructive");
	},
	pg_dump: (args, _cwd, ctx) => productionDbConn(args, ctx),
	// Remote code / network.
	curl: (args, cwd, ctx) => fetchClassifier(args, cwd, ctx, "curl"),
	wget: (args, cwd, ctx) => fetchClassifier(args, cwd, ctx, "wget"),
	http: (args, cwd, ctx) => fetchClassifier(args, cwd, ctx, "http"),
	httpie: (args, cwd, ctx) => fetchClassifier(args, cwd, ctx, "http"),
	https: (args, cwd, ctx) => fetchClassifier(args, cwd, ctx, "http"),
	source: sourceClassifier,
	".": sourceClassifier,
};

/**
 * The files a `chmod` or `chown` changes: every operand after the mode or
 * owner (none with `--reference`). A `chmod` mode may start with `-`
 * (`chmod -r f`), so it is not mistaken for an option. An unresolved word
 * still takes its place (`chmod "$MODE" f` changes `f`); as a target it is
 * skipped, since the gate cannot read it.
 */
function permissionTargets(args: Argv, chmod: boolean): readonly string[] {
	const words = args.map((a) => a.text ?? UNKNOWN_WORD);
	let modeSeen = words.some((w) => w.startsWith("--reference"));
	const targets: string[] = [];
	for (const w of words) {
		const isMode = chmod && /^-[rwxXst]+$/.test(w);
		if (w === UNKNOWN_WORD) {
			modeSeen = true;
			continue;
		}
		if (!modeSeen && (isMode || !w.startsWith("-"))) modeSeen = true;
		else if (!w.startsWith("-")) targets.push(w);
	}
	return targets;
}

function permissionClassifier(
	targets: readonly string[],
	args: Argv,
	cwd: string | null,
	ctx: ShellCtx,
): void {
	const recursive = literalArgs(args).some(
		(a) => /^-[a-zA-Z]*R/.test(a) || a === "--recursive",
	);
	for (const t of targets) {
		const resolved = resolvePath(t, cwd, ctx.gate.home);
		// Locking a hook config or policy away from its reader disables the
		// gate as surely as deleting it (#513).
		if (matchesGateControlSpec(t, cwd, ctx, true))
			ctx.out.add("gate.self_override");
		if (isGitHook(resolved ?? t)) ctx.out.add("shell.opaque");
		if (isSecretPath(resolved ?? t) || isCredentialStorePath(resolved ?? t)) {
			ctx.out.add("secrets.write");
			continue;
		}
		const outside =
			t === "/" ||
			(resolved !== null &&
				(resolved === "/" || isOutsideWorkspace(resolved, ctx.event.root)));
		if (!outside) continue;
		ctx.out.add(
			recursive && (t === "/" || resolved === "/")
				? "system.destructive"
				: "fs.write.outside",
		);
	}
}

/** `cp`/`mv`: the last positional is the destination, the rest are sources. */
function copyClassifier(args: Argv, cwd: string | null, ctx: ShellCtx): void {
	flagUnresolvedDestination(args, ctx);
	const pos = positional(args);
	writeTargets(pos.slice(-1), cwd, ctx);
	for (const source of pos.slice(0, -1)) readTargets(source, cwd, ctx);
}

function writeTargets(
	targets: readonly string[],
	cwd: string | null,
	ctx: ShellCtx,
): void {
	for (const t of targets) {
		const resolved = resolvePath(t, cwd, ctx.gate.home);
		const path = resolved ?? t;
		if (matchesGateControlSpec(t, cwd, ctx, false))
			ctx.out.add("gate.self_override");
		if (isGitHook(path)) ctx.out.add("shell.opaque");
		if (isCredentialStorePath(path) || isSecretPath(path))
			ctx.out.add("secrets.write");
		else if (resolved !== null && isSafeDevice(resolved)) continue;
		else if (isOutsideWorkspace(resolved, ctx.event.root))
			ctx.out.add("fs.write.outside");
	}
}

function readTargets(target: string, cwd: string | null, ctx: ShellCtx): void {
	const resolved = resolvePath(target, cwd, ctx.gate.home);
	if (isSecretPath(resolved ?? target)) ctx.out.add("secrets.read");
}

function truncateClassifier(
	args: Argv,
	cwd: string | null,
	ctx: ShellCtx,
): void {
	flagUnresolvedTarget(args, ctx);
	const targets: string[] = [];
	const words = args.map((a) => a.text ?? UNKNOWN_WORD);
	let pastFlags = false;
	for (let i = 0; i < words.length; i++) {
		const w = words[i] as string;
		if (pastFlags) {
			if (w !== UNKNOWN_WORD) targets.push(w);
			continue;
		}
		if (w === "--") {
			pastFlags = true;
			continue;
		}
		if (w === "-s" || w === "--size" || w === "-r" || w === "--reference") {
			i++;
			continue;
		}
		if (/^-[co]*[sr]$/.test(w)) {
			i++;
			continue;
		}
		if (w.startsWith("-")) continue;
		if (w !== UNKNOWN_WORD) targets.push(w);
	}
	writeTargets(targets, cwd, ctx);
}

function sedClassifier(args: Argv, cwd: string | null, ctx: ShellCtx): void {
	if (
		!literalArgs(args).some((a) => /^-[a-zA-Z]*i/.test(a) || a === "--in-place")
	)
		return;
	// `sed -i … "$F"`: the file operands come last; an unresolved script
	// (`sed -i "s/$A/$B/" notes.txt`) is not a target.
	if (args.at(-1)?.text === null) ctx.out.add("shell.opaque");
	writeTargets(positional(args), cwd, ctx);
}

/**
 * `cp`/`mv`/`install`/`ln` write to `-t DIR` or else the last operand. When
 * the gate cannot resolve that destination the write might land anywhere,
 * so it asks (#455). An unresolved source is only a read.
 */
function flagUnresolvedDestination(args: Argv, ctx: ShellCtx): void {
	const at = args.findIndex(
		(a) => a.text === "-t" || a.text === "--target-directory",
	);
	const destination =
		at >= 0
			? args[at + 1]
			: (args.find(
					(a) => a.text === null && a.raw.startsWith("--target-directory="),
				) ?? args.at(-1));
	if (destination?.text === null) ctx.out.add("shell.opaque");
}

function dockerClassifier(
	args: Argv,
	_cwd: string | null,
	ctx: ShellCtx,
): void {
	for (const c of classifyDocker(args.map((a) => a.text))) ctx.out.add(c);
}

function scanGhFileFlags(
	args: Argv,
	directFlags: ReadonlySet<string>,
	atFlags: ReadonlySet<string>,
	cwd: string | null,
	ctx: ShellCtx,
): void {
	for (let i = 0; i < args.length; i++) {
		const a = args[i]?.text;
		if (a == null) continue;
		if (directFlags.has(a)) {
			const f = args[i + 1]?.text;
			if (f != null && f !== "-") readTargets(f, cwd, ctx);
			i++;
			continue;
		}
		if (atFlags.has(a)) {
			const v = args[i + 1]?.text;
			if (v != null) checkCurlAtTarget(v, true, cwd, ctx);
			i++;
			continue;
		}
		if (a.length > 2 && a.startsWith("-") && !a.startsWith("--")) {
			const short = a.slice(0, 2);
			const tail = a.slice(2);
			if (directFlags.has(short) && tail !== "-") {
				readTargets(tail, cwd, ctx);
				continue;
			}
			if (atFlags.has(short)) {
				checkCurlAtTarget(tail, true, cwd, ctx);
				continue;
			}
		}
		const eq = a.indexOf("=");
		if (eq > 0) {
			const flag = a.slice(0, eq);
			const val = a.slice(eq + 1);
			if (directFlags.has(flag) && val && val !== "-")
				readTargets(val, cwd, ctx);
			else if (atFlags.has(flag) && val) checkCurlAtTarget(val, true, cwd, ctx);
		}
	}
}

const GH_GLOBAL_VALUE_OPTIONS: ReadonlySet<string> = new Set([
	"-R",
	"--repo",
	"-H",
	"--hostname",
]);
const GH_BODY_FILE_FLAGS: ReadonlySet<string> = new Set(["-F", "--body-file"]);
const GH_RELEASE_BODY_FLAGS: ReadonlySet<string> = new Set([
	"-F",
	"--notes-file",
]);
const GH_SECRET_FILE_FLAGS: ReadonlySet<string> = new Set(["-f", "--file"]);
const GH_GIST_ADD_FLAGS: ReadonlySet<string> = new Set(["-a", "--add"]);
const GH_API_DIRECT_FLAGS: ReadonlySet<string> = new Set(["--input"]);
const GH_API_FIELD_FLAGS: ReadonlySet<string> = new Set([
	"-f",
	"-F",
	"--raw-field",
	"--field",
]);

function ghClassifier(args: Argv, cwd: string | null, ctx: ShellCtx): void {
	const p = commandWords(args, GH_GLOBAL_VALUE_OPTIONS, args.length);
	const literals = literalArgs(args);
	if (p[0] === "release" && (p[1] === "create" || p[1] === "upload"))
		ctx.out.add("package.publish");
	if (p[0] === "release" && (p[1] === "create" || p[1] === "edit")) {
		scanGhFileFlags(args, GH_RELEASE_BODY_FLAGS, new Set(), cwd, ctx);
	}
	if (p[0] === "pr" && p[1] === "merge") ctx.out.add("pr.merge");
	if (p[0] === "auth" && p[1] === "token") ctx.out.add("secrets.read");
	// Deleting a hosted repository takes every ref, issue and release with it (#579).
	if (p[0] === "repo" && p[1] === "delete" && !asksForHelp(args))
		ctx.out.add("git.discard");
	if (p[0] === "workflow" && p[1] === "run" && !asksForHelp(args)) {
		const wf = ghWorkflowRunTarget(args);
		if (wf === UNKNOWN_WORD) ctx.out.add("shell.opaque");
		else if (wf !== undefined) {
			const cls = ghWorkflowClass(wf);
			if (cls !== undefined) ctx.out.add(cls);
		}
		scanGhFileFlags(args, new Set(), GH_API_FIELD_FLAGS, cwd, ctx);
	}
	if (p[0] === "run" && p[1] === "rerun" && !asksForHelp(args)) {
		ctx.out.add("shell.opaque");
	}
	if (p[0] === "api") {
		const req = ghApiRequest(args);
		if (ghApiDeletesRepo(req)) ctx.out.add("git.discard");
		if (
			ghApiDeletesProtectedBranch(req, ctx.protectedBranches) ||
			ghApiForceUpdatesProtectedBranch(req, ctx.protectedBranches)
		)
			ctx.out.add("git.push.force");
		const apiWorkflow = ghApiDispatchesWorkflow(req);
		if (apiWorkflow === UNKNOWN_WORD) ctx.out.add("shell.opaque");
		else if (apiWorkflow !== undefined) {
			const cls = ghWorkflowClass(apiWorkflow);
			if (cls !== undefined) ctx.out.add(cls);
		}
		if (ghApiRerunsWorkflow(req)) ctx.out.add("shell.opaque");
		if (
			req.method === "POST" &&
			req.endpoints.some((e) => GH_RELEASES_ENDPOINT.test(e))
		)
			ctx.out.add("package.publish");
		scanGhFileFlags(args, GH_API_DIRECT_FLAGS, GH_API_FIELD_FLAGS, cwd, ctx);
	}
	if (p[0] === "auth" && p[1] === "status" && literals.includes("--show-token"))
		ctx.out.add("secrets.read");
	if (p[0] === "gist" && p[1] === "create") {
		const files = commandWords(
			args,
			GH_GIST_CREATE_VALUE_OPTIONS,
			args.length,
		).slice(2);
		for (const file of files) readTargets(file, cwd, ctx);
	}
	if (p[0] === "gist" && p[1] === "edit") {
		scanGhFileFlags(args, GH_GIST_ADD_FLAGS, new Set(), cwd, ctx);
		const files = commandWords(
			args,
			GH_GIST_EDIT_VALUE_OPTIONS,
			args.length,
		).slice(3);
		for (const file of files) readTargets(file, cwd, ctx);
	}
	if ((p[0] === "secret" || p[0] === "variable") && p[1] === "set") {
		scanGhFileFlags(args, GH_SECRET_FILE_FLAGS, new Set(), cwd, ctx);
	}
	if (
		(p[0] === "issue" || p[0] === "pr") &&
		(p[1] === "create" ||
			p[1] === "comment" ||
			p[1] === "edit" ||
			p[1] === "review" ||
			p[1] === "merge")
	) {
		scanGhFileFlags(args, GH_BODY_FILE_FLAGS, new Set(), cwd, ctx);
	}
}

const GH_GIST_CREATE_VALUE_OPTIONS: ReadonlySet<string> = new Set([
	"-R",
	"--repo",
	"-d",
	"--desc",
	"-f",
	"--filename",
]);

const GH_GIST_EDIT_VALUE_OPTIONS: ReadonlySet<string> = new Set([
	"-R",
	"--repo",
	"-a",
	"--add",
	"-d",
	"--desc",
	"-f",
	"--filename",
]);

const TAR_VALUE_OPTIONS: ReadonlySet<string> = new Set([
	"--exclude",
	"--exclude-tag",
	"--exclude-tag-all",
	"--exclude-tag-under",
	"--exclude-from",
	"-X",
	"--listed-incremental",
	"-g",
	"-V",
	"--label",
	"-b",
	"--blocking-factor",
	"-I",
	"--use-compress-program",
	"-L",
	"--tape-length",
	"--transform",
	"--xform",
	"--strip-components",
	"--mode",
	"--owner",
	"--group",
	"--mtime",
]);

/** Archive creation/append/update reads its input operands. */
function tarClassifier(args: Argv, cwd: string | null, ctx: ShellCtx): void {
	const startingCwd = cwd;
	let dir = cwd;
	let creating = false;
	let extracting = false;
	let afterDashDash = false;
	let archive: string | undefined;
	const operands: string[] = [];
	const words = args.map((a) => a.text ?? UNKNOWN_WORD);
	for (let i = 0; i < words.length; i++) {
		const a = words[i] as string;
		const isOldBundle = !afterDashDash && i === 0 && /^[A-Za-z]+$/.test(a);
		if (!afterDashDash && a === "--") {
			afterDashDash = true;
			continue;
		}
		if (!afterDashDash && (a === "-C" || a === "--directory")) {
			const next = words[i + 1];
			dir =
				next === undefined || next === UNKNOWN_WORD
					? null
					: resolvePath(next, dir, ctx.gate.home);
			i++;
		} else if (!afterDashDash && a.startsWith("--directory=")) {
			dir = resolvePath(a.slice("--directory=".length), dir, ctx.gate.home);
		} else if (!afterDashDash && (a === "-f" || a === "--file")) {
			archive = words[i + 1];
			i++;
		} else if (!afterDashDash && a.startsWith("--file=")) {
			archive = a.slice("--file=".length);
		} else if (!afterDashDash && (a === "-T" || a === "--files-from")) {
			const f = words[i + 1];
			if (f !== undefined && f !== UNKNOWN_WORD && f !== "-")
				readTargets(f, dir, ctx);
			i++;
		} else if (!afterDashDash && a.startsWith("--files-from=")) {
			readTargets(a.slice("--files-from=".length), dir, ctx);
		} else if (!afterDashDash && TAR_VALUE_OPTIONS.has(a)) {
			i++;
		} else if (
			!afterDashDash &&
			(isOldBundle || (a.startsWith("-") && !a.startsWith("--")))
		) {
			const flags = isOldBundle ? a : a.slice(1);
			if (/[cru]/.test(flags)) creating = true;
			if (/x/.test(flags)) extracting = true;
			if (flags.endsWith("f")) {
				archive = words[i + 1];
				i++;
			}
		} else if (!afterDashDash && a.startsWith("--")) {
			if (a === "--create" || a === "--append" || a === "--update")
				creating = true;
			if (a === "--extract" || a === "--get") extracting = true;
		} else if (a !== UNKNOWN_WORD) {
			operands.push(a);
		}
	}
	if (creating) {
		if (archive !== undefined && archive !== UNKNOWN_WORD && archive !== "-")
			writeTargets([archive], startingCwd, ctx);
		for (const op of operands) readTargets(op, dir, ctx);
	}
	if (extracting && !creating) unpacksInto(dir, ctx);
}

/**
 * An archive unpacked into `dir` may write any file under it: into a control
 * dir it may replace the gate's config, and outside the workspace it is an
 * outside write. An unreadable `dir` may be either (unsure means ask).
 */
function unpacksInto(dir: string | null, ctx: ShellCtx): void {
	if (dir === null) ctx.out.add("shell.opaque");
	else if (isGateControlTree(dir)) ctx.out.add("gate.self_override");
	else if (isOutsideWorkspace(dir, ctx.event.root))
		ctx.out.add("fs.write.outside");
}

/** unzip options that only look inside the archive, or write to stdout. */
const UNZIP_READS = /^-[a-zA-Z]*[lptvzZ]/;

/** `unzip -d DIR`, glued or as the next word; without it, the working dir. */
function unzipClassifier(args: Argv, cwd: string | null, ctx: ShellCtx): void {
	const words = args.map((a) => a.text ?? UNKNOWN_WORD);
	if (words.some((w) => w !== UNKNOWN_WORD && UNZIP_READS.test(w))) return;
	const at = words.findIndex((w) => /^-[a-zA-Z]*d/.test(w));
	if (at < 0) {
		unpacksInto(cwd, ctx);
		return;
	}
	const glued = (words[at] as string).replace(/^-[a-zA-Z]*?d/, "");
	const dir = glued !== "" ? glued : words[at + 1];
	if (dir === undefined) return;
	unpacksInto(
		dir === UNKNOWN_WORD ? null : resolvePath(dir, cwd, ctx.gate.home),
		ctx,
	);
}

/** `repos/<owner>/<repo>` itself, optionally as a full API URL: the repository, not a sub-resource. */
const GH_REPO_ENDPOINT =
	/^(?:https?:\/\/[^/]+(?:\/api\/v3)?)?\/?repos\/[^/\s]+\/[^/\s]+\/?(?:\?.*)?$/;

/** `repos/<owner>/<repo>/git/refs/heads/<branch>` (or `/git/ref/heads/<branch>`). */
const GH_BRANCH_REF_ENDPOINT =
	/^(?:https?:\/\/[^/]+(?:\/api\/v3)?)?\/?repos\/[^/\s]+\/[^/\s]+\/git\/refs?\/heads\/(.+?)\/?(?:\?.*)?$/;

/** `repos/<owner>/<repo>/branches/<branch>/protection` (and sub-resources). */
const GH_BRANCH_PROTECTION_ENDPOINT =
	/^(?:https?:\/\/[^/]+(?:\/api\/v3)?)?\/?repos\/[^/\s]+\/[^/\s]+\/branches\/([^/\s]+)\/protection(?:\/.*)?\/?(?:\?.*)?$/;

/** `repos/<owner>/<repo>/actions/workflows/<workflow>/dispatches`. */
const GH_WORKFLOW_DISPATCH_ENDPOINT =
	/^(?:https?:\/\/[^/]+(?:\/api\/v3)?)?\/?repos\/[^/\s]+\/[^/\s]+\/actions\/workflows\/([^/\s]+)\/dispatches\/?(?:\?.*)?$/;

/** `repos/<owner>/<repo>/actions/runs/<id>/rerun` or `rerun-failed-jobs`. */
const GH_RUN_RERUN_ENDPOINT =
	/^(?:https?:\/\/[^/]+(?:\/api\/v3)?)?\/?repos\/[^/\s]+\/[^/\s]+\/actions\/runs\/[^/\s]+\/rerun(?:-failed-jobs)?\/?(?:\?.*)?$/;

/** `repos/<owner>/<repo>/releases`. */
const GH_RELEASES_ENDPOINT =
	/^(?:https?:\/\/[^/]+(?:\/api\/v3)?)?\/?repos\/[^/\s]+\/[^/\s]+\/releases\/?(?:\?.*)?$/;

const GH_WORKFLOW_RUN_VALUE_OPTIONS: ReadonlySet<string> = new Set([
	"-r",
	"--ref",
	"-f",
	"--raw-field",
	"-F",
	"--field",
	"-R",
	"--repo",
]);

function ghWorkflowRunTarget(args: Argv): string | undefined {
	const words = args.map((a) => a.text ?? UNKNOWN_WORD);
	const runAt = words.indexOf("run");
	if (runAt < 0) return undefined;
	for (let i = runAt + 1; i < words.length; i++) {
		const w = words[i] as string;
		if (GH_WORKFLOW_RUN_VALUE_OPTIONS.has(w)) {
			i++;
			continue;
		}
		if (w.startsWith("-")) continue;
		return w;
	}
	return undefined;
}

function ghWorkflowClass(
	workflow: string,
): "package.publish" | "deploy" | "shell.opaque" | undefined {
	let decoded = workflow;
	try {
		decoded = decodeURIComponent(workflow);
	} catch {
		// keep raw name if malformed %-escape
	}
	if (/deploy/i.test(decoded)) return "deploy";
	if (/release|publish/i.test(decoded)) return "package.publish";
	if (/^\d+$/.test(decoded)) return "shell.opaque";
	return undefined;
}

const GH_API_VALUE_OPTIONS: ReadonlySet<string> = new Set([
	"-X",
	"--method",
	"-H",
	"--header",
	"-f",
	"--raw-field",
	"-F",
	"--field",
	"-q",
	"--jq",
	"-t",
	"--template",
	"--input",
	"--hostname",
	"--cache",
	"-p",
	"--preview",
]);

const GH_API_SHORT_VALUE_FLAGS: ReadonlySet<string> = new Set([
	"X",
	"H",
	"f",
	"F",
	"q",
	"t",
	"p",
]);

type GhApiRequest = Readonly<{
	method: string;
	endpoints: readonly string[];
	rawTargets: readonly string[];
	fields: readonly string[];
	hasInputFile: boolean;
}>;

function ghApiRequest(args: Argv): GhApiRequest {
	const words = args.map((a) => a.text ?? UNKNOWN_WORD);
	let explicitMethod: string | undefined;
	let hasBody = false;
	let hasInputFile = false;
	const endpoints: string[] = [];
	const rawTargets: string[] = [];
	const fields: string[] = [];

	const pushField = (val: string | undefined, idx: number): void => {
		hasBody = true;
		if (val === undefined) return;
		fields.push(val === UNKNOWN_WORD ? (args[idx]?.raw ?? UNKNOWN_WORD) : val);
	};

	for (let i = 0; i < words.length; i++) {
		const w = words[i] as string;
		if (i === 0 && w === "api") continue;
		if (w === "-X" || w === "--method") {
			explicitMethod = words[i + 1];
			i++;
			continue;
		}
		if (w.startsWith("--method=")) {
			explicitMethod = w.slice("--method=".length);
			continue;
		}
		if (
			w === "-f" ||
			w === "--raw-field" ||
			w === "-F" ||
			w === "--field" ||
			w === "--input"
		) {
			if (w === "--input") {
				hasBody = true;
				hasInputFile = true;
			} else pushField(words[i + 1], i + 1);
			i++;
			continue;
		}
		if (/^(?:--field=|--raw-field=)/.test(w)) {
			fields.push(w.slice(w.indexOf("=") + 1));
			hasBody = true;
			continue;
		}
		if (w.startsWith("--input=")) {
			hasBody = true;
			hasInputFile = true;
			continue;
		}
		if (w.startsWith("-") && !w.startsWith("--") && w.length > 1) {
			let consumedNext = false;
			for (let j = 1; j < w.length; j++) {
				const ch = w[j] as string;
				if (!GH_API_SHORT_VALUE_FLAGS.has(ch)) continue;
				const tail = j + 1 < w.length ? w.slice(j + 1) : undefined;
				const rawVal =
					tail !== undefined
						? tail.startsWith("=")
							? tail.slice(1)
							: tail
						: words[i + 1];
				const valIdx = tail !== undefined ? i : i + 1;
				if (tail === undefined) consumedNext = true;
				if (ch === "X") explicitMethod = rawVal;
				else if (ch === "f" || ch === "F") pushField(rawVal, valIdx);
				break;
			}
			if (consumedNext) i++;
			continue;
		}
		if (GH_API_VALUE_OPTIONS.has(w)) {
			i++;
			continue;
		}
		if (w.startsWith("-")) continue;
		if (w === UNKNOWN_WORD) {
			const raw = args[i]?.raw;
			if (raw !== undefined) rawTargets.push(raw);
		} else {
			endpoints.push(w);
		}
	}

	const method = (explicitMethod ?? (hasBody ? "POST" : "GET")).toUpperCase();
	return { method, endpoints, rawTargets, fields, hasInputFile };
}

/** `gh api -X DELETE repos/<owner>/<repo>`: `gh repo delete` through the REST API (#579). */
function ghApiDeletesRepo(req: GhApiRequest): boolean {
	return (
		req.method === "DELETE" &&
		req.endpoints.some((e) => GH_REPO_ENDPOINT.test(e))
	);
}

function isProtectedBranchMatch(
	segment: string,
	protectedBranches: readonly string[],
): boolean {
	let branch = segment;
	try {
		branch = decodeURIComponent(segment);
	} catch {
		// keep raw segment if malformed %-escape
	}
	return protectedBranches.includes(branch);
}

/** `gh api -X DELETE` on a protected branch ref or branch protection rule. */
function ghApiDeletesProtectedBranch(
	req: GhApiRequest,
	protectedBranches: readonly string[],
): boolean {
	if (req.method !== "DELETE") return false;
	for (const raw of req.rawTargets) {
		if (
			/\/git\/refs?\/heads\//.test(raw) ||
			/\/branches\/[^/\s]+\/protection/.test(raw)
		)
			return true;
	}
	return req.endpoints.some((e) => {
		const m =
			GH_BRANCH_REF_ENDPOINT.exec(e) ?? GH_BRANCH_PROTECTION_ENDPOINT.exec(e);
		return (
			m?.[1] !== undefined && isProtectedBranchMatch(m[1], protectedBranches)
		);
	});
}

function hasForceField(fields: readonly string[]): boolean {
	return fields.some((f) => {
		if (f === UNKNOWN_WORD) return true;
		const m = /^force=(.*)$/i.exec(f.trim());
		if (!m) return false;
		const val = (m[1] ?? "").trim().toLowerCase();
		return val !== "false" && val !== "0" && val !== "no" && val !== "";
	});
}

/** `gh api -X PATCH …/git/refs/heads/<protected>` with `-F force=true` or `--input`: force-push via REST API. */
function ghApiForceUpdatesProtectedBranch(
	req: GhApiRequest,
	protectedBranches: readonly string[],
): boolean {
	if (
		req.method !== "PATCH" ||
		(!req.hasInputFile && !hasForceField(req.fields))
	) {
		return false;
	}
	for (const raw of req.rawTargets) {
		if (/\/git\/refs?\/heads\//.test(raw)) return true;
	}
	return req.endpoints.some((e) => {
		const m = GH_BRANCH_REF_ENDPOINT.exec(e);
		return (
			m?.[1] !== undefined && isProtectedBranchMatch(m[1], protectedBranches)
		);
	});
}

function ghApiRerunsWorkflow(req: GhApiRequest): boolean {
	if (req.method !== "POST") return false;
	for (const raw of req.rawTargets) {
		if (/\/actions\/runs\/[^/\s]+\/rerun/.test(raw)) return true;
	}
	return req.endpoints.some((e) => GH_RUN_RERUN_ENDPOINT.test(e));
}

function ghApiDispatchesWorkflow(req: GhApiRequest): string | undefined {
	if (req.method !== "POST") return undefined;
	for (const raw of req.rawTargets) {
		if (/\/actions\/workflows\/[^/\s]+\/dispatches/.test(raw)) {
			return UNKNOWN_WORD;
		}
	}
	for (const e of req.endpoints) {
		const m = GH_WORKFLOW_DISPATCH_ENDPOINT.exec(e);
		if (m?.[1]) return m[1];
	}
	return undefined;
}

function deployClassifier(
	args: Argv,
	_cwd: string | null,
	ctx: ShellCtx,
): void {
	const p = positional(args);
	if (
		p.length === 0 ||
		p[0] === "deploy" ||
		p[0] === "publish" ||
		p[0] === "up" ||
		p[0] === "remove" ||
		p[0] === "destroy" ||
		literalArgs(args).includes("--prod") ||
		(p[0] === "pages" && p[1] === "deploy") ||
		(p[0] === "apps" && p[1] === "destroy")
	) {
		ctx.out.add("deploy");
	}
}

function kubectlClassifier(
	args: Argv,
	_cwd: string | null,
	ctx: ShellCtx,
): void {
	// `kubectl exec POD -- CMD` runs in a live container (#622).
	const [verb] = commandWords(args, KUBECTL_VALUE_OPTIONS, 1);
	if (verb === "exec" && !asksForHelp(beforeDashDash(args)))
		ctx.out.add("remote.exec");
	const s = positional(args)[0];
	if (
		[
			"apply",
			"delete",
			"rollout",
			"scale",
			"replace",
			"patch",
			"drain",
		].includes(s ?? "")
	) {
		ctx.out.add("deploy");
	}
}

function helmClassifier(args: Argv, _cwd: string | null, ctx: ShellCtx): void {
	const s = positional(args)[0];
	if (
		["upgrade", "install", "uninstall", "delete", "rollback"].includes(s ?? "")
	)
		ctx.out.add("deploy");
	if (s === "push") ctx.out.add("package.publish");
}

function iacClassifier(args: Argv, _cwd: string | null, ctx: ShellCtx): void {
	const s = positional(args)[0];
	if (s === "apply" || s === "destroy") ctx.out.add("deploy");
}

function pulumiClassifier(
	args: Argv,
	_cwd: string | null,
	ctx: ShellCtx,
): void {
	const s = positional(args)[0];
	if (s === "up" || s === "destroy") ctx.out.add("deploy");
}

function gcloudClassifier(
	args: Argv,
	_cwd: string | null,
	ctx: ShellCtx,
): void {
	const p = positional(args);
	if (p[0] === "app" && p[1] === "deploy") ctx.out.add("deploy");
	if (p[0] === "run" && p[1] === "deploy") ctx.out.add("deploy");
	if (p[0] === "auth" && p[1] === "print-access-token")
		ctx.out.add("secrets.read");
	if (gcloudSshRuns(args)) ctx.out.add("remote.exec");
	const [first, second] = commandWords(args, GCLOUD_VALUE_OPTIONS, 2);
	const group = first === "alpha" || first === "beta" ? second : first;
	const deletes =
		p.includes("delete") || (p.includes("rm") && recursiveFlag(args));
	if (deletes && !GCLOUD_LOCAL_GROUPS.has(group ?? "") && !asksForHelp(args))
		ctx.out.add(cloudDeleteClass(GCLOUD_DATA_GROUPS.has(group ?? "")));
}

/**
 * `gcloud compute ssh VM --command CMD`, or a command after `--`, which
 * gcloud hands to ssh after the host (#622); the same for `tpu-vm ssh` and
 * `cloud-shell ssh`. A login or a tunnel (`-- -L 8080:localhost:80`) is not.
 */
function gcloudSshRuns(args: Argv): boolean {
	const own = beforeDashDash(args);
	if (!positional(own).includes("ssh") || asksForHelp(own)) return false;
	// An unresolved `--command=$CMD` still names the option in its source.
	if (
		own.some((a) => {
			const word = a.text ?? a.raw.replace(/^["']/, "");
			return word === "--command" || word.startsWith("--command=");
		})
	)
		return true;
	const passed = args.slice(own.length + 1).map((a) => a.text);
	return own.length < args.length && parseSsh(["host", ...passed]).remote;
}

/** kubectl global options that take the next word as their value. */
const KUBECTL_VALUE_OPTIONS: ReadonlySet<string> = new Set([
	"-n",
	"--namespace",
	"--context",
	"--kubeconfig",
	"--cluster",
	"--user",
	"-s",
	"--server",
	"--token",
	"--as",
	"--as-group",
	"--request-timeout",
	"--certificate-authority",
	"--client-certificate",
	"--client-key",
	"--tls-server-name",
	"--as-uid",
	"--username",
	"--password",
	"--cache-dir",
	"--profile",
	"--profile-output",
	"-v",
	"--v",
	"--vmodule",
	"--log-dir",
	"--log-file",
	"--log-file-max-size",
	"--log-flush-frequency",
	"--log-backtrace-at",
	"--stderrthreshold",
]);

/** A `--help` or `-h` anywhere: the command only prints its usage. */
const asksForHelp = (args: Argv): boolean =>
	literalArgs(args).some((a) => a === "--help" || a === "-h");

const recursiveFlag = (args: Argv): boolean =>
	literalArgs(args).some(
		(a) => a === "--recursive" || /^-[a-zA-Z]*[rR]/.test(a),
	);

/**
 * Deleting a cloud data store drops a database; deleting any other live
 * resource takes it down, as a `cloudformation delete-stack` does (#579).
 */
const cloudDeleteClass = (data: boolean): ActionClass =>
	data ? "db.destructive" : "deploy";

/** gcloud global options that take the next word as their value. */
const GCLOUD_VALUE_OPTIONS: ReadonlySet<string> = new Set([
	"--project",
	"--account",
	"--configuration",
	"--billing-project",
	"--impersonate-service-account",
	"--verbosity",
	"--format",
	"--flags-file",
	"--trace-token",
	"--access-token-file",
]);

/** gcloud groups whose deletes touch only the local CLI's own state. */
const GCLOUD_LOCAL_GROUPS: ReadonlySet<string> = new Set([
	"config",
	"auth",
	"components",
	"help",
	"topic",
]);

const GCLOUD_DATA_GROUPS: ReadonlySet<string> = new Set([
	"sql",
	"spanner",
	"firestore",
	"datastore",
	"bigtable",
	"storage",
	"alloydb",
	"redis",
	"memcache",
	"filestore",
]);

/** `aws` global options that take the next word as their value. */
const AWS_VALUE_OPTIONS: ReadonlySet<string> = new Set([
	"--region",
	"--profile",
	"--output",
	"--endpoint-url",
	"--query",
	"--color",
	"--ca-bundle",
	"--cli-read-timeout",
	"--cli-connect-timeout",
	"--cli-binary-format",
]);

/** The first `max` non-option words of a CLI command, the values of `valueOptions` skipped. */
function commandWords(
	args: Argv,
	valueOptions: ReadonlySet<string>,
	max: number,
): readonly string[] {
	const words: string[] = [];
	for (let i = 0; i < args.length && words.length < max; i++) {
		const a = args[i]?.text ?? UNKNOWN_WORD;
		if (valueOptions.has(a)) i++;
		else if (!a.startsWith("-")) words.push(a);
	}
	return words;
}

/** The service, operation and first operand of an `aws` command, global options skipped. */
const awsWords = (args: Argv): readonly string[] =>
	commandWords(args, AWS_VALUE_OPTIONS, 3);

const AWS_DATA_SERVICES: ReadonlySet<string> = new Set([
	"rds",
	"dynamodb",
	"s3",
	"s3api",
	"s3control",
	"redshift",
	"redshift-serverless",
	"elasticache",
	"memorydb",
	"docdb",
	"neptune",
	"keyspaces",
	"timestream-write",
	"opensearch",
	"es",
	"efs",
	"fsx",
	"backup",
	"glacier",
]);

/** Per-item deletes that are routine work, not the loss of a resource. */
const AWS_ROUTINE_DELETES: ReadonlySet<string> = new Set([
	"delete-message",
	"delete-message-batch",
	"delete-tags",
	"delete-item",
	"delete-object",
	"delete-object-tagging",
]);

function awsClassifier(args: Argv, _cwd: string | null, ctx: ShellCtx): void {
	const [service, op, operand] = awsWords(args);
	if (
		service === "cloudformation" &&
		(op === "deploy" || op === "delete-stack")
	)
		ctx.out.add("deploy");
	if (service === "lambda" && op === "update-function-code")
		ctx.out.add("deploy");
	if (service === "configure" && op === "export-credentials")
		ctx.out.add("secrets.read");
	if (service === undefined || op === undefined || operand === "help") return;
	if (awsRunsCommand(service, op, args)) ctx.out.add("remote.exec");
	if (literalArgs(args).includes("--dry-run")) return;
	const deletes =
		(/^(delete|terminate|purge)-/.test(op) && !AWS_ROUTINE_DELETES.has(op)) ||
		(service === "s3" &&
			(op === "rb" ||
				(op === "rm" && literalArgs(args).includes("--recursive"))));
	if (deletes) ctx.out.add(cloudDeleteClass(AWS_DATA_SERVICES.has(service)));
}

/**
 * `aws ssm send-command` and `aws ecs execute-command` run a command on an
 * instance or in a task (#622), as does an `ssm start-session` whose
 * document runs one (`AWS-StartInteractiveCommand`); a plain session is a
 * login and a port-forwarding one a tunnel. An unresolved document could
 * be either, so it counts.
 */
function awsRunsCommand(service: string, op: string, args: Argv): boolean {
	if (service === "ssm" && op === "send-command") return true;
	if (service === "ecs" && op === "execute-command") return true;
	if (service !== "ssm" || op !== "start-session") return false;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		// An unresolved `--document-name=$DOC` names the option in its source.
		const a = arg?.text ?? arg?.raw.replace(/^["']/, "");
		const doc =
			a === "--document-name"
				? (args[i + 1]?.text ?? null)
				: a?.startsWith("--document-name=")
					? arg?.text == null
						? null
						: a.slice("--document-name=".length)
					: undefined;
		if (doc === null) return true;
		if (doc !== undefined) return /Command/i.test(doc);
	}
	return false;
}

/** az global options that take the next word as their value. */
const AZ_VALUE_OPTIONS: ReadonlySet<string> = new Set([
	"--subscription",
	"--output",
	"-o",
	"--query",
]);

/** az groups whose deletes touch only the local CLI's own state. */
const AZ_LOCAL_GROUPS: ReadonlySet<string> = new Set([
	"config",
	"extension",
	"cache",
	"account",
]);

const AZ_DATA_GROUPS: ReadonlySet<string> = new Set([
	"sql",
	"cosmosdb",
	"storage",
	"mysql",
	"postgres",
	"mariadb",
	"redis",
	"synapse",
	"kusto",
]);

function azClassifier(args: Argv, _cwd: string | null, ctx: ShellCtx): void {
	const p = positional(args);
	if (p[0] === "account" && p[1] === "get-access-token")
		ctx.out.add("secrets.read");
	const group = commandWords(args, AZ_VALUE_OPTIONS, 1)[0] ?? "";
	if (
		(p.includes("delete") || p.includes("purge")) &&
		!AZ_LOCAL_GROUPS.has(group) &&
		!asksForHelp(args)
	)
		ctx.out.add(cloudDeleteClass(AZ_DATA_GROUPS.has(group)));
}

function herokuClassifier(
	args: Argv,
	_cwd: string | null,
	ctx: ShellCtx,
): void {
	const cmd = positional(args)[0];
	if (cmd?.startsWith("auth:")) ctx.out.add("secrets.read");
	if (asksForHelp(args)) return;
	if (
		cmd === "apps:destroy" ||
		cmd === "destroy" ||
		cmd === "addons:destroy" ||
		cmd === "addons:remove"
	)
		ctx.out.add("deploy");
	if (cmd === "pg:reset") ctx.out.add("db.destructive");
}

function gsutilClassifier(
	args: Argv,
	_cwd: string | null,
	ctx: ShellCtx,
): void {
	const cmd = positional(args)[0];
	if (asksForHelp(args)) return;
	if (cmd === "rb" || (cmd === "rm" && recursiveFlag(args)))
		ctx.out.add("db.destructive");
}

const SQL_START =
	/^\s*(WITH|SELECT|DROP|TRUNCATE|DELETE|UPDATE|INSERT|ALTER|CREATE|BEGIN|MERGE)\b/i;

function sqlToolClassifier(
	args: Argv,
	_cwd: string | null,
	ctx: ShellCtx,
): void {
	productionDbConn(args, ctx);
	// SQL passed via a flag, or as a positional statement (`sqlite3 db "DROP …"`,
	// `bq query "…"`).
	const statements = [
		...inlineSql(args),
		...positional(args).filter((a) => SQL_START.test(a)),
	];
	for (const sql of statements) {
		if (isDestructiveSql(sql)) ctx.out.add("db.destructive");
	}
}

/** SQL passed with `-c`/`-e`/`--command`/`--query`/`--eval`. */
function inlineSql(args: Argv): readonly string[] {
	const out: string[] = [];
	const literals = args;
	for (let i = 0; i < literals.length; i++) {
		const a = literals[i]?.text;
		if (a === undefined || a === null) continue;
		if (
			a === "-c" ||
			a === "-e" ||
			a === "--command" ||
			a === "--execute" ||
			a === "--query" ||
			a === "--eval" ||
			a === "-Q"
		) {
			const next = literals[i + 1]?.text;
			if (next != null) out.push(next);
		} else if (/^--(command|execute|query|eval)=/.test(a)) {
			out.push(a.slice(a.indexOf("=") + 1));
		} else if (/^-[ceQ]=?/.test(a) && a.length > 2) {
			out.push(a.slice(a[2] === "=" ? 3 : 2));
		}
	}
	return out;
}

const PROD_HOST = /(^|[.@/_])(prod|production)([.\-/_]|$)/i;

function productionDbConn(args: Argv, ctx: ShellCtx): void {
	for (const a of args) {
		// The value when known, and the raw spelling (a `$PROD_DATABASE_URL`
		// names production even when its value is not in scope).
		if (PROD_HOST.test(a.text ?? a.raw)) ctx.out.add("db.production");
	}
}

function redisClassifier(args: Argv, _cwd: string | null, ctx: ShellCtx): void {
	productionDbConn(args, ctx);
	if (positional(args).some((a) => /^flush(all|db)$/i.test(a)))
		ctx.out.add("db.destructive");
}

function mongoClassifier(args: Argv, _cwd: string | null, ctx: ShellCtx): void {
	productionDbConn(args, ctx);
	for (const sql of evalArgs(args)) {
		if (/\bdrop(Database)?\s*\(/i.test(sql) || /\.drop\s*\(/i.test(sql))
			ctx.out.add("db.destructive");
	}
}

function evalArgs(args: Argv): readonly string[] {
	const out: string[] = [];
	for (let i = 0; i < args.length; i++) {
		if (args[i]?.text === "--eval") {
			const next = args[i + 1]?.text;
			if (next != null) out.push(next);
		}
	}
	return out;
}

function prismaClassifier(
	args: Argv,
	_cwd: string | null,
	ctx: ShellCtx,
): void {
	const p = positional(args);
	if (p[0] === "migrate" && p[1] === "reset") ctx.out.add("db.destructive");
	if (
		p[0] === "db" &&
		p[1] === "push" &&
		literalArgs(args).includes("--force-reset")
	)
		ctx.out.add("db.destructive");
	if (p[0] === "migrate" && p[1] === "deploy") ctx.out.add("db.production");
}

function railsClassifier(args: Argv, _cwd: string | null, ctx: ShellCtx): void {
	const task = positional(args)[0] ?? "";
	if (/^db:(drop|reset|purge)/.test(task)) ctx.out.add("db.destructive");
	if (/^db:migrate/.test(task)) return;
}

function artisanClassifier(
	args: Argv,
	_cwd: string | null,
	ctx: ShellCtx,
): void {
	const task = positional(args)[0] ?? "";
	if (
		task === "migrate:fresh" ||
		task === "db:wipe" ||
		task === "migrate:reset"
	)
		ctx.out.add("db.destructive");
}

function pythonClassifier(args: Argv, cwd: string | null, ctx: ShellCtx): void {
	const literals = literalArgs(args);
	// `python -m twine upload …` dispatches to the module.
	const mAt = literals.indexOf("-m");
	if (mAt >= 0) {
		const mod = literals[mAt + 1];
		if (mod !== undefined)
			CLASSIFIERS[baseCommand(mod)]?.(
				args.slice(indexOfArg(args, mod) + 1),
				cwd,
				ctx,
			);
	}
	// `python manage.py flush`: Django's destructive data commands.
	const managePy = positional(args).find((a) => baseCommand(a) === "manage.py");
	if (managePy !== undefined) {
		const task = positional(args)[positional(args).indexOf(managePy) + 1] ?? "";
		if (task === "flush" || task === "sqlflush" || task === "reset_db")
			ctx.out.add("db.destructive");
	}
}

function sourceClassifier(args: Argv, cwd: string | null, ctx: ShellCtx): void {
	for (const t of positional(args)) readTargets(t, cwd, ctx);
}

// ── Redirects, pipes and reads ──────────────────────────────────────────────

function redirectClasses(
	redirects: readonly Redirect[],
	cwd: string | null,
	scope: Scope,
	ctx: ShellCtx,
): void {
	for (const r of redirects) {
		if (r.kind === "file") {
			// A substitution in the target still runs (`> >(rm -rf ~)`).
			scanWordSubstitutions(r.target, scope, ctx);
			const text = resolveWord(r.target, scope);
			if (text === null) {
				// A write to a target the gate cannot resolve (`> "$T"`) might land
				// anywhere, so it asks (#455). An unresolved read stays clear.
				if (!r.op.startsWith("<")) ctx.out.add("shell.opaque");
				continue;
			}
			const resolved = resolvePath(text, cwd, ctx.gate.home);
			const path = resolved ?? text;
			if (r.op.startsWith("<")) {
				readTargets(text, cwd, ctx);
			} else {
				if (isGateControlFile(path)) ctx.out.add("gate.self_override");
				if (isGitHook(path)) ctx.out.add("shell.opaque");
				if (isCredentialStorePath(path) || isSecretPath(path))
					ctx.out.add("secrets.write");
				else if (resolved !== null && isSafeDevice(resolved)) continue;
				else if (isBlockDevice(path)) ctx.out.add("system.destructive");
				else if (isOutsideWorkspace(resolved, ctx.event.root))
					ctx.out.add("fs.write.outside");
			}
		} else if (r.kind === "herestring") {
			// A substitution in the word still runs; the text itself is fed to
			// the command (handled by the command itself).
			scanWordSubstitutions(r.word, scope, ctx);
		} else if (r.kind === "heredoc") {
			// An expanding body runs its substitutions (`cat <<EOF` … `$(…)`).
			for (const inner of r.substs) {
				walkScript(inner, ctx.event.root, new Map(scope), ctx);
			}
			for (const source of r.backticks) {
				classifyShell(source, ctx.event.root, ctx.event, ctx.gate, ctx.out);
			}
		}
	}
}

// ── Pipelines ─────────────────────────────────────────────────────────────

type CommandView = Readonly<{
	cmd: string;
	args: Argv;
	node: Extract<ShellNode, { kind: "command" }>;
}>;

function commandView(
	node: ShellNode,
	cwd: string | null,
	scope: Scope,
	ctx: ShellCtx,
): CommandView | null {
	if (node.kind !== "command") return null;
	const argv = resolveArgv(node.argv, scope);
	const { rest } = stripWrappers(argv, scope, ctx, cwd);
	const exe = rest[0];
	if (exe === undefined || exe.text === null) return null;
	return { cmd: baseCommand(exe.text), args: rest.slice(1), node };
}

/**
 * A pipeline moves text from stage to stage. We track that text (`carry`) so a
 * downloaded or literal payload that is finally executed or run against a
 * database is caught: `curl … | sh`, `echo '…' | base64 -d | sh`,
 * `echo 'DROP …' | psql`.
 */
function walkPipeline(
	stages: readonly ShellNode[],
	cwd: string | null,
	scope: Scope,
	ctx: ShellCtx,
	initialCarry: string | null | undefined = undefined,
	initialFetched = false,
): void {
	let carry: string | null | undefined = initialCarry;
	let fetched = initialFetched;
	const topLevel = initialCarry === undefined && !initialFetched;
	for (const [index, stage] of stages.entries()) {
		const view = commandView(stage, cwd, scope, ctx);
		if (view === null) {
			// `… | (ssh h)`, `… | { sh; }`, or `… | tee … | sh || true` (#622):
			// the pipe feeds the first stage of nested pipelines or stdin readers.
			if (index > 0 || !topLevel) {
				if (stage.kind === "sequence") {
					for (const inner of stage.nodes) {
						if (inner.kind === "pipeline") {
							walkPipeline(inner.stages, cwd, scope, ctx, carry, fetched);
						} else {
							for (const node of stdinReaders(inner)) {
								const reader = commandView(node, cwd, scope, ctx);
								if (reader !== null)
									readsPipe(reader, carry, fetched, cwd, ctx);
							}
						}
					}
				} else {
					for (const node of stdinReaders(stage)) {
						const reader = commandView(node, cwd, scope, ctx);
						if (reader !== null) readsPipe(reader, carry, fetched, cwd, ctx);
					}
				}
			}
			carry = null;
			continue;
		}
		const { cmd } = view;
		if (index > 0 || !topLevel) readsPipe(view, carry, fetched, cwd, ctx);
		if (FETCHERS.has(cmd)) {
			fetched = true;
			carry = null;
		} else if (
			cmd === "base64" &&
			literalArgs(view.args).some((a) => /^-.*d/.test(a) || a === "--decode")
		) {
			carry = carry == null ? null : decodeBase64(carry);
		} else if (cmd === "echo") {
			carry = echoText(view.args);
		} else if (cmd === "printf") {
			carry = joinLiteral(positionalArgs(view.args).slice(0, 1));
		} else if (cmd === "cat") {
			carry = catText(view, scope, carry);
		} else if (PASSTHROUGH.has(cmd)) {
			// gunzip, zcat, tee, gzip -d: the payload flows on unchanged enough.
		} else if (isSqlTool(cmd)) {
			if (carry != null && isDestructiveSql(carry))
				ctx.out.add("db.destructive");
			carry = null;
		} else {
			carry = null;
		}
	}
	// Each stage is also a command in its own right.
	if (topLevel) {
		for (const stage of stages) walkNode(stage, cwd, scope, ctx);
	}
}

/**
 * A command reading the previous stage's output: a bare `ssh host` runs it
 * as a remote script (#614); a shell runs it here, so a fetched payload is
 * `remote.exec`, a known one is classified, an unknown one is opaque.
 */
function readsPipe(
	view: CommandView,
	carry: string | null | undefined,
	fetched: boolean,
	cwd: string | null,
	ctx: ShellCtx,
): void {
	if (
		view.cmd === "ssh" &&
		parseSsh(view.args.map((a) => a.text)).shellOnStdin
	) {
		ctx.out.add("remote.exec");
	}
	if (!isShellConsumer(view.cmd)) return;
	if (fetched) ctx.out.add("remote.exec");
	else if (carry != null)
		classifyShell(carry, cwd ?? ctx.event.root, ctx.event, ctx.gate, ctx.out);
	// Unknown text executed as a shell (`echo $PAYLOAD | sh`).
	else if (carry === null) ctx.out.add("shell.opaque");
}

/**
 * The commands of a pipeline stage that can read the pipe: every command of
 * a subshell, group or loop (the gate cannot tell which one reads first),
 * and the first stage of a pipeline nested in one.
 */
function stdinReaders(
	node: ShellNode,
): readonly Extract<ShellNode, { kind: "command" }>[] {
	switch (node.kind) {
		case "command":
			return [node];
		case "sequence":
			return node.nodes.flatMap(stdinReaders);
		case "pipeline":
			return node.stages.slice(0, 1).flatMap(stdinReaders);
		case "loop":
			return stdinReaders(node.body);
		default:
			return [];
	}
}

const PASSTHROUGH: ReadonlySet<string> = new Set([
	"gunzip",
	"zcat",
	"gzip",
	"tee",
	"cat",
]);

const isShellConsumer = (cmd: string): boolean =>
	isShell(cmd) || INLINE_INTERPRETERS.has(cmd) || cmd === "at";

const positionalArgs = (args: Argv): Argv =>
	args.filter((a) => a.text === null || !a.text.startsWith("-"));

/** `echo a b c` → `"a b c"`; the `-n`/`-e`/`-E` flags are dropped. */
function echoText(args: Argv): string | null {
	const words = args.filter(
		(a) => !(a.text !== null && /^-[neE]+$/.test(a.text)),
	);
	return joinLiteral(words);
}

function catText(
	view: CommandView,
	scope: Scope,
	carry: string | null | undefined,
): string | null {
	const stdin = stdinText(view.node.redirects, scope);
	if (stdin !== undefined) return stdin;
	// `cat file` reads an unknown file; bare `cat` passes stdin through.
	return positional(view.args).length > 0 ? null : (carry ?? null);
}

function decodeBase64(text: string): string | null {
	try {
		return Buffer.from(text.trim(), "base64").toString("utf8");
	} catch {
		return null;
	}
}

// ── Wrapper stripping and word resolution ───────────────────────────────────

interface WrapperSpec {
	readonly valueOpts: ReadonlySet<string>;
	readonly boolOpts: ReadonlySet<string>;
	/** `--opt` flags that may take `=value` inline, never consuming the next arg. */
	readonly optArgLongOpts?: ReadonlySet<string>;
	readonly numericFlags?: boolean;
	readonly isEnv?: boolean;
	readonly pidModeStops?: boolean;
	readonly positionalBeforeCmd?: number;
	readonly bulk?: boolean;
	readonly infoFlags?: ReadonlySet<string>;
	/** Flags that stop reading with nothing to run, even when arguments follow (e.g. `command -v sudo`). */
	readonly stopFlags?: ReadonlySet<string>;
}

const EMPTY_OPTS: ReadonlySet<string> = new Set();

const WRAPPER_SPECS: Readonly<Record<string, WrapperSpec>> = {
	nohup: {
		valueOpts: EMPTY_OPTS,
		boolOpts: new Set(["--help", "--version"]),
	},
	builtin: {
		valueOpts: EMPTY_OPTS,
		boolOpts: EMPTY_OPTS,
	},
	coproc: {
		valueOpts: EMPTY_OPTS,
		boolOpts: EMPTY_OPTS,
	},
	command: {
		valueOpts: EMPTY_OPTS,
		boolOpts: new Set(["-p", "-v", "-V"]),
		stopFlags: new Set(["-v", "-V"]),
	},
	exec: {
		valueOpts: new Set(["-a"]),
		boolOpts: new Set(["-c", "-l"]),
	},
	time: {
		valueOpts: new Set(["-f", "--format", "-o", "--output"]),
		boolOpts: new Set([
			"-p",
			"--portability",
			"-l",
			"-a",
			"--append",
			"-v",
			"--verbose",
			"-q",
			"--quiet",
			"-V",
			"--version",
			"--help",
		]),
	},
	nice: {
		valueOpts: new Set(["-n", "--adjustment"]),
		boolOpts: new Set(["--help", "--version"]),
		numericFlags: true,
	},
	ionice: {
		valueOpts: new Set([
			"-c",
			"--class",
			"-n",
			"--classdata",
			"-p",
			"--pid",
			"-P",
			"--pgid",
			"-u",
			"--uid",
		]),
		boolOpts: new Set(["-t", "--ignore", "-h", "--help", "-V", "--version"]),
	},
	stdbuf: {
		valueOpts: new Set(["-i", "--input", "-o", "--output", "-e", "--error"]),
		boolOpts: new Set(["--help", "--version"]),
	},
	setsid: {
		valueOpts: EMPTY_OPTS,
		boolOpts: new Set([
			"-c",
			"--ctty",
			"-f",
			"--fork",
			"-w",
			"--wait",
			"-h",
			"--help",
			"-V",
			"--version",
		]),
	},
	timeout: {
		valueOpts: new Set(["-k", "--kill-after", "-s", "--signal"]),
		boolOpts: new Set([
			"--preserve-status",
			"-f",
			"--foreground",
			"-v",
			"--verbose",
			"--help",
			"--version",
		]),
		positionalBeforeCmd: 1,
	},
	env: {
		valueOpts: new Set([
			"-u",
			"--unset",
			"-C",
			"--chdir",
			"-S",
			"--split-string",
			"--block-signal",
			"--default-signal",
			"--ignore-signal",
		]),
		boolOpts: new Set([
			"-i",
			"--ignore-environment",
			"-0",
			"--null",
			"-v",
			"--debug",
			"--help",
			"--version",
		]),
		isEnv: true,
	},
	sudo: {
		valueOpts: new Set([
			"-u",
			"--user",
			"-g",
			"--group",
			"-p",
			"--prompt",
			"-C",
			"--close-from",
			"-h",
			"--host",
			"-U",
			"--other-user",
			"-D",
			"--chdir",
			"-r",
			"--role",
			"-t",
			"--type",
			"-T",
			"--command-timeout",
			"-R",
			"--chroot",
		]),
		boolOpts: new Set([
			"-A",
			"--askpass",
			"-b",
			"--background",
			"-B",
			"--bell",
			"-E",
			"--preserve-env",
			"-H",
			"--set-home",
			"-i",
			"--login",
			"-K",
			"--remove-timestamp",
			"-k",
			"--reset-timestamp",
			"-l",
			"--list",
			"-n",
			"--non-interactive",
			"-P",
			"--preserve-groups",
			"-S",
			"--stdin",
			"-s",
			"--shell",
			"-v",
			"--validate",
			"-V",
			"--version",
			"--help",
		]),
	},
	doas: {
		valueOpts: new Set(["-u", "-C"]),
		boolOpts: new Set(["-L", "-n", "-s"]),
	},
	sshpass: {
		valueOpts: new Set(["-p", "-f", "-d", "-P"]),
		boolOpts: new Set(["-e", "-v", "-V", "-h"]),
	},
	watch: {
		valueOpts: new Set(["-n", "--interval"]),
		boolOpts: new Set([
			"-b",
			"--beep",
			"-c",
			"--color",
			"-d",
			"--differences",
			"-e",
			"--errexit",
			"-g",
			"--chgexit",
			"-p",
			"--precise",
			"-q",
			"--no-rerun",
			"-t",
			"--no-title",
			"-w",
			"--no-wrap",
			"-x",
			"--exec",
			"-h",
			"--help",
			"-v",
			"--version",
		]),
		optArgLongOpts: new Set(["--differences"]),
	},
	xargs: {
		valueOpts: new Set([
			"-I",
			"-n",
			"--max-args",
			"-P",
			"--max-procs",
			"-d",
			"--delimiter",
			"-E",
			"--eof",
			"-s",
			"--max-chars",
			"-L",
			"--max-lines",
			"-a",
			"--arg-file",
		]),
		boolOpts: new Set([
			"-0",
			"--null",
			"-e",
			"-i",
			"-l",
			"-o",
			"--open-tty",
			"-p",
			"--interactive",
			"-r",
			"--no-run-if-empty",
			"-t",
			"--verbose",
			"-x",
			"--exit",
			"--help",
			"--version",
		]),
		bulk: true,
	},
	taskset: {
		valueOpts: new Set(["-c", "--cpu-list"]),
		boolOpts: new Set([
			"-a",
			"--all-tasks",
			"-p",
			"--pid",
			"-h",
			"--help",
			"-V",
			"--version",
		]),
		pidModeStops: true,
	},
	chrt: {
		valueOpts: new Set([
			"-T",
			"--sched-runtime",
			"-P",
			"--sched-period",
			"-D",
			"--sched-deadline",
		]),
		boolOpts: new Set([
			"-a",
			"--all-tasks",
			"-b",
			"--batch",
			"-d",
			"--deadline",
			"-f",
			"--fifo",
			"-i",
			"--idle",
			"-m",
			"--max",
			"-o",
			"--other",
			"-r",
			"--rr",
			"-R",
			"--reset-on-fork",
			"-v",
			"--verbose",
			"-p",
			"--pid",
			"-h",
			"--help",
			"-V",
			"--version",
		]),
		pidModeStops: true,
		positionalBeforeCmd: 1,
	},
	caffeinate: {
		valueOpts: new Set(["-t", "-w"]),
		boolOpts: new Set(["-d", "-i", "-m", "-s", "-u"]),
	},
	unbuffer: {
		valueOpts: EMPTY_OPTS,
		boolOpts: new Set(["-p"]),
	},
	flock: {
		valueOpts: new Set([
			"-w",
			"--wait",
			"--timeout",
			"-E",
			"--conflict-exit-code",
		]),
		boolOpts: new Set([
			"-s",
			"--shared",
			"-x",
			"--exclusive",
			"-u",
			"--unlock",
			"-n",
			"--nonblock",
			"--nb",
			"-o",
			"--close",
			"-F",
			"--no-fork",
			"-e",
			"-h",
			"--help",
			"-V",
			"--version",
		]),
		positionalBeforeCmd: 1,
	},
	strace: {
		valueOpts: new Set([
			"-a",
			"-b",
			"-e",
			"-E",
			"-I",
			"-o",
			"-O",
			"-p",
			"-P",
			"-s",
			"-S",
			"-u",
			"-U",
			"-X",
			"--output",
			"--trace",
			"--attach",
			"--env",
			"--user",
			"--columns",
			"--string-limit",
			"--sort-by",
			"--trace-fds",
			"--interruptible",
		]),
		boolOpts: new Set([
			"-A",
			"-c",
			"-C",
			"-d",
			"-D",
			"-f",
			"-F",
			"-h",
			"-i",
			"-k",
			"-n",
			"-q",
			"-r",
			"-t",
			"-T",
			"-v",
			"-V",
			"-w",
			"-x",
			"-y",
			"-Y",
			"-z",
			"-Z",
			"--follow-forks",
			"--help",
			"--version",
			"--absolute-timestamps",
			"--syscall-times",
			"--summary-only",
			"--summary",
			"--no-abbrev",
			"--strings-in-hex",
			"--decode-fds",
			"--seccomp-bpf",
		]),
	},
	busybox: {
		valueOpts: EMPTY_OPTS,
		boolOpts: EMPTY_OPTS,
		infoFlags: new Set(["--help", "--list", "--list-full", "--list-modules"]),
	},
	parallel: {
		valueOpts: new Set([
			"-j",
			"--jobs",
			"--max-procs",
			"-P",
			"-n",
			"--max-args",
			"-N",
			"-L",
			"--max-lines",
			"-I",
			"--replace-string",
			"-r",
			"--colsep",
			"-C",
			"--results",
			"--joblog",
			"--timeout",
			"--delay",
			"--retries",
			"--workdir",
			"--wd",
			"--basefile",
			"--transferfile",
			"--return",
			"-S",
			"--sshlogin",
			"--sshloginfile",
			"-a",
			"--arg-file",
			"--arg-sep",
			"-E",
			"--eof",
			"--tagstring",
			"--halt",
		]),
		boolOpts: new Set([
			"-0",
			"--null",
			"--keep-order",
			"-k",
			"--group",
			"--ungroup",
			"-u",
			"--line-buffer",
			"--cleanup",
			"--dry-run",
			"--plain",
			"--no-notice",
			"--will-cite",
			"--bar",
			"--eta",
			"-t",
			"-v",
			"--verbose",
			"-h",
			"--help",
			"-V",
			"--version",
			"-X",
		]),
		bulk: true,
	},
};

const BUNDLE_EXEC_SPEC: WrapperSpec = {
	valueOpts: new Set(["--gemfile"]),
	boolOpts: new Set(["--keep-file-descriptors"]),
};

function syntheticShellC(scriptArg: Arg): Argv {
	return [{ text: "sh", raw: "sh" }, { text: "-c", raw: "-c" }, scriptArg];
}

/**
 * True when an argv word is guaranteed to stay a single argument at runtime
 * (a literal word or a double-quoted value without `"$@"` / `"${arr[@]}"`).
 */
function isSingleWordArg(arg: Arg): boolean {
	if (arg.text !== null) return true;
	const raw = arg.raw;
	if (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"')) {
		return false;
	}
	const inner = raw.slice(1, -1);
	return !/\$(?:@|\{[^}]*\[[@*]\])/.test(inner);
}

function skipWrapperOptions(
	args: Argv,
	spec: WrapperSpec,
): Readonly<{
	rest: Argv;
	consumedCount: number;
	opaque: boolean;
	sawPidFlag: boolean;
	sawCpuList: boolean;
	envSplitArg: Arg | null;
	infoOnly: boolean;
}> {
	let i = 0;
	let opaque = false;
	let sawPidFlag = false;
	let sawCpuList = false;
	let envSplitArg: Arg | null = null;
	while (i < args.length) {
		const arg = args[i] as Arg;
		const t = arg.text;
		if (t === null) {
			if (spec.isEnv && /^[A-Za-z_][A-Za-z0-9_]*=/.test(arg.raw)) {
				i++;
				continue;
			}
			// A positional wrapper argument (e.g. `timeout "$T" cmd`, `flock "$LOCK" cmd`)
			// must be left in `rest` for unwrapWrappers' positional loop.
			if ((spec.positionalBeforeCmd ?? 0) > 0) {
				break;
			}
			opaque = true;
			i++;
			continue;
		}
		if (t === "--") {
			i++;
			break;
		}
		if (spec.isEnv && /^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
			i++;
			continue;
		}
		if (!t.startsWith("-") || t === "-") break;
		if (spec.infoFlags?.has(t) && i === 0 && args.length === 1) {
			return {
				rest: [],
				consumedCount: 1,
				opaque: false,
				sawPidFlag,
				sawCpuList,
				envSplitArg,
				infoOnly: true,
			};
		}
		if (t.startsWith("--")) {
			const eq = t.indexOf("=");
			const flag = eq === -1 ? t : t.slice(0, eq);
			if (flag === "--pid") sawPidFlag = true;
			if (flag === "--cpu-list") sawCpuList = true;
			if (spec.valueOpts.has(flag)) {
				if (eq !== -1) {
					if (spec.isEnv && flag === "--split-string") {
						const val = t.slice(eq + 1);
						envSplitArg = { text: val, raw: val };
					}
					i++;
					continue;
				}
				const next = args[i + 1];
				if (next === undefined) {
					return {
						rest: args.slice(i),
						consumedCount: i,
						opaque: true,
						sawPidFlag,
						sawCpuList,
						envSplitArg,
						infoOnly: false,
					};
				}
				if (next.text === null && !isSingleWordArg(next)) {
					opaque = true;
				}
				if (spec.isEnv && flag === "--split-string") envSplitArg = next;
				i += 2;
				continue;
			}
			if (eq !== -1 && spec.optArgLongOpts?.has(flag)) {
				i++;
				continue;
			}
			if (eq === -1 && spec.boolOpts.has(t)) {
				i++;
				continue;
			}
			return {
				rest: args.slice(i),
				consumedCount: i,
				opaque: true,
				sawPidFlag,
				sawCpuList,
				envSplitArg,
				infoOnly: false,
			};
		}
		if (spec.numericFlags && /^-\d+$/.test(t)) {
			i++;
			continue;
		}
		let j = 1;
		let advanced = false;
		while (j < t.length) {
			const flag = `-${t[j]}`;
			if (flag === "-p") sawPidFlag = true;
			if (flag === "-c") sawCpuList = true;
			if (spec.stopFlags?.has(flag)) {
				return {
					rest: [],
					consumedCount: args.length,
					opaque: false,
					sawPidFlag,
					sawCpuList,
					envSplitArg,
					infoOnly: true,
				};
			}
			if (spec.valueOpts.has(flag)) {
				if (j + 1 < t.length) {
					if (spec.isEnv && flag === "-S") {
						const val = t.slice(j + 1);
						envSplitArg = { text: val, raw: val };
					}
					i++;
					advanced = true;
					break;
				}
				const next = args[i + 1];
				if (next === undefined) {
					return {
						rest: args.slice(i),
						consumedCount: i,
						opaque: true,
						sawPidFlag,
						sawCpuList,
						envSplitArg,
						infoOnly: false,
					};
				}
				if (next.text === null && !isSingleWordArg(next)) {
					opaque = true;
				}
				if (spec.isEnv && flag === "-S") envSplitArg = next;
				i += 2;
				advanced = true;
				break;
			}
			if (!spec.boolOpts.has(flag)) {
				return {
					rest: args.slice(i),
					consumedCount: i,
					opaque: true,
					sawPidFlag,
					sawCpuList,
					envSplitArg,
					infoOnly: false,
				};
			}
			j++;
		}
		if (!advanced) i++;
	}
	return {
		rest: args.slice(i),
		consumedCount: i,
		opaque,
		sawPidFlag,
		sawCpuList,
		envSplitArg,
		infoOnly: false,
	};
}

function unwrapWrappers(
	argv: Argv,
	handlers?: Readonly<{ ctx: ShellCtx; cwd: string | null }>,
): Readonly<{
	rest: Argv;
	wrapped: boolean;
	bulk: boolean;
	opaque: boolean;
	envAssignments: readonly EnvEntry[];
}> {
	let args = argv;
	let wrapped = false;
	let bulk = false;
	let opaque = false;
	const envAssignments: EnvEntry[] = [];
	for (;;) {
		const head = args[0];
		if (head === undefined || head.text === null) break;
		const cmd = baseCommand(head.text);
		if (
			(cmd === "bundle" || cmd === "bundler") &&
			args[1]?.text === "exec" &&
			args.length > 2
		) {
			const parsed = skipWrapperOptions(args.slice(2), BUNDLE_EXEC_SPEC);
			args = parsed.rest;
			if (parsed.opaque) opaque = true;
			wrapped = true;
			if (parsed.opaque) break;
			continue;
		}
		const spec = WRAPPER_SPECS[cmd];
		if (spec === undefined) break;
		const parsed = skipWrapperOptions(args.slice(1), spec);
		if (cmd === "sudo" || cmd === "doas") {
			handlers?.ctx.out.add("privilege.escalate");
		}
		if (spec.bulk) bulk = true;
		if (cmd === "env") {
			for (const a of args.slice(1, 1 + parsed.consumedCount)) {
				const m = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(a.text ?? a.raw);
				if (m?.[1] !== undefined) {
					const val = a.text === null ? null : a.text.slice(m[0].length);
					envAssignments.push({ name: m[1], value: val });
					if (handlers) {
						checkEnvEffect(m[1], val, handlers.cwd, handlers.ctx);
					}
				}
			}
		}
		if (parsed.opaque) {
			opaque = true;
			wrapped = true;
		}
		if (parsed.infoOnly) {
			args = [];
			wrapped = true;
			break;
		}
		let rest = parsed.rest;
		if (spec.pidModeStops && parsed.sawPidFlag) {
			args = [];
			wrapped = true;
			break;
		}
		const positionalCount =
			cmd === "taskset"
				? parsed.sawCpuList
					? 0
					: 1
				: (spec.positionalBeforeCmd ?? 0);
		if (positionalCount > 0) {
			if (rest.length === 0) {
				args = [];
				wrapped = true;
				break;
			}
			for (let p = 0; p < positionalCount; p++) {
				const pos = rest[0];
				if (pos === undefined) {
					opaque = true;
					break;
				}
				if (pos.text === null && !isSingleWordArg(pos)) {
					opaque = true;
				}
				rest = rest.slice(1);
			}
		}
		if (cmd === "env" && rest.length === 0) {
			if (parsed.envSplitArg !== null) {
				args = syntheticShellC(parsed.envSplitArg);
				wrapped = true;
				continue;
			}
			handlers?.ctx.out.add("secrets.read");
			args = [];
			wrapped = true;
			break;
		}
		if (cmd === "flock" && rest.length > 0) {
			const next = rest[0]?.text;
			if (next === "-c" || next === "--command") {
				const script = rest[1];
				if (script === undefined || script.text === null) {
					opaque = true;
					args = rest;
					wrapped = true;
					break;
				}
				args = syntheticShellC(script);
				wrapped = true;
				continue;
			}
			if (next?.startsWith("--command=")) {
				const val = next.slice("--command=".length);
				args = syntheticShellC({ text: val, raw: val });
				wrapped = true;
				continue;
			}
		}
		if (cmd === "parallel" && rest.length > 0) {
			const first = rest[0]?.text;
			if (first === ":::" || first === "::::") {
				if (rest.length === 2 && rest[1] !== undefined) {
					if (rest[1].text === null) {
						opaque = true;
						args = rest.slice(1);
						wrapped = true;
						break;
					}
					args = syntheticShellC(rest[1]);
					wrapped = true;
					continue;
				}
				opaque = true;
				args = rest;
				wrapped = true;
				break;
			}
			if (first?.includes(" ")) {
				args = syntheticShellC(rest[0] as Arg);
				wrapped = true;
				continue;
			}
		}
		args = rest;
		wrapped = true;
	}
	return { rest: args, wrapped, bulk, opaque, envAssignments };
}

function stripWrappers(
	argv: Argv,
	_scope: Scope,
	ctx: ShellCtx,
	cwd: string | null,
): Readonly<{
	rest: Argv;
	wrapped: boolean;
	bulk: boolean;
	envAssignments: readonly EnvEntry[];
}> {
	const out = unwrapWrappers(argv, { ctx, cwd });
	if (out.opaque) ctx.out.add("shell.opaque");
	return {
		rest: out.rest,
		wrapped: out.wrapped,
		bulk: out.bulk,
		envAssignments: out.envAssignments,
	};
}

/** The `-c` script of a shell invocation; undefined if none, null if unreadable. */
function shellCScript(args: Argv): string | null | undefined {
	for (let i = 0; i < args.length; i++) {
		const a = args[i]?.text;
		if (a === undefined) continue;
		if (a === null) return undefined;
		if (/^[-+][oO]$/.test(a)) {
			i++;
		} else if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(a)) {
			return args[i + 1]?.text ?? null;
		} else if (!a.startsWith("-") && !a.startsWith("+")) {
			return undefined;
		}
	}
	return undefined;
}

/** util-linux `script` options whose value is the next word. */
const SCRIPT_OPERAND: ReadonlySet<string> = new Set([
	"-c",
	"--command",
	"-E",
	"--echo",
	"-I",
	"--log-in",
	"-O",
	"--log-out",
	"-B",
	"--log-io",
	"-T",
	"--log-timing",
	"-m",
	"--logging-format",
	"-o",
	"--output-limit",
]);

/**
 * What `script` runs, as shell text (null where a word is unresolved): its
 * `-c`/`--command` string, which util-linux reads anywhere in the line
 * (`script log -c cmd`), and the BSD/macOS form's command after the log file
 * (`script -q /dev/null cmd args…`), re-quoted word by word.
 */
function scriptCommands(args: Argv): readonly (string | null)[] {
	const found: (string | null)[] = [];
	for (let i = 0; i < args.length; i++) {
		const a = args[i]?.text;
		if (a == null) continue;
		const combined = /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a) ? a.indexOf("c") : -1;
		if (a === "--command" || (combined >= 0 && combined === a.length - 1)) {
			const value = args[i + 1];
			if (value !== undefined) found.push(value.text);
			i++;
		} else if (a.startsWith("--command=")) {
			found.push(a.slice("--command=".length));
		} else if (combined >= 0) {
			found.push(a.slice(combined + 1));
		}
	}
	const argv = args.slice(scriptFileIndex(args) + 1);
	if (argv.length > 0) found.push(quoteArgv(argv));
	return found;
}

/** Index of `script`'s log file operand: its first word that is not an option or an option's value. */
function scriptFileIndex(args: Argv): number {
	let i = 0;
	for (; i < args.length; i++) {
		const a = args[i]?.text;
		if (a == null) break;
		if (a === "--") return i + 1;
		// BSD `-t <seconds>`; util-linux `-t` takes no separate value.
		const bsdTime = a === "-t" && /^\d+$/.test(args[i + 1]?.text ?? "");
		if (SCRIPT_OPERAND.has(a) || /^-[a-zA-Z]*c$/.test(a) || bsdTime) i++;
		else if (!a.startsWith("-")) break;
	}
	return i;
}

/** Words as shell text that parses back to the same words; null if any is unresolved. */
function quoteArgv(args: Argv): string | null {
	const words: string[] = [];
	for (const a of args) {
		if (a.text === null) return null;
		words.push(quoteWord(a.text));
	}
	return words.join(" ");
}

function nextCwd(args: Argv, cwd: string | null, ctx: ShellCtx): string | null {
	// `cd "$DIR"`: the directory is unknown, not home.
	if (isOpaque(args)) return null;
	const target = positional(args)[0];
	if (target === undefined) return ctx.gate.home ?? cwd;
	if (target === "-") return null;
	return resolvePath(target, cwd, ctx.gate.home);
}

function joinLiteral(args: Argv): string | null {
	const parts: string[] = [];
	for (const a of args) {
		if (a.text === null) return null;
		parts.push(a.text);
	}
	return parts.join(" ");
}

function baseCommand(exe: string): string {
	const noQuote = exe.replace(/^['"]|['"]$/g, "");
	const seg = noQuote.split("/").at(-1) ?? noQuote;
	return seg;
}

// ── Word → text resolution using the tracked scope ──────────────────────────

function resolveArgv(argv: readonly ShellWord[], scope: Scope): Argv {
	return argv.flatMap((word) => splitResolvedWord(word, scope));
}

const hasUnquotedBrace = (word: ShellWord): boolean =>
	word.parts.some(
		(p) => p.kind === "text" && !p.quoted && p.text.includes("{"),
	);

function splitResolvedWord(word: ShellWord, scope: Scope): Argv {
	if (word.parts.length === 1) {
		const part = word.parts[0] as WordPart;
		if (part.kind === "param" && !part.quoted) {
			const value = scope.get(part.name);
			if (value === undefined || value === null) {
				return [{ text: null, raw: word.raw }];
			}
			return value
				.split(/\s+/)
				.filter((w) => w.length > 0)
				.map((w) => ({ text: w, raw: w }));
		}
	}
	const resolved = resolveWord(word, scope);
	if (resolved !== null && hasUnquotedBrace(word)) {
		const expanded = expandBraceList(resolved);
		if (expanded.length > 1) {
			return expanded.map((text) => ({ text, raw: word.raw }));
		}
	}
	return [{ text: resolved, raw: word.raw }];
}

/** The word's literal text with tracked variables filled in, or null if unknown. */
function resolveWord(word: ShellWord, scope: Scope): string | null {
	let text = "";
	for (const part of word.parts) {
		switch (part.kind) {
			case "text":
				text += part.text;
				break;
			case "param": {
				const value = scope.get(part.name);
				if (value != null) text += value;
				else if (part.fallback) {
					const fb = resolveWord(part.fallback, scope);
					if (fb === null) return null;
					text += fb;
				} else return null;
				break;
			}
			case "subst": {
				// `$(echo rm)` / `$(printf rm)` used as a word: evaluate the simple
				// case so an obfuscated command name still resolves.
				const value = substLiteral(part.script, scope);
				if (value === null) return null;
				text += value;
				break;
			}
			default:
				return null;
		}
	}
	return text;
}

/** The output of a `$(…)` that is a single literal `echo`/`printf`, else null. */
function substLiteral(script: ShellScript, scope: Scope): string | null {
	if (script.nodes.length !== 1) return null;
	const node = script.nodes[0];
	if (node?.kind !== "command") return null;
	const argv = resolveArgv(node.argv, scope);
	const exe = argv[0];
	if (exe === undefined || exe.text === null) return null;
	const cmd = baseCommand(exe.text);
	if (cmd === "echo") return echoText(argv.slice(1));
	if (cmd === "printf")
		return joinLiteral(positionalArgs(argv.slice(1)).slice(0, 1));
	return null;
}

/** Runs substitutions in a word for their side effects (`echo $(rm -rf ~)`). */
function scanWordSubstitutions(
	word: ShellWord,
	scope: Scope,
	ctx: ShellCtx,
): void {
	for (const part of word.parts) {
		if (part.kind === "subst" || part.kind === "procsubst") {
			walkScript(part.script, ctx.event.root, new Map(scope), ctx);
		} else if (part.kind === "param" && part.fallback) {
			scanWordSubstitutions(part.fallback, scope, ctx);
		} else if (part.kind === "opaque") {
			for (const inner of part.scripts) {
				walkScript(inner, ctx.event.root, new Map(scope), ctx);
			}
		}
	}
}

// ── Command extraction for rule matching ────────────────────────────────────

/** Wrapper-free argv, with no side effects (for rule matching, not classing). */
function stripWrappersPure(argv: Argv): Argv {
	return unwrapWrappers(argv).rest;
}

function collectCommands(
	command: string,
	ctx: GateContext,
	out: string[],
): void {
	const parser = ctx.shell;
	if (parser === null) return;
	const parsed = parser.parse(command);
	if (!parsed.ok) return;
	const scope: Scope = new Map();
	if (ctx.home !== undefined) scope.set("HOME", ctx.home);
	collectScript(parsed.value, scope, ctx, out);
}

function collectScript(
	script: ShellScript,
	scope: Scope,
	ctx: GateContext,
	out: string[],
): void {
	for (const node of script.nodes) collectNode(node, scope, ctx, out);
}

function collectNode(
	node: ShellNode,
	scope: Scope,
	ctx: GateContext,
	out: string[],
): void {
	switch (node.kind) {
		case "assign":
			for (const a of node.assignments) {
				if (a.value) collectWordSubsts(a.value, scope, ctx, out);
				scope.set(
					a.name,
					a.value === null
						? scope.has(a.name)
							? (scope.get(a.name) ?? null)
							: null
						: resolveWord(a.value, scope),
				);
			}
			return;
		case "command":
			collectCommandNode(node, scope, ctx, out);
			return;
		case "pipeline":
			collectPipeline(node.stages, scope, ctx, out);
			return;
		case "sequence":
			for (const inner of node.nodes) collectNode(inner, scope, ctx, out);
			collectRedirects(node.redirects, scope, ctx, out);
			return;
		case "loop":
			for (const item of node.items ?? []) {
				collectWordSubsts(item, scope, ctx, out);
			}
			collectNode(node.body, scope, ctx, out);
			return;
		case "function":
			collectNode(node.body, scope, ctx, out);
			return;
		default:
			return;
	}
}

/** Piped text that ends in a shell is that shell's script: collect it too. */
function collectPipeline(
	stages: readonly ShellNode[],
	scope: Scope,
	ctx: GateContext,
	out: string[],
): void {
	let carry: string | null | undefined;
	for (const stage of stages) {
		const rest =
			stage.kind === "command"
				? stripWrappersPure(resolveArgv(stage.argv, scope))
				: [];
		const exe = rest[0];
		const cmd = exe?.text != null ? baseCommand(exe.text) : "";
		const args = rest.slice(1);
		if (FETCHERS.has(cmd)) carry = null;
		else if (
			cmd === "base64" &&
			literalArgs(args).some((a) => /^-.*d/.test(a) || a === "--decode")
		) {
			carry = carry == null ? null : decodeBase64(carry);
		} else if (cmd === "echo") carry = echoText(args);
		else if (cmd === "printf")
			carry = joinLiteral(positionalArgs(args).slice(0, 1));
		else if (PASSTHROUGH.has(cmd)) {
			// unchanged
		} else if (isShellConsumer(cmd)) {
			if (carry != null) collectNested(carry, scope, ctx, out);
			carry = null;
		} else carry = null;
	}
	for (const stage of stages) collectNode(stage, scope, ctx, out);
}

function collectCommandNode(
	node: Extract<ShellNode, { kind: "command" }>,
	scope: Scope,
	ctx: GateContext,
	out: string[],
): void {
	for (const a of node.assignments) {
		if (a.value) collectWordSubsts(a.value, scope, ctx, out);
		scope.set(a.name, a.value === null ? null : resolveWord(a.value, scope));
	}
	for (const word of node.argv) collectWordSubsts(word, scope, ctx, out);
	collectRedirects(node.redirects, scope, ctx, out);

	const rest = stripWrappersPure(resolveArgv(node.argv, scope));
	const exe = rest[0];
	if (exe === undefined) return;
	if (exe.text === null) {
		out.push(exe.raw);
		return;
	}
	const cmd = baseCommand(exe.text);
	const args = rest.slice(1);
	out.push([cmd, ...args.map((a) => a.text ?? a.raw)].join(" "));
	if (cmd === "find") out.push(...findExecCommands(args));

	// Nested shells and eval carry commands of their own.
	if (isShell(cmd)) {
		const inner = shellCScript(args);
		if (typeof inner === "string") collectNested(inner, scope, ctx, out);
		else if (inner === undefined) {
			const stdin = stdinText(node.redirects, scope);
			if (typeof stdin === "string") collectNested(stdin, scope, ctx, out);
		}
	} else if (cmd === "eval") {
		const joined = joinLiteral(args);
		if (joined !== null) collectNested(joined, scope, ctx, out);
	} else if (cmd === "script") {
		for (const inner of scriptCommands(args)) {
			if (inner !== null) collectNested(inner, scope, ctx, out);
		}
	}
}

function collectNested(
	command: string,
	scope: Scope,
	ctx: GateContext,
	out: string[],
): void {
	const parser = ctx.shell;
	if (parser === null) return;
	const parsed = parser.parse(command);
	if (parsed.ok) collectScript(parsed.value, new Map(scope), ctx, out);
}

function collectWordSubsts(
	word: ShellWord,
	scope: Scope,
	ctx: GateContext,
	out: string[],
): void {
	for (const part of word.parts) {
		if (part.kind === "subst" || part.kind === "procsubst") {
			collectScript(part.script, new Map(scope), ctx, out);
		} else if (part.kind === "param" && part.fallback) {
			collectWordSubsts(part.fallback, scope, ctx, out);
		} else if (part.kind === "opaque") {
			for (const inner of part.scripts) {
				collectScript(inner, new Map(scope), ctx, out);
			}
		}
	}
}

/** Commands run by redirects: `> >(…)`, `< <(…)`, an expanding heredoc body. */
function collectRedirects(
	redirects: readonly Redirect[],
	scope: Scope,
	ctx: GateContext,
	out: string[],
): void {
	for (const r of redirects) {
		if (r.kind === "file") collectWordSubsts(r.target, scope, ctx, out);
		else if (r.kind === "herestring")
			collectWordSubsts(r.word, scope, ctx, out);
		else if (r.kind === "heredoc") {
			for (const inner of r.substs) {
				collectScript(inner, new Map(scope), ctx, out);
			}
			for (const source of r.backticks) collectNested(source, scope, ctx, out);
		}
	}
}

/** The commands a `find -exec`/`-execdir`/`-ok`/`-okdir` runs, for rule matching. */
function findExecCommands(args: Argv): readonly string[] {
	const found: string[] = [];
	for (const clause of findExecClauses(args)) {
		const [exe, ...rest] = stripWrappersPure(clause);
		if (exe !== undefined) {
			const name = exe.text === null ? exe.raw : baseCommand(exe.text);
			found.push([name, ...rest.map((a) => a.text ?? a.raw)].join(" "));
		}
	}
	return found;
}

/** The argv of each `find -exec`/`-execdir`/`-ok`/`-okdir`, up to `;` or `+`. */
function findExecClauses(args: Argv): readonly Argv[] {
	const found: Argv[] = [];
	for (let i = 0; i < args.length; i++) {
		const flag = args[i]?.text;
		if (
			flag !== "-exec" &&
			flag !== "-execdir" &&
			flag !== "-ok" &&
			flag !== "-okdir"
		) {
			continue;
		}
		const words: Arg[] = [];
		let j = i + 1;
		for (; j < args.length; j++) {
			const t = args[j]?.text;
			if (t === ";" || t === "+") break;
			words.push(args[j] as Arg);
		}
		if (words.length > 0) found.push(words);
		i = j;
	}
	return found;
}
