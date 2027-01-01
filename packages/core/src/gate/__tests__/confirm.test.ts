/**
 * What asks first although it can be undone (#716): installing packages,
 * starting containers, broad permission changes, stopping processes and
 * editing CI workflows, each as a class of its own.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { type ActionClass, DEFAULT_POLICY } from "../../policy/defaults";
import { classifyAction } from "../classify";
import type { GateContext } from "../events";
import { evaluateRules } from "../rules";
import { gateContext, ROOT, shellEvent, writeEvent } from "./helpers";

let ctx: GateContext;
beforeAll(async () => {
	ctx = await gateContext();
});

const classesOf = (command: string) => classifyAction(shellEvent(command), ctx);

function each(
	cls: ActionClass,
	asks: readonly string[],
	stays: readonly string[],
): void {
	for (const command of asks) {
		expect(classesOf(command), command).toContain(cls);
		expect(
			evaluateRules(shellEvent(command), DEFAULT_POLICY, ctx).kind,
			command,
		).toBe("ask");
	}
	for (const command of stays) {
		expect(classesOf(command), command).not.toContain(cls);
	}
}

describe("asks first", () => {
	test("installing packages is deps.install; following the lockfile is not", () => {
		each(
			"deps.install",
			[
				"npm install",
				"npm i lodash",
				"npm --prefix web install zod",
				"npm install -g tsx",
				"bun add zod",
				"bun install",
				"pnpm --filter web add zod",
				"pnpm -w add zod",
				"yarn",
				"yarn add react",
				"yarn global add serve",
				"yarn workspace web add react",
				"deno add npm:chalk",
				"pip install requests",
				"pip3 install -r requirements.txt",
				"python3 -m pip install requests",
				"uv add httpx",
				"uv pip install httpx",
				"uv tool install ruff",
				"poetry add httpx",
				"conda install -n env numpy",
				"cargo add serde",
				"cargo install ripgrep",
				"go get example.com/x",
				"go install example.com/x@latest",
				"gem install rails",
				"bundle install",
				"composer require monolog/monolog",
				"brew install jq",
				"apt-get install -y nginx",
				"apk add curl",
				"sudo apt install nginx",
				"cd web && npm install",
				"sh -c 'npm install left-pad'",
			],
			[
				"npm ci",
				"bun install --frozen-lockfile",
				"pnpm install --frozen-lockfile",
				"yarn install --immutable",
				"poetry install",
				"uv sync",
				"npm run install",
				"npm test",
				"npm install --help",
				"npm ls",
				"yarn --version",
				"yarn test",
				"yarn workspace web test",
				"bun test add",
				"bun run add",
				"cargo build",
				"cargo install --path .",
				"go install ./cmd/api",
				"go build ./...",
				"pip list",
				"uv run pytest",
				"uv pip list",
				"brew list",
			],
		);
	});

	test("starting a container is container.run", () => {
		each(
			"container.run",
			[
				"docker run --rm -it node:22 bash",
				"docker run ubuntu bash --help",
				"docker container run nginx",
				"docker create nginx",
				"docker start api",
				"docker compose up -d",
				"docker compose -f dev.yml run web sh",
				"docker-compose up",
				"podman run alpine",
			],
			[
				"docker ps",
				"docker logs api",
				"docker build -t app .",
				"docker stop api",
				"docker compose down",
				"docker compose ps",
				"docker run --help",
			],
		);
	});

	test("a broad permission change is fs.permissions; one file's bit is not", () => {
		each(
			"fs.permissions",
			[
				"chmod -R 755 scripts",
				"chmod -R +x scripts",
				"chmod 777 build.sh",
				"chmod 0666 db.sqlite",
				"chmod a+w notes.txt",
				"chmod o=rw notes.txt",
				"chmod u+x,o+w notes.txt",
				"chown -R dev:dev .",
				"chgrp --recursive staff src",
			],
			[
				"chmod +x scripts/build.sh",
				"chmod 755 scripts/build.sh",
				"chmod 644 README.md",
				"chmod u+w notes.txt",
				"chmod o-w notes.txt",
				"chown dev notes.txt",
				"chmod -R 777 /tmp/scratch",
			],
		);
	});

	test("stopping a process is process.stop; a check or the shell's own job is not", () => {
		each(
			"process.stop",
			[
				"kill 123",
				"kill -9 123",
				"kill -s TERM 123",
				'kill "$PID"',
				"pkill node",
				"pkill -f vite",
				"killall node",
				"lsof -ti:3000 | xargs kill -9",
				"kill $(lsof -ti:3000)",
			],
			[
				"kill -0 123",
				"kill -s 0 123",
				"kill -l",
				"kill %1",
				"kill $!",
				'kill -9 "$!"',
				"pgrep node",
				"ps aux",
			],
		);
	});

	test("editing what CI runs is ci.write, from a file tool or the shell", () => {
		each(
			"ci.write",
			[
				"echo x > .github/workflows/ci.yml",
				"sed -i s/a/b/ .github/workflows/ci.yml",
				"cp ci.yml .github/workflows",
				"cp -r ci/. .github/workflows",
				"cp -r workflows .github",
				"mv .github/workflows/ci.yml old.yml",
				"rm .github/workflows/ci.yml",
				"tee .gitlab-ci.yml < x",
				"touch .circleci/config.yml",
			],
			[
				"cat .github/workflows/ci.yml",
				"cp .github/workflows/ci.yml /tmp/ci.yml",
				"mkdir -p .github/workflows",
				"echo x > .github/CODEOWNERS",
				"echo x > docs/workflows/ci.yml",
				"echo x > /tmp/a/.github/workflows/ci.yml",
			],
		);
		for (const path of [
			".github/workflows/ci.yml",
			`${ROOT}/.github/workflows/nested/x.yaml`,
			".github/actions/setup/action.yml",
			"Jenkinsfile",
			"azure-pipelines.yml",
		]) {
			expect(classifyAction(writeEvent(path), ctx), path).toEqual(["ci.write"]);
		}
		expect(classifyAction(writeEvent("src/index.ts"), ctx)).toEqual([
			"fs.write",
		]);
	});

	test("a policy can allow one of them without the others", () => {
		const policy = {
			...DEFAULT_POLICY,
			action_classes: {
				...DEFAULT_POLICY.action_classes,
				"deps.install": { irreversible: false, verdict: "allow" as const },
			},
		};
		const kind = (command: string) =>
			evaluateRules(shellEvent(command), policy, ctx).kind;
		expect(kind("npm install")).toBe("no_rule");
		expect(kind("docker run alpine")).toBe("ask");
	});
});
