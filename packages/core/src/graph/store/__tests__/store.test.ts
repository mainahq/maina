import { describe, expect, test } from "bun:test";
import type { DbPort } from "../../../ports/index";
import { createMemoryDb } from "../../../ports/testing";
import { hasFullIndex, indexRepo, updateFiles } from "../index";
import {
	createRepo,
	dumpTables,
	edgeRows,
	nodeIds,
	parseSpy,
	ROOT,
	snapshot,
	unwrap,
} from "./helpers";

const MATH = `export function square(n: number): number {
	return n * n;
}

export function cube(n: number): number {
	return n * square(n);
}
`;

const SHAPES = `import { square } from "./math";

export class Circle {
	constructor(private r: number) {}
	area(): number {
		return square(this.r) * this.scale();
	}
	scale(): number {
		return 3.14;
	}
}
`;

const INDEX = `import * as m from "./math";
import { Circle } from "./shapes";

export function main(): number {
	return new Circle(2).area() + m.cube(3);
}
`;

const FILES = {
	"src/math.ts": MATH,
	"src/shapes.ts": SHAPES,
	"src/index.ts": INDEX,
	"README.md": "# not code\n",
};

describe("indexRepo", () => {
	test("stores files, symbol nodes and resolved cross-file edges", async () => {
		const repo = createRepo(FILES);
		unwrap(await indexRepo(repo.ports, ROOT));
		const graph = snapshot(repo.db);

		expect(graph.files.map((f) => [f.path, f.lang, f.isTest])).toEqual([
			["src/index.ts", "typescript", false],
			["src/math.ts", "typescript", false],
			["src/shapes.ts", "typescript", false],
		]);
		expect(nodeIds(graph)).toEqual([
			"src/index.ts",
			"src/index.ts#main",
			"src/math.ts",
			"src/math.ts#cube",
			"src/math.ts#square",
			"src/shapes.ts",
			"src/shapes.ts#Circle",
			"src/shapes.ts#Circle.area",
			"src/shapes.ts#Circle.constructor",
			"src/shapes.ts#Circle.scale",
		]);
		expect(edgeRows(graph)).toEqual([
			"src/index.ts -imports-> src/math.ts",
			"src/index.ts -imports-> src/shapes.ts",
			"src/index.ts#main -calls-> src/math.ts#cube",
			"src/index.ts#main -calls-> src/shapes.ts#Circle",
			"src/math.ts#cube -calls-> src/math.ts#square",
			"src/shapes.ts -imports-> src/math.ts",
			"src/shapes.ts#Circle.area -calls-> src/math.ts#square",
			"src/shapes.ts#Circle.area -calls-> src/shapes.ts#Circle.scale",
		]);
	});

	test("keys each file by the hash of its content", async () => {
		const repo = createRepo({ "a.ts": MATH, "b.ts": MATH });
		unwrap(await indexRepo(repo.ports, ROOT));
		const [a, b] = snapshot(repo.db).files;
		expect(a?.hash).toMatch(/^[0-9a-f]{64}$/);
		expect(a?.hash).toBe(b?.hash ?? "");
	});

	test("lists files through git when the root is a repository", async () => {
		const repo = createRepo(
			{ ...FILES, "dist/bundle.js": "export function x() {}\n" },
			{
				"ls-files -z --cached --others --exclude-standard":
					"src/math.ts\0src/shapes.ts\0src/index.ts\0README.md\0",
			},
		);
		unwrap(await indexRepo(repo.ports, ROOT));
		expect(snapshot(repo.db).files.map((f) => f.path)).toEqual([
			"src/index.ts",
			"src/math.ts",
			"src/shapes.ts",
		]);
	});

	test("walks the filesystem without git, skipping dependency and build dirs", async () => {
		const repo = createRepo({
			...FILES,
			"node_modules/pkg/index.js": "export function x() {}\n",
			".git/hooks/pre-commit.js": "x();\n",
			"dist/bundle.js": "export function y() {}\n",
		});
		unwrap(await indexRepo(repo.ports, ROOT));
		expect(snapshot(repo.db).files.map((f) => f.path)).toEqual([
			"src/index.ts",
			"src/math.ts",
			"src/shapes.ts",
		]);
	});

	test("drops a stored file the listing no longer covers, matching a fresh index", async () => {
		const listing: Record<string, string> = {
			"ls-files -z --cached --others --exclude-standard":
				"src/math.ts\0src/shapes.ts\0src/index.ts\0",
		};
		const repo = createRepo(FILES, listing);
		unwrap(await indexRepo(repo.ports, ROOT));

		// shapes.ts is now ignored: still on disk, but no longer listed.
		listing["ls-files -z --cached --others --exclude-standard"] =
			"src/math.ts\0src/index.ts\0";
		const report = unwrap(await indexRepo(repo.ports, ROOT));
		expect(report.removed).toEqual(["src/shapes.ts"]);

		const fresh = createRepo(FILES, listing);
		unwrap(await indexRepo(fresh.ports, ROOT));
		expect(dumpTables(repo.db)).toEqual(dumpTables(fresh.db));
	});

	test("drops a file updateFiles added that a full index would not cover", async () => {
		const repo = createRepo(FILES);
		unwrap(await indexRepo(repo.ports, ROOT));
		await repo.write("node_modules/pkg/index.ts", "export function x() {}\n");
		unwrap(await updateFiles(repo.ports, ROOT, ["node_modules/pkg/index.ts"]));
		expect(snapshot(repo.db).files.map((f) => f.path)).toContain(
			"node_modules/pkg/index.ts",
		);

		const report = unwrap(await indexRepo(repo.ports, ROOT));
		expect(report.removed).toEqual(["node_modules/pkg/index.ts"]);
		expect(snapshot(repo.db).files.map((f) => f.path)).toEqual([
			"src/index.ts",
			"src/math.ts",
			"src/shapes.ts",
		]);
	});

	test("a file node spans the file's real line count", async () => {
		const repo = createRepo({ "a.ts": MATH, "b.ts": "export const b = 1;" });
		unwrap(await indexRepo(repo.ports, ROOT));
		const files = snapshot(repo.db).nodes.filter((n) => n.kind === "file");
		// MATH is 7 lines ending in a newline; b.ts is 1 line without one.
		expect(files.map((n) => [n.id, n.startLine, n.endLine])).toEqual([
			["a.ts", 1, 7],
			["b.ts", 1, 1],
		]);
	});

	test("a second run over an unchanged repo parses nothing and changes nothing", async () => {
		const repo = createRepo(FILES);
		const spy = parseSpy();
		unwrap(await indexRepo(repo.ports, ROOT, { parse: spy.parse }));
		expect(spy.calls()).toEqual([
			"src/index.ts",
			"src/math.ts",
			"src/shapes.ts",
		]);
		const before = dumpTables(repo.db);

		spy.reset();
		const report = unwrap(
			await indexRepo(repo.ports, ROOT, { parse: spy.parse }),
		);
		expect(spy.calls()).toEqual([]);
		expect(report.parsed).toEqual([]);
		expect(report.resolved).toEqual([]);
		expect(dumpTables(repo.db)).toEqual(before);
	});

	test("reports a grammar that fails to load as an error value", async () => {
		const repo = createRepo(FILES);
		const result = await indexRepo(repo.ports, ROOT, {
			parse: async () => ({
				ok: false,
				error: {
					kind: "grammar_load_failed",
					lang: "typescript",
					message: "boom",
				},
			}),
		});
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error.kind).toBe("parse");
	});

	test("keeps a file the parser cannot read, with no symbols", async () => {
		const repo = createRepo({ "a.ts": MATH });
		unwrap(
			await indexRepo(repo.ports, ROOT, {
				parse: async (path) => ({
					ok: false,
					error: { kind: "parse_failed", path, message: "wasm trap" },
				}),
			}),
		);
		const graph = snapshot(repo.db);
		expect(graph.files.map((f) => f.path)).toEqual(["a.ts"]);
		expect(nodeIds(graph)).toEqual(["a.ts"]);
	});

	test("reports a failing database as an error value and leaves no partial writes", async () => {
		const repo = createRepo(FILES);
		const real = createMemoryDb();
		let failNodes = true;
		const flaky: DbPort = {
			all: real.all,
			run: (sql, params) =>
				failNodes && sql.includes("INSERT INTO graph_nodes")
					? { ok: false, error: { kind: "query_failed", message: "disk full" } }
					: real.run(sql, params),
		};
		const result = await indexRepo({ ...repo.ports, db: flaky }, ROOT);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error.kind).toBe("db");
		expect(snapshot(real).files).toEqual([]);

		failNodes = false;
		unwrap(await indexRepo({ ...repo.ports, db: flaky }, ROOT));
		expect(snapshot(real).files).toHaveLength(3);
	});
});

describe("updateFiles", () => {
	test("an unchanged file is not re-parsed, only re-resolved when a symbol it uses changes", async () => {
		const repo = createRepo(FILES);
		const spy = parseSpy();
		unwrap(await indexRepo(repo.ports, ROOT, { parse: spy.parse }));

		await repo.write(
			"src/math.ts",
			`${MATH}\nexport function half(n: number): number {\n\treturn n / 2;\n}\n`,
		);
		spy.reset();
		const report = unwrap(
			await updateFiles(repo.ports, ROOT, ["src/math.ts", "src/shapes.ts"], {
				parse: spy.parse,
			}),
		);

		expect(spy.calls()).toEqual(["src/math.ts"]);
		expect(report.parsed).toEqual(["src/math.ts"]);
		expect(report.unchanged).toEqual(["src/shapes.ts"]);
		// Nothing looked `half` up, so the files that import math.ts stay as
		// they are (#725).
		expect(report.resolved).toEqual(["src/math.ts"]);
		expect(nodeIds(snapshot(repo.db))).toContain("src/math.ts#half");

		// `square` is used by shapes.ts alone, `cube` by index.ts alone.
		await repo.write("src/math.ts", MATH.replaceAll("square", "squared"));
		spy.reset();
		const renamed = unwrap(
			await updateFiles(repo.ports, ROOT, ["src/math.ts"], {
				parse: spy.parse,
			}),
		);
		expect(spy.calls()).toEqual(["src/math.ts"]);
		expect(renamed.resolved).toEqual(["src/math.ts", "src/shapes.ts"]);
		expect(edgeRows(snapshot(repo.db))).not.toContain(
			"src/shapes.ts#Circle.area -calls-> src/math.ts#square",
		);

		// Back again: shapes.ts is found by the name it still looks up.
		await repo.write("src/math.ts", MATH);
		const restored = unwrap(
			await updateFiles(repo.ports, ROOT, ["src/math.ts"]),
		);
		expect(restored.resolved).toEqual(["src/math.ts", "src/shapes.ts"]);
		expect(edgeRows(snapshot(repo.db))).toContain(
			"src/shapes.ts#Circle.area -calls-> src/math.ts#square",
		);
	});

	test("after an upgrade, an update before the full index costs no parse", async () => {
		const repo = createRepo(FILES);
		unwrap(await indexRepo(repo.ports, ROOT));
		const before = dumpTables(repo.db);
		// A store as version 1 left it: the next call upgrades and empties it.
		unwrap(
			repo.db.run(
				"UPDATE graph_meta SET value = '1' WHERE key = 'schema_version'",
			),
		);
		unwrap(await updateFiles(repo.ports, ROOT, ["src/math.ts"]));
		expect(unwrap(hasFullIndex(repo.db))).toBe(false);

		const spy = parseSpy();
		unwrap(await indexRepo(repo.ports, ROOT, { parse: spy.parse }));
		expect(spy.calls()).toEqual([]);
		expect(dumpTables(repo.db)).toEqual(before);
		expect(unwrap(hasFullIndex(repo.db))).toBe(true);
	});

	test("editing a Python file that hundreds import re-resolves only it (#725)", async () => {
		const importers = Object.fromEntries(
			Array.from({ length: 300 }, (_, i) => [
				`app/parts/p${i}/__init__.py`,
				"from app.core import Hub\n\ndef setup():\n    return Hub()\n",
			]),
		);
		const core = "class Hub:\n    def run(self):\n        return 1\n";
		const repo = createRepo({
			...importers,
			"app/__init__.py": "",
			"app/core.py": core,
		});
		unwrap(await indexRepo(repo.ports, ROOT));
		const edit = async (content: string) => {
			await repo.write("app/core.py", content);
			return unwrap(await updateFiles(repo.ports, ROOT, ["app/core.py"]))
				.resolved;
		};
		expect(await edit(`${core}\n\ndef extra():\n    return 2\n`)).toEqual([
			"app/core.py",
		]);
		// Every importer does use Hub, so losing it reaches them all.
		expect(await edit(core.replace("Hub", "Other"))).toHaveLength(301);
	});

	test("an import is kept as one row per place it looks, not per spelling", async () => {
		const repo = createRepo({
			"src/a.ts": 'import { x } from "./b/c";\nexport const y = x;\n',
		});
		unwrap(await indexRepo(repo.ports, ROOT));
		const deps = unwrap(repo.db.all("SELECT key FROM graph_deps"));
		expect(deps).toEqual([{ key: "p:src/b/c" }]);
		// Whichever spelling appears, the importer is resolved again.
		await repo.write("src/b/c/index.ts", "export const x = 1;\n");
		const report = unwrap(
			await updateFiles(repo.ports, ROOT, ["src/b/c/index.ts"]),
		);
		expect(report.resolved).toEqual(["src/a.ts", "src/b/c/index.ts"]);
	});

	test("accepts absolute paths and ignores paths outside the root or without a grammar", async () => {
		const repo = createRepo(FILES);
		unwrap(await indexRepo(repo.ports, ROOT));
		await repo.write("src/math.ts", "export function square() {}\n");
		const report = unwrap(
			await updateFiles(repo.ports, ROOT, [
				`${ROOT}/src/math.ts`,
				"/elsewhere/x.ts",
				"../outside.ts",
				"README.md",
			]),
		);
		expect(report.parsed).toEqual(["src/math.ts"]);
		expect(nodeIds(snapshot(repo.db))).not.toContain("src/math.ts#cube");
	});

	test("a rename moves its nodes and edges without re-parsing the moved file", async () => {
		const repo = createRepo(FILES);
		const spy = parseSpy();
		unwrap(await indexRepo(repo.ports, ROOT, { parse: spy.parse }));

		await repo.remove("src/math.ts");
		await repo.write("src/arith.ts", MATH);
		await repo.write("src/shapes.ts", SHAPES.replace('"./math"', '"./arith"'));
		await repo.write("src/index.ts", INDEX.replace('"./math"', '"./arith"'));
		spy.reset();
		const report = unwrap(
			await updateFiles(
				repo.ports,
				ROOT,
				["src/math.ts", "src/arith.ts", "src/shapes.ts", "src/index.ts"],
				{ parse: spy.parse },
			),
		);

		// Same content under a new path: the stored parse is reused by hash.
		expect(spy.calls()).toEqual(["src/index.ts", "src/shapes.ts"]);
		expect(report.reused).toEqual(["src/arith.ts"]);
		expect(report.removed).toEqual(["src/math.ts"]);

		const graph = snapshot(repo.db);
		expect(nodeIds(graph).filter((id) => id.startsWith("src/math.ts"))).toEqual(
			[],
		);
		expect(edgeRows(graph)).toEqual([
			"src/arith.ts#cube -calls-> src/arith.ts#square",
			"src/index.ts -imports-> src/arith.ts",
			"src/index.ts -imports-> src/shapes.ts",
			"src/index.ts#main -calls-> src/arith.ts#cube",
			"src/index.ts#main -calls-> src/shapes.ts#Circle",
			"src/shapes.ts -imports-> src/arith.ts",
			"src/shapes.ts#Circle.area -calls-> src/arith.ts#square",
			"src/shapes.ts#Circle.area -calls-> src/shapes.ts#Circle.scale",
		]);
	});

	test("deleting a file removes its nodes and every edge that pointed at them", async () => {
		const repo = createRepo(FILES);
		unwrap(await indexRepo(repo.ports, ROOT));

		await repo.remove("src/math.ts");
		const report = unwrap(await updateFiles(repo.ports, ROOT, ["src/math.ts"]));
		expect(report.removed).toEqual(["src/math.ts"]);

		const graph = snapshot(repo.db);
		expect(graph.files.map((f) => f.path)).toEqual([
			"src/index.ts",
			"src/shapes.ts",
		]);
		expect(nodeIds(graph).some((id) => id.startsWith("src/math.ts"))).toBe(
			false,
		);
		expect(edgeRows(graph)).toEqual([
			"src/index.ts -imports-> src/shapes.ts",
			"src/index.ts#main -calls-> src/shapes.ts#Circle",
			"src/shapes.ts#Circle.area -calls-> src/shapes.ts#Circle.scale",
		]);
		// Its stored parse is pruned once no path points at that content.
		const blobs = unwrap(repo.db.all("SELECT hash FROM graph_blobs"));
		expect(blobs).toHaveLength(2);
	});

	test("adding a file resolves references that were dangling before", async () => {
		const repo = createRepo({ "src/shapes.ts": SHAPES });
		unwrap(await indexRepo(repo.ports, ROOT));
		expect(edgeRows(snapshot(repo.db))).toEqual([
			"src/shapes.ts#Circle.area -calls-> src/shapes.ts#Circle.scale",
		]);

		await repo.write("src/math.ts", MATH);
		unwrap(await updateFiles(repo.ports, ROOT, ["src/math.ts"]));
		expect(edgeRows(snapshot(repo.db))).toContain(
			"src/shapes.ts#Circle.area -calls-> src/math.ts#square",
		);
	});

	test("a Go package or Java class that appears later resolves imports that pointed nowhere", async () => {
		const repo = createRepo({
			"cmd/main.go": [
				"package main",
				"",
				'import "github.com/acme/repo/units"',
				"",
				"func main() { units.Pi() }",
				"",
			].join("\n"),
			"app/Main.java": [
				"import com.acme.Geometry;",
				"public class Main {",
				"\tpublic void run() { Geometry.square(); }",
				"}",
				"",
			].join("\n"),
		});
		unwrap(await indexRepo(repo.ports, ROOT));
		expect(edgeRows(snapshot(repo.db))).toEqual([]);

		await repo.write(
			"units/pi.go",
			"package units\n\nfunc Pi() int { return 3 }\n",
		);
		await repo.write(
			"lib/com/acme/Geometry.java",
			"public class Geometry {\n\tpublic static int square() { return 1; }\n}\n",
		);
		unwrap(
			await updateFiles(repo.ports, ROOT, [
				"units/pi.go",
				"lib/com/acme/Geometry.java",
			]),
		);
		expect(edgeRows(snapshot(repo.db))).toEqual([
			"app/Main.java -imports-> lib/com/acme/Geometry.java",
			"app/Main.java#Main.run -calls-> lib/com/acme/Geometry.java#Geometry.square",
			"cmd/main.go -imports-> units/pi.go",
			"cmd/main.go#main -calls-> units/pi.go#Pi",
		]);
	});
});
