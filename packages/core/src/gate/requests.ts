/**
 * Reads an HTTP request the agent is about to make, from a `curl`, `wget` or
 * `http` command line or from a host's own fetch tool, for the two things a
 * plain download is not:
 *
 * - a request that changes something on another host (`POST`, `PUT`, `PATCH`,
 *   `DELETE`, a body or an upload). A server on this machine is the agent's
 *   own work in progress, so it stays clear;
 * - a request to a cloud instance metadata service, which hands out the
 *   machine's own credentials.
 */

/** A word as resolved (`text`, `null` if unresolved) and as written (`raw`). */
type Token = Readonly<{ text: string | null; raw: string }>;

export type RequestTool = "curl" | "wget" | "http";

export type RequestTraits = Readonly<{
	/** It may change something on a host that is not this machine. */
	writesRemote: boolean;
	/** It asks a cloud metadata service for the machine's credentials. */
	readsMetadata: boolean;
}>;

const READ_METHODS: ReadonlySet<string> = new Set([
	"GET",
	"HEAD",
	"OPTIONS",
	"TRACE",
]);

const isReadMethod = (method: string): boolean =>
	READ_METHODS.has(method.trim().toUpperCase());

/** Link-local and named metadata endpoints of the large clouds. */
const METADATA_HOSTS: ReadonlySet<string> = new Set([
	"169.254.169.254",
	"169.254.170.2",
	"169.254.170.23",
	"100.100.100.200",
	"[fd00:ec2::254]",
	"metadata.google.internal",
	"metadata.goog",
	"metadata",
]);

const isLocalHost = (host: string): boolean =>
	host === "localhost" ||
	host.endsWith(".localhost") ||
	host === "host.docker.internal" ||
	host === "0.0.0.0" ||
	host === "[::1]" ||
	/^127(\.\d+){3}$/.test(host);

/**
 * The host of a URL, or of a bare `host:port/path` operand. The URL parser
 * folds the other spellings of an IPv4 address (`2130706433`, `0x7f.1`).
 */
function hostOf(target: string): string | null {
	const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(target)
		? target
		: `http://${target}`;
	return URL.canParse(url) ? new URL(url).hostname.replace(/\.$/, "") : null;
}

/**
 * A word the gate cannot fully resolve, whose host is still this machine: the
 * host and port are written out, and the unknown part comes after the `/`,
 * `?` or `#` that ends them. `localhost$X` may be `localhost.example.com`, and
 * `localhost:3000$X` may be a login for another host (`…@example.com`).
 *
 * A port that is one plain variable (`localhost:$PORT`) stays local. Such a
 * variable could hold a login too, but it is how scripts and docs name a dev
 * server, and asking each time would teach people to wave the prompt through.
 * A value set in the same command is resolved before this and read in full.
 */
const LOCAL_PREFIX =
	/^["']?(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::["']?(?:\d+|\$\w+|\$\{\w+(?::?-\d+)?\}))?["']?(?:[/?#]|$)/i;

function isLocalTarget(target: Token): boolean {
	if (target.text === null) return LOCAL_PREFIX.test(target.raw);
	// httpie's `:3000/x` and `:/x` are short for localhost.
	if (/^:(\d|\/|$)/.test(target.text)) return true;
	// The URL parser reads `\` as `/`; curl reads on to the `@` after it.
	if (target.text.includes("\\")) return false;
	const host = hostOf(target.text);
	return host !== null && isLocalHost(host);
}

const isMetadataTarget = (target: Token): boolean =>
	target.text !== null && METADATA_HOSTS.has(hostOf(target.text) ?? "");

/**
 * What a request with this method does to these targets. A target the gate
 * cannot read, or none at all, may be any host (unsure means ask).
 */
function traits(writes: boolean, targets: readonly Token[]): RequestTraits {
	return {
		writesRemote:
			writes && (targets.length === 0 || !targets.every(isLocalTarget)),
		readsMetadata: targets.some(isMetadataTarget),
	};
}

/** A host's own fetch tool; without a method it is a plain GET. */
export const fetchTraits = (
	url: string,
	method: string | undefined,
): RequestTraits =>
	traits(method !== undefined && !isReadMethod(method), [
		{ text: url, raw: url },
	]);

/** `curl`, `wget` or `http`, given the words after the program. */
export function requestTraits(
	tool: RequestTool,
	words: readonly Token[],
): RequestTraits {
	switch (tool) {
		case "curl":
			return curlTraits(words);
		case "wget":
			return wgetTraits(words);
		case "http":
			return httpieTraits(words);
		default: {
			const unreachable: never = tool;
			return unreachable;
		}
	}
}

// ── curl ────────────────────────────────────────────────────────────────────

/** curl short options that take a value, glued (`-XPOST`) or as the next word. */
const CURL_SHORT_VALUE: ReadonlySet<string> = new Set(
	"AbcCdDeEFhHKmoPQrtTuUwxXyYz",
);

/** curl long options that take the next word as their value. */
const CURL_LONG_VALUE: ReadonlySet<string> = new Set([
	"--aws-sigv4",
	"--cacert",
	"--capath",
	"--cert",
	"--cert-type",
	"--ciphers",
	"--config",
	"--connect-timeout",
	"--connect-to",
	"--cookie",
	"--cookie-jar",
	"--dump-header",
	"--expect100-timeout",
	"--header",
	"--interface",
	"--key",
	"--key-type",
	"--keepalive-time",
	"--limit-rate",
	"--max-filesize",
	"--max-redirs",
	"--max-time",
	"--netrc-file",
	"--noproxy",
	"--oauth2-bearer",
	"--output",
	"--output-dir",
	"--pass",
	"--proto",
	"--proxy",
	"--proxy-header",
	"--proxy-user",
	"--range",
	"--rate",
	"--referer",
	"--resolve",
	"--retry",
	"--retry-delay",
	"--retry-max-time",
	"--socks5",
	"--socks5-hostname",
	"--speed-limit",
	"--speed-time",
	"--stderr",
	"--time-cond",
	"--tls-max",
	"--trace",
	"--trace-ascii",
	"--unix-socket",
	"--url-query",
	"--user",
	"--user-agent",
	"--write-out",
]);

/** curl options that send a body, so the request is a POST or a PUT. */
const CURL_BODY =
	/^--(data(-ascii|-binary|-raw|-urlencode)?|json|form(-string)?|upload-file)$/;

type CurlScan = {
	method: string | null | undefined;
	body: boolean;
	get: boolean;
	targets: Token[];
};

function curlTraits(words: readonly Token[]): RequestTraits {
	const scan: CurlScan = {
		method: undefined,
		body: false,
		get: false,
		targets: [],
	};
	for (let i = 0; i < words.length; i++) {
		const word = words[i] as Token;
		const text = word.text;
		if (text === null || !text.startsWith("-") || text === "-") {
			scan.targets.push(word);
		} else if (text.startsWith("--")) {
			i += readCurlLong(text, words[i + 1], scan);
		} else {
			i += readCurlShort(text, words[i + 1], scan);
		}
	}
	// `-X` wins over what the body implies; an unreadable method may write.
	const writes =
		scan.method === undefined
			? scan.body && !scan.get
			: scan.method === null || !isReadMethod(scan.method);
	return traits(writes, scan.targets);
}

/** Reads `--name=value` or `--name value`; returns 1 when it took the next word. */
function readCurlLong(
	text: string,
	next: Token | undefined,
	scan: CurlScan,
): number {
	const eq = text.indexOf("=");
	const name = eq < 0 ? text : text.slice(0, eq);
	const value: Token =
		eq < 0
			? (next ?? { text: null, raw: "" })
			: { text: text.slice(eq + 1), raw: text.slice(eq + 1) };
	const took = eq < 0 ? 1 : 0;
	if (name === "--get") scan.get = true;
	if (name === "--request") scan.method = value.text;
	else if (name === "--url") scan.targets.push(value);
	else if (CURL_BODY.test(name)) scan.body = true;
	else if (!CURL_LONG_VALUE.has(name)) return 0;
	return took;
}

/** Reads one cluster (`-sXPOST`, `-sSfd`); returns 1 when it took the next word. */
function readCurlShort(
	text: string,
	next: Token | undefined,
	scan: CurlScan,
): number {
	for (let j = 1; j < text.length; j++) {
		const flag = text[j] as string;
		if (flag === "G") scan.get = true;
		if (!CURL_SHORT_VALUE.has(flag)) continue;
		const glued = text.slice(j + 1);
		if (flag === "X") scan.method = glued !== "" ? glued : (next?.text ?? null);
		if (flag === "d" || flag === "F" || flag === "T") scan.body = true;
		return glued !== "" ? 0 : 1;
	}
	return 0;
}

// ── wget ────────────────────────────────────────────────────────────────────

/** wget short options that take a value, glued or as the next word. */
const WGET_SHORT_VALUE: ReadonlySet<string> = new Set("aABDeIiloOPQRtTUwX");

/** Long wget options almost always use `=`; these are seen with a space too. */
const WGET_LONG_VALUE: ReadonlySet<string> = new Set([
	"--header",
	"--output-document",
	"--output-file",
	"--directory-prefix",
	"--user",
	"--password",
	"--user-agent",
	"--timeout",
	"--tries",
	"--wait",
	"--body-data",
	"--body-file",
	"--post-data",
	"--post-file",
	"--method",
]);

function wgetTraits(words: readonly Token[]): RequestTraits {
	const targets: Token[] = [];
	let writes = false;
	for (let i = 0; i < words.length; i++) {
		const word = words[i] as Token;
		const text = word.text;
		if (text === null || !text.startsWith("-")) {
			targets.push(word);
			continue;
		}
		const eq = text.indexOf("=");
		const name = eq < 0 ? text : text.slice(0, eq);
		const value = eq < 0 ? words[i + 1]?.text : text.slice(eq + 1);
		if (/^--post-(data|file)$/.test(name)) writes = true;
		if (name === "--method") writes ||= value == null || !isReadMethod(value);
		if (eq < 0 && WGET_LONG_VALUE.has(name)) i++;
		else if (!text.startsWith("--") && WGET_SHORT_VALUE.has(text.at(-1) ?? ""))
			i++;
	}
	return traits(writes, targets);
}

// ── httpie ──────────────────────────────────────────────────────────────────

/** httpie options that take the next word as their value. */
const HTTPIE_VALUE: ReadonlySet<string> = new Set([
	"-a",
	"--auth",
	"-A",
	"--auth-type",
	"-o",
	"--output",
	"-p",
	"--print",
	"-s",
	"--style",
	"--session",
	"--session-read-only",
	"--proxy",
	"--timeout",
	"--verify",
	"--cert",
	"--cert-key",
	"--max-redirects",
	"--pretty",
]);

/** `name=v`, `name:=1`, `file@path`: a body field. `q==v` is a query, `H:v` a header. */
const HTTPIE_FIELD = /^[^=@:]*(:=@?|=@|@|=(?!=))/;

/** `http [METHOD] URL [item …]`: with no method, a body field makes it a POST. */
function httpieTraits(words: readonly Token[]): RequestTraits {
	const operands: Token[] = [];
	let raw = false;
	for (let i = 0; i < words.length; i++) {
		const word = words[i] as Token;
		const text = word.text;
		if (text === null || !text.startsWith("-")) operands.push(word);
		else if (HTTPIE_VALUE.has(text)) i++;
		else if (text === "--raw" || text.startsWith("--raw=")) {
			raw = true;
			if (text === "--raw") i++;
		}
	}
	const named = /^[A-Za-z]+$/.test(operands[0]?.text ?? "") && operands[1];
	const [target, ...items] = named ? operands.slice(1) : operands;
	const method = named ? operands[0]?.text : undefined;
	const writes =
		method != null
			? !isReadMethod(method)
			: raw || items.some((i) => HTTPIE_FIELD.test(i.text ?? i.raw));
	return traits(writes, target === undefined ? [] : [target]);
}
