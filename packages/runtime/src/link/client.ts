/**
 * The Link client (#589, spec §6.3, FR-ID-6): authenticated calls to the
 * enrolled device's cloud.
 *
 * - Each call presents a short-lived device-bound token (`token.ts`) as
 *   `Authorization: Bearer`, reused while it has more than 30 s left.
 * - A 401 that says the token is stale or unknown (`token_expired`,
 *   `invalid_token`, `missing_token`) buys exactly one new token and retries
 *   the call once; a second 401 is the caller's error, never a loop.
 * - `device_revoked`, from the call or the token exchange, marks the device
 *   revoked in its state and stops Link: every later call, in this process
 *   or the next, fails `revoked` without touching the network, and
 *   `maina cloud status` shows it until the device enrols again.
 *
 * The uplink, the policy pull, the approvals and the control channel send
 * through `send`. A POST names the message it carries, which fixes both its
 * endpoint and its body's type, and a body the published schema refuses
 * stays here (#628).
 */

import type { HttpPort, Result } from "@mainahq/core";
import {
	checkBaseUrl,
	isSuccess,
	type LinkAnswer,
	type LinkFailure,
	linkCall,
	refusal,
} from "./http";
import {
	LINK_CODES,
	type LinkEndpoints,
	parseWire,
	type WireTypes,
} from "./protocol/wire";
import {
	type AccessToken,
	type LinkPorts,
	linkToken,
	revokedFailure,
} from "./token";

/** The messages a device posts, each to its own endpoint of the enrolment. */
const POST_ENDPOINT = {
	envelope: "events",
	"approval-ask": "approvals",
} as const satisfies Partial<Record<keyof WireTypes, keyof LinkEndpoints>>;

type PostMessage = keyof typeof POST_ENDPOINT;

/** `{ message, body }` for each message, so a body fits its own endpoint only. */
type LinkPost = {
	[M in PostMessage]: Readonly<{
		method: "POST";
		message: M;
		body: WireTypes[M];
		/** How long the HTTP call may take; the Link default when absent. */
		timeoutMs?: number;
	}>;
}[PostMessage];

type LinkGet = Readonly<{
	method: "GET";
	/** An endpoint path from the enrolment, e.g. `/link/v1/policy`. */
	path: string;
	/**
	 * Extra request headers, such as the policy pull's `If-None-Match`. The
	 * client's own `Authorization` always wins over one set here.
	 */
	headers?: Readonly<Record<string, string>>;
	/**
	 * Query parameters, such as the approvals long poll's `waitMs`. Names
	 * and values are plain words (`[A-Za-z0-9_]`); anything else is refused
	 * as `invalid_path`, like a path that could leave the enrolled cloud.
	 */
	query?: Readonly<Record<string, string>>;
	/** How long the HTTP call may take; the Link default when absent. */
	timeoutMs?: number;
	/** Gives the call up early, such as a long poll nobody waits for any more. */
	signal?: AbortSignal;
}>;

type LinkRequest = LinkGet | LinkPost;

type LinkResponse = Readonly<{ status: number; data: unknown }>;

type LinkClient = Readonly<{
	send: (request: LinkRequest) => Promise<Result<LinkResponse, LinkFailure>>;
}>;

/** A token this close to expiry is renewed before use. */
const RENEW_MARGIN_MS = 30_000;

/**
 * A Link endpoint path: `/link/v<n>` then plain segments. Anything else
 * (no leading slash, `//host`, `@host`, `..`, a query or a full URL) could
 * send the bearer token somewhere other than the enrolled cloud, so it is
 * refused before a token is bought or attached.
 */
const LINK_PATH = /^\/link\/v[0-9]+(\/[A-Za-z0-9][A-Za-z0-9_.:-]*)+$/;

/** A query name or value: a plain word, never an encoded `&`, `#` or `/`. */
const QUERY_WORD = /^[A-Za-z0-9_]{1,64}$/;

/** `?a=b&...` for `query`, `""` for none, or null when a part is not a word. */
function queryString(
	query: Readonly<Record<string, string>> | undefined,
): string | null {
	const entries = Object.entries(query ?? {});
	if (entries.some(([k, v]) => !QUERY_WORD.test(k) || !QUERY_WORD.test(v))) {
		return null;
	}
	return entries.length === 0
		? ""
		: `?${entries.map(([k, v]) => `${k}=${v}`).join("&")}`;
}

const STALE_TOKEN: ReadonlySet<string> = new Set([
	LINK_CODES.token_expired,
	LINK_CODES.invalid_token,
	LINK_CODES.missing_token,
]);

/** `http` with every request, a token exchange included, given up on `signal`. */
const abortable = (
	http: HttpPort,
	signal: AbortSignal | undefined,
): HttpPort =>
	signal === undefined
		? http
		: { request: (request) => http.request({ ...request, signal }) };

/** `value` as its JSON says it, or undefined when it has none. */
function asJson(value: unknown): unknown {
	try {
		return JSON.parse(JSON.stringify(value));
	} catch {
		return undefined;
	}
}

export function createLinkClient(ports: LinkPorts): LinkClient {
	let token: AccessToken | null = null;
	let stopped: LinkFailure | null = null;

	async function currentToken(
		http: HttpPort,
		renew: boolean,
	): Promise<Result<AccessToken, LinkFailure>> {
		const now = ports.clock().getTime();
		if (!renew && token !== null && token.expiresAt - RENEW_MARGIN_MS > now) {
			return { ok: true, value: token };
		}
		token = null;
		const fresh = await linkToken({ ...ports, http });
		if (fresh.ok) token = fresh.value;
		return fresh;
	}

	function stop<T>(failure: Result<T, LinkFailure>): Result<T, LinkFailure> {
		if (!failure.ok && failure.error.kind === "revoked") {
			stopped = failure.error;
			token = null;
		}
		return failure;
	}

	async function call(
		url: string,
		request: LinkRequest,
		body: unknown,
		renew: boolean,
	): Promise<Result<LinkAnswer, LinkFailure>> {
		const http = abortable(
			ports.http,
			request.method === "GET" ? request.signal : undefined,
		);
		const t = await currentToken(http, renew);
		if (!t.ok) return t;
		return linkCall(
			http,
			request.method,
			url,
			body,
			{
				...Object.fromEntries(
					Object.entries(
						request.method === "GET" ? (request.headers ?? {}) : {},
					).filter(([name]) => name.toLowerCase() !== "authorization"),
				),
				Authorization: `Bearer ${t.value.token}`,
			},
			request.timeoutMs,
		);
	}

	return {
		send: async (request) => {
			if (stopped !== null) return { ok: false, error: stopped };
			const read = ports.store.readState();
			if (!read.ok) return read;
			if (read.value === null) {
				return { ok: false, error: { kind: "not_enrolled" } };
			}
			if (read.value.revokedAt !== null) {
				return stop({
					ok: false,
					error: { kind: "revoked", revokedAt: read.value.revokedAt },
				});
			}
			const base = checkBaseUrl(read.value.baseUrl);
			if (!base.ok) return base;
			const post = request.method === "POST";
			const path = post
				? read.value.enrolment.endpoints[POST_ENDPOINT[request.message]]
				: request.path;
			const query = queryString(post ? undefined : request.query);
			if (!LINK_PATH.test(path) || query === null) {
				return { ok: false, error: { kind: "invalid_path", path } };
			}
			// What is checked is what is sent: a copy the caller cannot change
			// while a token is bought, in the shape its JSON will have.
			const body = post
				? parseWire(request.message, asJson(request.body))
				: ({ ok: true, value: undefined } as const);
			if (!body.ok) return body;
			const url = `${base.value}${path}${query}`;

			let answer = await call(url, request, body.value, false);
			if (
				answer.ok &&
				answer.value.status === 401 &&
				STALE_TOKEN.has(answer.value.envelope.error ?? "")
			) {
				answer = await call(url, request, body.value, true);
			}
			if (!answer.ok) return stop(answer);
			if (answer.value.envelope.error === LINK_CODES.device_revoked) {
				return stop(revokedFailure(ports.store, ports.clock()));
			}
			if (!isSuccess(answer.value)) {
				return { ok: false, error: refusal(answer.value) };
			}
			return {
				ok: true,
				value: {
					status: answer.value.status,
					data: answer.value.envelope.data,
				},
			};
		},
	};
}
