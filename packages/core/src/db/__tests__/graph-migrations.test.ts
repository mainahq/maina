import { describe, expect, test } from "bun:test";
import { hasFullIndex } from "../../graph/store/index";
import type { DbPort } from "../../ports/index";
import { createMemoryDb } from "../../ports/testing";
import { GRAPH_SCHEMA_VERSION, migrateGraphStore } from "../graph-migrations";

function tables(db: DbPort): readonly string[] {
	const rows = db.all(
		"SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'graph_%' ORDER BY name",
	);
	return rows.ok ? rows.value.map((r) => String(r.name)) : [];
}

describe("migrateGraphStore", () => {
	test("creates the graph tables and records the schema version", () => {
		const db = createMemoryDb();
		expect(migrateGraphStore(db)).toEqual({ ok: true, value: undefined });
		expect(tables(db)).toEqual([
			"graph_blobs",
			"graph_deps",
			"graph_edges",
			"graph_files",
			"graph_meta",
			"graph_nodes",
		]);
		const version = db.all(
			"SELECT value FROM graph_meta WHERE key = 'schema_version'",
		);
		expect(version).toEqual({
			ok: true,
			value: [{ value: String(GRAPH_SCHEMA_VERSION) }],
		});
	});

	test("is idempotent", () => {
		const db = createMemoryDb();
		expect(migrateGraphStore(db).ok).toBe(true);
		expect(migrateGraphStore(db).ok).toBe(true);
		expect(tables(db)).toHaveLength(6);
	});

	test("a version 1 store is emptied for a new full index, its parses kept", () => {
		const db = createMemoryDb();
		expect(migrateGraphStore(db).ok).toBe(true);
		for (const sql of [
			"UPDATE graph_meta SET value = '1' WHERE key = 'schema_version'",
			"INSERT INTO graph_meta (key, value) VALUES ('indexed', '1')",
			"INSERT INTO graph_files (path, hash, lang, is_test) VALUES ('a.ts', 'h', 'typescript', 0)",
			"INSERT INTO graph_blobs (hash, lang, facts) VALUES ('h', 'typescript', '{}')",
			"INSERT INTO graph_deps (key, path) VALUES ('p:b.ts', 'a.ts')",
		]) {
			expect(db.run(sql).ok).toBe(true);
		}
		expect(hasFullIndex(db)).toEqual({ ok: true, value: false });
		const count = (table: string) =>
			db.all(`SELECT COUNT(*) AS n FROM ${table}`);
		expect(count("graph_files")).toEqual({ ok: true, value: [{ n: 0 }] });
		expect(count("graph_deps")).toEqual({ ok: true, value: [{ n: 0 }] });
		expect(count("graph_blobs")).toEqual({ ok: true, value: [{ n: 1 }] });
	});

	test("a step another process applied meanwhile is not applied again", () => {
		const real = createMemoryDb();
		expect(migrateGraphStore(real).ok).toBe(true);
		const set = (version: number) =>
			real.run(
				`UPDATE graph_meta SET value = '${version}' WHERE key = 'schema_version'`,
			);
		set(1);
		// The other process upgrades and rebuilds just before this one's lock.
		const raced: DbPort = {
			all: real.all,
			run: (sql, params) => {
				if (sql === "BEGIN IMMEDIATE") {
					set(GRAPH_SCHEMA_VERSION);
					real.run(
						"INSERT INTO graph_files (path, hash, lang, is_test) VALUES ('a.ts', 'h', 'typescript', 0)",
					);
				}
				return real.run(sql, params);
			},
		};
		expect(migrateGraphStore(raced)).toEqual({ ok: true, value: undefined });
		expect(real.all("SELECT path FROM graph_files")).toEqual({
			ok: true,
			value: [{ path: "a.ts" }],
		});
		// The lock was released.
		expect(real.run("BEGIN IMMEDIATE").ok).toBe(true);
	});

	test("refuses a store written by a newer schema instead of using it", () => {
		const db = createMemoryDb();
		expect(migrateGraphStore(db).ok).toBe(true);
		db.run(
			`UPDATE graph_meta SET value = '${GRAPH_SCHEMA_VERSION + 1}' WHERE key = 'schema_version'`,
		);
		const result = migrateGraphStore(db);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error.message).toContain("newer");
	});

	test("refuses an unreadable schema version", () => {
		const db = createMemoryDb();
		expect(migrateGraphStore(db).ok).toBe(true);
		db.run(
			"UPDATE graph_meta SET value = 'garbage' WHERE key = 'schema_version'",
		);
		const result = migrateGraphStore(db);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error.message).toContain("schema version");
	});

	test("rolls a failed step back and reports it", () => {
		const real = createMemoryDb();
		const failing: DbPort = {
			all: real.all,
			run: (sql, params) =>
				sql.includes("CREATE TABLE graph_edges")
					? { ok: false, error: { kind: "query_failed", message: "no space" } }
					: real.run(sql, params),
		};
		const result = migrateGraphStore(failing);
		expect(result).toEqual({
			ok: false,
			error: { kind: "query_failed", message: "no space" },
		});
		expect(tables(real)).toEqual(["graph_meta"]);
		expect(migrateGraphStore(real).ok).toBe(true);
		expect(tables(real)).toHaveLength(6);
	});
});
