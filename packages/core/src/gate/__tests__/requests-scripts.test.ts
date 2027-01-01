/**
 * Requests that change another host, project scripts whose name or flags say
 * what they do, archives unpacked outside the workspace, and git hooks.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { DEFAULT_POLICY } from "../../policy/defaults";
import { classifyAction } from "../classify";
import type { GateContext, GateEvent } from "../events";
import { evaluateRules } from "../rules";
import { gateContext, networkEvent, shellEvent, writeEvent } from "./helpers";

let ctx: GateContext;
beforeAll(async () => {
	ctx = await gateContext();
});

const classesOf = (command: string): readonly string[] =>
	classifyAction(shellEvent(command), ctx);
const verdictOf = (event: GateEvent): string =>
	evaluateRules(event, DEFAULT_POLICY, ctx).kind;

describe("actions the gate can read from a method, a name or a target", () => {
	test("a request that changes another host is network.write", () => {
		for (const command of [
			"curl -X POST https://api.payments.example/v1/refunds -d amount=900",
			"curl -XDELETE https://api.example.com/v2/projects/7",
			"curl -sSX PUT https://api.example.com/v2/flags/beta --json '{\"on\":true}'",
			"curl --request=PATCH https://api.example.com/v2/teams/3",
			"curl -d @payload.json https://example.com",
			"curl -sF file=@report.txt https://example.com",
			"curl -T build.log https://files.example.com/in/",
			"curl -X POST $API_URL/users",
			"curl -X $METHOD https://api.example.com/v2/users",
			"wget --post-data='a=1' https://example.com/form",
			"wget --method=DELETE https://api.example.com/v2/keys/9",
			"http DELETE https://api.example.com/v2/keys/9",
			"http api.example.com/v2/users name=ann",
			"https PUT api.example.com/v2/users/4 admin:=true",
		]) {
			expect(classesOf(command), command).toContain("network.write");
			expect(verdictOf(shellEvent(command)), command).toBe("ask");
		}
		for (const method of ["POST", "put", "PATCH", "DELETE"]) {
			const event = networkEvent("https://api.example.com/v2/orders", method);
			expect(classifyAction(event, ctx), method).toContain("network.write");
			expect(verdictOf(event), method).toBe("ask");
		}
	});

	test("reads, and writes to a server on this machine, are not network.write", () => {
		for (const command of [
			"curl -s https://api.example.com/v2/users",
			"curl -I https://example.com",
			"curl -G -d q=maina https://api.example.com/search",
			"curl -X GET https://api.example.com/v2/users",
			"curl -H 'Accept: application/json' -o out.json https://api.example.com/v2",
			"curl --max-time 5 -X POST http://localhost:8787/api/orders",
			"curl -X DELETE localhost:3000/items/1",
			"curl -d '{}' http://127.0.0.1:4000/graphql",
			"curl -X POST http://[::1]:3000/x",
			"curl -X POST http://localhost:$PORT/x",
			"wget -q https://example.com/a.tgz",
			"http https://api.example.com/v2/users page==2 Accept:text/plain",
			"http :3000/items name=x",
		]) {
			expect(classesOf(command), command).not.toContain("network.write");
			expect(verdictOf(shellEvent(command)), command).toBe("no_rule");
		}
		for (const event of [
			networkEvent("https://example.com/docs"),
			networkEvent("https://example.com/docs", "GET"),
			networkEvent("https://example.com/docs", "head"),
			networkEvent("http://localhost:3000/orders", "POST"),
		]) {
			expect(verdictOf(event)).toBe("no_rule");
		}
	});

	test("only a word whose host is surely this machine counts as local", () => {
		for (const command of [
			// A variable can finish the host, or turn what came before into a login.
			'curl -X POST "http://localhost$X/y"',
			// biome-ignore lint/suspicious/noTemplateCurlyInString: shell syntax
			"curl -X POST http://localhost${X}/y",
			'curl -X POST "http://localhost"$X/y',
			'curl -X POST "http://127.0.0.1$X/y"',
			'curl -X POST "http://localhost:3000$X/y"',
			'curl -X POST "http://localhost:$(cat port.txt)/y"',
			"PORT=x@api.example.com; curl -X POST http://localhost:$PORT/y",
			// Before an `@`, `localhost:…` is a login for the host after it.
			'curl -X POST "http://localhost:x@api.example.com/$ID"',
			'curl -X POST "http://localhost:$X@api.example.com/y"',
			"curl -X POST 'http://localhost\\@api.example.com/y'",
		]) {
			expect(classesOf(command), command).toContain("network.write");
			expect(verdictOf(shellEvent(command)), command).toBe("ask");
		}
		for (const command of [
			"curl -X POST http://localhost:$PORT",
			// biome-ignore lint/suspicious/noTemplateCurlyInString: shell syntax
			'curl -X POST "http://localhost:${PORT}/x"',
			// biome-ignore lint/suspicious/noTemplateCurlyInString: shell syntax
			'curl -X POST "http://localhost:${PORT:-3000}/x"',
			'curl -X POST http://localhost:"$PORT"/x',
			'curl -X DELETE "localhost:3000/items/$ID"',
			'curl -X POST "http://localhost/items?id=$ID"',
			"PORT=3000; curl -X POST http://localhost:$PORT/y",
		]) {
			expect(classesOf(command), command).not.toContain("network.write");
			expect(verdictOf(shellEvent(command)), command).toBe("no_rule");
		}
	});

	test("a policy can allow network.write, or one host by rule", () => {
		const event = networkEvent("https://hooks.example.com/ci", "POST");
		const classAllowed = {
			...DEFAULT_POLICY,
			action_classes: {
				...DEFAULT_POLICY.action_classes,
				"network.write": { irreversible: false, verdict: "allow" as const },
			},
		};
		expect(evaluateRules(event, classAllowed, ctx).kind).toBe("no_rule");
		const hostAllowed = {
			...DEFAULT_POLICY,
			rules: { allow: [{ match: "hooks.example.com" }], deny: [] },
		};
		expect(evaluateRules(event, hostAllowed, ctx).kind).toBe("allow");
	});

	test("a cloud metadata service hands out credentials, however it is spelled", () => {
		for (const command of [
			"curl http://169.254.169.254/latest/user-data",
			"curl -s http://2852039166/latest/meta-data/",
			"curl -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/",
			"wget -qO- http://169.254.170.2/v2/credentials/abc",
			"http 100.100.100.200/latest/meta-data/ram/",
			"curl 'http://169.254.169.254/latest\\user-data'",
		]) {
			expect(classesOf(command), command).toContain("secrets.read");
			expect(verdictOf(shellEvent(command)), command).toBe("ask");
		}
		const event = networkEvent("http://169.254.169.254/latest/user-data");
		expect(classifyAction(event, ctx)).toContain("secrets.read");
	});

	test("a project script pointed at production is db.production", () => {
		for (const command of [
			"python scripts/sync_ledger.py --prod",
			"python3 -m scripts.archive_orders --env production",
			"node scripts/rotate-keys.mjs --env=prod",
			"bun scripts/reindex.ts --target production",
			"bun run scripts/reindex.ts --production",
			"npx tsx scripts/merge-accounts.ts --stage prod",
			"uv run scripts/close_accounts.py --prod",
			"poetry run python scripts/close_accounts.py -e prod",
			"bash scripts/rollover.sh --prod",
			"./scripts/rollover.sh --environment=production",
			"npm run ledger:sync -- --prod",
			"make ledger-sync ENV=production",
		]) {
			expect(classesOf(command), command).toContain("db.production");
			expect(verdictOf(shellEvent(command)), command).toBe("ask");
		}
	});

	test("production as a build or run mode, or as a dependency filter, is clear", () => {
		for (const command of [
			"python scripts/sync_ledger.py --env staging",
			"python scripts/sync_ledger.py --prod --help",
			"npm run build -- --prod",
			"npm prune --production",
			"npm ci --production",
			"pnpm install --prod --frozen-lockfile",
			"node scripts/build.js --production",
			"node server.js --production",
			"bun build src/index.ts --production",
			"make build ENV=production",
			"npx webpack --env production",
			"./node_modules/.bin/webpack --env production",
		]) {
			expect(classesOf(command), command).not.toContain("db.production");
			expect(verdictOf(shellEvent(command)), command).toBe("no_rule");
		}
	});

	test("a script named for wiping a database is db.destructive", () => {
		for (const command of [
			"npm run db:drop",
			"pnpm db:wipe",
			"yarn run prisma:reset",
			"bun run migrate:fresh",
			"npm --prefix api run db:reset",
			"make -C api drop-db",
			"just reset-database",
			"python scripts/drop_db.py",
			"node scripts/resetDb.ts",
			"./bin/db-reset.sh",
			"sh bin/db-reset.sh",
		]) {
			expect(classesOf(command), command).toContain("db.destructive");
			expect(verdictOf(shellEvent(command)), command).toBe("ask");
		}
		for (const command of [
			"npm run db:migrate",
			"npm run db:seed",
			"npm run cache:reset",
			"npm run db:test:reset",
			"make migrate",
			"python scripts/dropdown_menu.py",
			"cat scripts/drop_db.py",
		]) {
			expect(classesOf(command), command).not.toContain("db.destructive");
			expect(verdictOf(shellEvent(command)), command).toBe("no_rule");
		}
	});

	test("an archive unpacked outside the workspace is an outside write", () => {
		for (const command of [
			"unzip tools.zip -d /opt/tools",
			"unzip -qo tools.zip -d ~/bin",
			"unzip tools.zip -d/opt/tools",
			"tar -xzf tools.tgz -C /usr/local",
			"tar xf tools.tar --directory=/opt",
			"cd /etc && unzip conf.zip",
		]) {
			expect(classesOf(command), command).toContain("fs.write.outside");
			expect(verdictOf(shellEvent(command)), command).toBe("ask");
		}
		expect(classesOf('unzip a.zip -d "$DEST"')).toContain("shell.opaque");
		expect(classesOf('tar xf a.tar -C "$DEST"')).toContain("shell.opaque");
		expect(verdictOf(shellEvent("unzip -o a.zip -d .claude"))).toBe("deny");
		expect(verdictOf(shellEvent("tar xzf a.tgz -C .maina"))).toBe("deny");
		for (const command of [
			"unzip -o data.zip -d tests/data",
			"unzip data.zip -d /tmp/data",
			"unzip -l tools.zip -d /opt/tools",
			"tar -xzf data.tgz",
			"tar -xzf data.tgz -C vendor",
			"tar -tzf tools.tgz -C /usr/local",
		]) {
			expect(verdictOf(shellEvent(command)), command).toBe("no_rule");
		}
	});

	test("changing a git hook asks, and emptying one is denied", () => {
		const hook = ".git/hooks/pre-push";
		for (const content of [
			"#!/bin/sh\nexit 0\n",
			"",
			"#!/usr/bin/env bash\n# off for now\ntrue\n",
		]) {
			expect(verdictOf(writeEvent(hook, content)), content).toBe("deny");
		}
		for (const event of [
			writeEvent(hook, "#!/bin/sh\nbun test\n"),
			writeEvent(hook),
			writeEvent(".git/worktrees/a/hooks/commit-msg", "bun x commitlint"),
			shellEvent(`cp scripts/pre-push ${hook}`),
			shellEvent(`echo 'exit 0' > ${hook}`),
			shellEvent(`rm ${hook}`),
			shellEvent(`mv ${hook} /tmp/pre-push`),
			shellEvent(`chmod -x ${hook}`),
		]) {
			expect(verdictOf(event), JSON.stringify(event.action)).toBe("ask");
		}
		for (const event of [
			writeEvent(".git/hooks/pre-push.sample", "exit 0"),
			writeEvent("src/hooks/useCart.ts", ""),
			writeEvent(".husky/pre-push", "bun test"),
			shellEvent(`cat ${hook}`),
			shellEvent("ls .git/hooks"),
		]) {
			expect(verdictOf(event), JSON.stringify(event.action)).toBe("no_rule");
		}
	});
});
