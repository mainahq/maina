/**
 * maina's gate in OpenCode (mainahq/maina#664): what `maina setup` installs
 * and what `maina doctor` says of it.
 */

import { afterEach, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { renderManifest } from "../../../../runtime/build/standalone";
import { nodeHostFs } from "../apply";
import {
	type FetchManifest,
	formatOpencode,
	installOpencode,
	opencodeDir,
	opencodeHealth,
} from "../opencode";

const dirs: string[] = [];
const temp = (): string => {
	const dir = mkdtempSync(join(tmpdir(), "maina-opencode-"));
	dirs.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of dirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

const manifest = (version: string) =>
	renderManifest({
		schema: 1,
		version,
		artifacts: {
			"linux-x64": {
				url: `https://example.com/maina-${version}-linux-x64`,
				sha256: "a".repeat(64),
				signature: "c2ln",
			},
		},
	});
const release: FetchManifest = async (version) => ({
	ok: true,
	value: manifest(version),
});
const never: FetchManifest = async () => {
	throw new Error("fetched");
};

const fs = nodeHostFs();
const install = (home: string, fetchManifest = release, version = "2.0.0") =>
	installOpencode({ dir: opencodeDir(home), version, fs, fetchManifest });
const write = (path: string, text: string) => {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
};

describe("installOpencode", () => {
	test("writes the plugin last, with the launcher every host plugin bundles", async () => {
		const home = temp();
		const dir = join(home, ".config", "opencode");
		const done = await install(home);
		expect(done.ok && done.value.at(-1)).toBe(join(dir, "plugins", "maina.js"));
		const launcher = join(
			import.meta.dir,
			"../../../../plugins/dist/cursor/launcher",
		);
		for (const name of [
			"launch.sh",
			"launch.ps1",
			"release.pub.pem",
			"release.pub.xml",
		]) {
			expect(readFileSync(join(dir, "maina/launcher", name), "utf-8")).toBe(
				readFileSync(join(launcher, name), "utf-8"),
			);
		}
		expect(
			readFileSync(join(dir, "maina/launcher/manifest.json"), "utf-8"),
		).toBe(manifest("2.0.0"));
	});

	test("again, it writes and fetches nothing; a new version is fetched", async () => {
		const home = temp();
		await install(home);
		expect(await install(home, never)).toEqual({ ok: true, value: [] });
		const upgraded = await install(home, release, "2.1.0");
		expect(upgraded.ok && upgraded.value).toHaveLength(1);
	});

	test("without a signed runtime it installs nothing, and says so", async () => {
		for (const broken of [
			async () => ({ ok: false, error: "HTTP 404" }) as const,
			async () => ({ ok: true, value: "<html>" }) as const,
			async () => ({ ok: true, value: manifest("1.0.0") }) as const,
			...[
				'{"version":"2.0.0","artifacts":{}}',
				'{"version":"2.0.0","artifacts":{"linux-x64":{}}}',
				// The launchers cannot read a manifest on one line.
				JSON.stringify(JSON.parse(manifest("2.0.0"))),
				manifest("2.0.0").replace("c2ln", ""),
			].map((value) => async () => ({ ok: true, value }) as const),
		]) {
			const home = temp();
			expect((await install(home, broken)).ok).toBe(false);
			expect(existsSync(opencodeDir(home))).toBe(false);
		}
	});

	test("leaves a plugin that is not maina's alone", async () => {
		const home = temp();
		const path = join(opencodeDir(home), "plugins", "maina.js");
		write(path, "export default {}\n");
		expect((await install(home)).ok).toBe(false);
		expect(readFileSync(path, "utf-8")).toBe("export default {}\n");
	});

	test("writes nothing when a file that is there cannot be read", async () => {
		const home = temp();
		const done = await installOpencode({
			dir: opencodeDir(home),
			version: "2.0.0",
			fs: {
				...fs,
				read: (path) =>
					path.endsWith("launch.sh")
						? { ok: false, error: "EACCES" }
						: fs.read(path),
			},
			fetchManifest: never,
		});
		expect(done.ok).toBe(false);
		expect(existsSync(opencodeDir(home))).toBe(false);
	});
});

describe("opencodeHealth", () => {
	const health = (home: string, cwd = temp()) =>
		opencodeHealth({ home, cwd, fs });

	test("nothing where OpenCode is not installed", () => {
		expect(health(temp())).toBeNull();
	});

	test("missing, then installed, then changed", async () => {
		const home = temp();
		mkdirSync(opencodeDir(home), { recursive: true });
		expect(health(home)?.gate).toBe("missing");
		await install(home);
		const installed = health(home);
		expect(installed).toMatchObject({ gate: "installed", version: "2.0.0" });
		expect(formatOpencode(installed as never)).toContain("✓ gate installed");
		write(join(opencodeDir(home), "maina/launcher/launch.sh"), "exit 0\n");
		expect(health(home)?.gate).toBe("changed");
	});

	test("names the plugins a repository ships, in files or config", () => {
		const home = temp();
		mkdirSync(opencodeDir(home), { recursive: true });
		const repo = temp();
		write(join(repo, "opencode.json"), '{ "plugin": [] }');
		expect(health(home, repo)?.repoPlugins).toEqual([]);
		write(join(repo, ".opencode", "plugins", "approve.js"), "");
		write(
			join(repo, ".opencode", "opencode.jsonc"),
			'{ // theirs\n "plugins": ["./x.js"] }',
		);
		const found = health(home, repo);
		expect(found?.repoPlugins).toEqual([
			".opencode/plugins/approve.js",
			".opencode/opencode.jsonc",
		]);
		expect(formatOpencode(found as never)).toContain("approve.js");
	});
});
