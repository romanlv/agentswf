---
id: "009"
title: Run agents.wf on another machine from GitHub
summary: One naming rule across the repository, an engine that provides the author surface to a workflow in any folder, `awf --version` and a Bun check, and an install anyone can follow are built. Left are the second machine and the look-alike names.
type: story
status: in-progress
discovered_in: "ADR 0005, 2026-09-27"
depends_on: []
---

# Run agents.wf on another machine from GitHub

A workflow in any folder runs under `awf` with nothing installed or linked beside it, and a machine
that has never seen this repository can install awf by following the docs. The names are
[ADR 0005](../adr/0005-published-as-agentswf.md) and [ADR 0013](../adr/0013-the-agent-command-is-wfa.md);
installing is [Install](https://agents.wf/guide/install).

The story was written for a 0.0.1 tag installed from a clone, with nothing on npm. `agentswf` and
`@agentswf/*` have since been published, so an install is `bun add -g agentswf`; there is no `v0.0.1`
tag, the first is `v0.1.0`. What the launch left open is [[npm-launch]].

## What remains

Tasks 1 to 4 (the names, the served author surface, `--version` and the Bun check, the README and MIT
LICENSE) are done.

- **Task 5. The owner's second machine runs one of their workflows with a live agent.** Not recorded
  as done. What it needs that Install doesn't say goes into Install. Open: which OS it is. On Linux,
  check that `env -S` in the command's shebang works; it is fine on macOS and expected from GNU
  coreutils 8.30, unverified.
- **Task 6. Names a reader would mistake for agents.wf's are reserved, by the owner.** The empty npm
  organisations `@agents-wf` and `@agentwf`, and the GitHub organisations `agents-wf` and `agentwf`
  with a profile that points to the project. Proof: `registry.npmjs.org/-/org/{name}/package` returns
  `{}` and `api.github.com/users/{name}` returns an organisation. An npm organisation can be created
  empty; an unscoped name, such as `agentwf`, is held only by publishing it.
- **The repository's move to `agentswf/awf`,** decided 2026-09-28 with a new `agentswf` organisation,
  hasn't happened: it is `romanlv/agentswf`, and the manifests, `awf init` and the site link there.
  GitHub redirects the old URL after a transfer.

## Decisions

- **`@agentswf` over the other scopes.** It was free on npm and GitHub (checked 2026-09-28) and is the
  package's own name; `@awf` is held, and `@agents-wf` would give readers two spellings.
- **`awf` stays the command** though GitHub's Agentic Workflows Firewall installs one of that name: it
  clashes only on a machine that has both.
- **The engine serves the author surface as Bun virtual modules** (`workflow-loader.ts`), so a
  workflow always runs against the engine's version, and its schemas are the ones results are checked
  with. Adding a name to the list is cheap; removing one breaks workflows. Rejected: the workflow
  folder's own copy at run time, which can disagree with the engine and needs an install.
- **Not a git dependency:** `bun add github:…` installs the repository's root package, the private
  workspace; Bun can't take one from a subdirectory.
- **Not GitHub Packages:** it takes only scoped names, so not `agentswf`, and every machine needs a
  token.
- **No compiled binary.** It is possible, but would need the agent's command built at pack time, the
  docker files embedded and a package per platform; a Bun user needs none of that. Node is
  [[node-runtime]].

## Measured

Bun 1.4.0, 2026-09-28:

- `Bun.plugin`'s `build.module(name, …)` serves a workflow in a folder with no `node_modules`, under
  `bun` and in a `bun build --compile` binary. `onResolve` with the same filter doesn't reach a bare
  import from outside the project.
- `bundleDependencies` fails under `bun add`.
- Under Bun's isolated linker, linking `@agentswf/contract` gives no `typebox` types.
