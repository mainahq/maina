/**
 * Guards the CI sandbox job's Linux runner pin in `.github/workflows/ci.yml`.
 *
 * The `srt` / bubblewrap integration tests assume Ubuntu 24.04's userns
 * behaviour (`kernel.apparmor_restrict_unprivileged_userns=0`); moving
 * `ubuntu-latest` to `ubuntu-26.04` broke all 7 `srt` tests, so the job
 * pins `ubuntu-24.04` explicitly (like `model-parity`).
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const CI_YML = join(
	import.meta.dir,
	"..",
	"..",
	".github",
	"workflows",
	"ci.yml",
);

type CiWorkflow = Readonly<{
	jobs: Readonly<{
		sandbox?: Readonly<{
			strategy?: Readonly<{
				matrix?: Readonly<{ os?: readonly string[] }>;
			}>;
		}>;
	}>;
}>;

describe("CI sandbox job", () => {
	test("pins Linux to ubuntu-24.04 alongside macos-latest", () => {
		const wf = Bun.YAML.parse(readFileSync(CI_YML, "utf8")) as CiWorkflow;
		expect(wf.jobs.sandbox?.strategy?.matrix?.os).toEqual([
			"ubuntu-24.04",
			"macos-latest",
		]);
	});
});
