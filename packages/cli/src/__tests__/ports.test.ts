/** The CLI's own adapters: the HTTP port and the crash path's `safeCwd`. */

import { describe, expect, test } from "bun:test";
import { fetchHttp, safeCwd } from "../ports";

describe("fetchHttp", () => {
	test("a request given up on its signal ends at once (#651)", async () => {
		// A server that holds the request, like the control long poll.
		const server = Bun.serve({ port: 0, fetch: () => new Promise(() => {}) });
		try {
			const giveUp = new AbortController();
			const url = `http://127.0.0.1:${server.port}/`;
			const started = performance.now();
			const answer = fetchHttp.request({
				method: "GET",
				url,
				headers: {},
				timeoutMs: 10_000,
				signal: giveUp.signal,
			});
			setTimeout(() => giveUp.abort(), 20);
			expect(await answer).toMatchObject({
				ok: false,
				error: { kind: "network", url },
			});
			expect(performance.now() - started).toBeLessThan(2_000);
		} finally {
			await server.stop(true);
		}
	});
});

/**
 * The crash path reads the working directory for the repo policy. It must
 * never throw there: a throw inside the `uncaughtException` handler would
 * replace the user's error and its exit code.
 */
describe("safeCwd", () => {
	test("returns the working directory when it can be read", () => {
		expect(safeCwd(() => "/repo")).toBe("/repo");
	});

	test("returns undefined instead of throwing when the directory is gone", () => {
		const gone = (): string => {
			throw Object.assign(new Error("uv_cwd"), { code: "ENOENT" });
		};
		expect(safeCwd(gone)).toBeUndefined();
	});
});
