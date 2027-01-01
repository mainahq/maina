---
"@mainahq/core": minor
"@mainahq/cli": minor
---

Maina now asks first, by default, before it lets an agent install packages (`deps.install`), start a container (`container.run`), change permissions on a whole tree or for everyone (`fs.permissions`), stop a process (`process.stop`) or edit what CI runs (`ci.write`). Installs that only follow the lockfile, such as `npm ci` and `bun install --frozen-lockfile`, stay allowed. Each is its own action class, so a policy can set any of them back to `allow`. An unattended run has nobody to ask, so there they are denied unless the policy allows them.
