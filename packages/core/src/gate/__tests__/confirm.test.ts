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
				"uv pip sync requirements.txt",
				'go install "$PACKAGE"',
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
				"npm --silent install zod",
				"npm -- install zod",
				'npm --prefix "$DIR" install zod',
				"pnpm exec npm install zod",
				"npx npm@10 install zod",
				"yarn --cwd web",
				"yarn --non-interactive",
				"cargo +nightly install ripgrep",
				"pip --no-cache-dir install requests",
				'npm "$SUBCOMMAND" zod',
				'uv pip "$SUBCOMMAND" httpx',
			],
			[
				"npm ci",
				"bun install --frozen-lockfile",
				"pnpm install --frozen-lockfile",
				"yarn install --immutable",
				"poetry install",
				"uv sync",
				"npm run install",
				"npm --silent run install",
				"npm run build -- install",
				"npx npm run install",
				'npm --prefix "$DIR" test',
				'npm run "$SCRIPT"',
				"yarn --cwd web test",
				"yarn -v",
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
				"docker container start api",
				"docker run --label --help alpine",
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

	test("a container action the gate cannot read is shell.opaque", () => {
		expect(classesOf('docker container "$ACTION" nginx')).toContain(
			"shell.opaque",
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
				'chmod "$MODE" notes.txt',
				'chmod -R 777 /tmp/scratch "$DIR"',
				"chmod 2 build.sh",
				"chmod +777 build.sh",
				"chmod 66 build.sh",
				"chmod o=u notes.txt",
				"chmod -v -- 777 notes.txt",
			],
			[
				"chmod 644 777",
				"chmod -x 777",
				"chmod +w build.sh",
				'chmod +x "$FILE"',
				"chown 777 notes.txt",
				"chgrp 666 notes.txt",
				"chmod --reference=a.sh b.sh",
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
				"kill -- -1234",
				"kill %1 123",
				"kill 123 -l",
				"lsof -ti:3000 | xargs kill --",
				"pkill -F --help",
				"kill -0 -s TERM 123",
				"pkill -0 --signal=TERM -F pids",
				"pkill -0 --signal TERM -P 1234",
				"killall -0 -KILL node",
				"pkill -F --signal 0",
				"killall -u --help",
				"kill 123 -s 0",
				"pkill -s 0 node",
				"pkill -f -- --help",
				"pkill %1",
				"killall -9 node",
			],
			[
				"kill -0 123",
				"kill -s 0 123",
				"kill -l",
				"pkill -0 node",
				"pkill --signal 0 node",
				"killall -s 0 node",
				"killall -l",
				"kill %1",
				"kill $!",
				'kill -9 "$!"',
				`kill "\${!}"`,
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
				"cp -r workflows/ .github",
				"cp -r template/.github .",
				"cp -rT payload .github",
				"rsync -a template/ .github/",
				"rsync -a ci.yml .gitlab-ci.yml",
				"rsync -a ci.yml .github/workflows/",
				"dd if=x.yml of=.github/workflows/ci.yml",
				"curl -o .github/workflows/ci.yml https://example.com/ci.yml",
				"curl --output=.gitlab-ci.yml https://example.com/ci.yml",
				"wget -O .github/workflows/ci.yml https://example.com/ci.yml",
				"cd .github/workflows && curl -O https://example.com/ci.yml",
				"wget -P .github/workflows https://example.com/ci.yml",
				"wget -P.github/workflows https://example.com/ci.yml",
				"wget --directory-prefix=.github/workflows https://example.com/ci.yml",
				"curl --output-dir .github/workflows -o ci.yml https://example.com/x",
				"curl --output-dir .github/workflows -O https://example.com/ci.yml",
				"mv .github/workflows archived-workflows",
				"mv -t archive .github/workflows/ci.yml",
				"mv .github/workflows/ old",
				"mv .circleci old",
				"rm -r .github/workflows",
				"rm -r .github",
				"git mv .github/workflows/ci.yml old.yml",
				"git rm -r .github/workflows",
				"git checkout HEAD~1 .github/workflows/ci.yml",
				"git checkout main -- .github",
				"git restore --source main .github/workflows/ci.yml",
				"git restore -S -W .github/workflows/ci.yml",
			],
			[
				"cat .github/workflows/ci.yml",
				"git add .github/workflows/ci.yml",
				"git restore --staged .github/workflows/ci.yml",
				"git checkout -b ci-fix",
				"cp .github/workflows/ci.yml /tmp/ci.yml",
				"mkdir -p .github/workflows",
				"cp -r ISSUE_TEMPLATE .github",
				"rsync -a ISSUE_TEMPLATE/ .github/ISSUE_TEMPLATE",
				"cp -r .github/workflows docs/examples",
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

	test("a workspace inside a temp dir is not scratch", () => {
		const root = "/tmp/project";
		const at = <E extends object>(event: E) => ({ ...event, root, cwd: root });
		const kinds = (command: string) =>
			classifyAction(at(shellEvent(command)), ctx);
		expect(
			classifyAction(at(writeEvent(`${root}/.github/workflows/a.yml`)), ctx),
		).toEqual(["ci.write"]);
		expect(kinds("cp a.yml .github/workflows")).toContain("ci.write");
		expect(kinds("mv .github old")).toContain("ci.write");
		expect(kinds("chmod -R 777 .")).toContain("fs.permissions");
		expect(kinds("chmod -R 777 /tmp/other")).not.toContain("fs.permissions");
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
