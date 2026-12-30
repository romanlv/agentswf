---
id: "031"
title: "`awf init` sets up a folder for writing workflows"
type: story
status: done
---

# `awf init` sets up a folder for writing workflows

`awf init` leaves a folder an author or their coding agent can extend at once: a hello workflow, its
test, editor types and an `AGENTS.md`. [Quick start](https://agents.wf/guide/quick-start) walks through
it, and `awf init -h` lists what it writes.

## Decisions

- **It never asks and never overwrites.** Tools split into "create", some of which delete a folder that
  exists, and "init", which adds to the current one and is safe to run again (Deno, Bun, Playwright,
  Dagger). Pitfalls seen in others, 2026-10-13: fetching templates or logging in at init, asking for
  API keys, and suggesting a flag that doesn't exist.
- **A symlink counts as a file that exists and is skipped;** a dangling one would be written through.
  Whatever would stop init, such as a `package.json` that isn't a JSON object, is found before it writes
  anything.
- **The templates ship in the engine,** so init works offline and matches awf's version. They end in
  `.template`: the engine's `files` exclude `*.test.ts`, and this repository's `bun test` would run one.
- **The hello workflow is one headless codex agent with a known answer,** so it needs neither Herdr nor
  a sandbox.
- **`agentswf` is a dev dependency,** pinned to `^{the engine's version}`. It gives editor types and a
  local `awf`, so `bun run test` works without the global install.

## Left out

More than one template, `--template` and a sample list, until there is a second template.
