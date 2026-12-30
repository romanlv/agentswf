---
id: "046"
title: "Run a whole workflow in a box"
type: story
status: done
---

# Run a whole workflow in a box

`awf run --in srt` (or `--in {file}`) runs the engine, the workflow's code and every agent in one
srt box that awf makes, with each harness login carried in as a sandboxed agent's is. The lab had
built its own box and could not give codex its login, since copying `auth.json` in and writing a
refresh back is the engine's code, which the lab may not import. `awf-lab`'s box now runs on `--in`.
Approved 2026-11-29. How to use it: [Sandboxes](../../site/guide/sandboxes.md). The code is
`packages/engine/src/run-in.ts` and the sandbox seam's `box`.

## Decisions

- **One flag, one format.** `--in` takes a provider's name or a spec in `--sandbox`'s format plus
  `hide`, rather than repeatable path flags or a second file. Docker later is `{ "docker": {
  "image": … } }`. A file named `srt` is `./srt`.
- **The marker is an environment variable, `AWF_BOX`**, not a hidden flag, so a nested `awf run`
  inside the box knows it is in one. `--in` there is refused: boxes don't nest.
- **The box's folder is `~/.awf/boxes/{uuid}`, not in the run root.** The box writes the run root,
  which other runs share, and another box would read this one's copied credentials there. It is
  removed when the run ends, its sessions with it, so `awf open` can't reopen a boxed agent. A run
  killed hard leaves it, credentials included, for the reaper ([story
  047](047-reap-crash-leftovers.md)).
- **The box's control root and temp are a short path under `/private/tmp`**, since sockets need one.
- **Agents in a box are launched as sandboxed ones.** The lab's earlier box ran them as host agents,
  codex with its apps and plugins on, which act through the login past any box.
- **The first refresh of a login wins.** Boxes at once each copy `auth.json`; one is written back
  only while the operator's file is still what was copied.
- **The run root is `--run-root`, else `--cwd`'s `.awf/runs`.** The outer awf doesn't load the
  workflow, so it can't know a project root the workflow's file implies.
- **What the host later runs is guarded only in write paths that held something as the box opened**
  (accepted 2026-11-25). srt refuses writes to `.git/hooks`, `.claude/settings.json` and the like,
  so a later unboxed tool doesn't load what the box planted. An empty write path, such as a trial's
  scratch folder, is the run's to fill; a checkout holding `.claude/` could not be made there
  otherwise. srt starts in an empty folder of the box's own, so `git init` in `--cwd` works. A spec
  field that opts named paths out is the stricter design, for when a box writes a folder people work
  in.
- **A continue runs where its run started**: a boxed run only with `--in`, an unboxed one only
  without.
- **The environment passes through**, less Herdr's and the coordinator's variables, `XDG_*` and
  `GIT_CONFIG_GLOBAL`. Any other key in it is readable inside. An allowlist (`"env": [names]` in the
  spec) is the stricter design and a change to a published format; not built.

## Measured

Live in `--in srt`: claude haiku, cursor `auto`, codex `gpt-6-luna` at low effort. Codex's login on
the host was still valid after.

## Left out

- Docker, a remote machine and nesting: [`workflow-in-sandbox`](todo/workflow-in-sandbox.md).
- Agents in a TUI: no Herdr pane reaches into the box.
- The lab's record of a trial's reach lists the lab's own domains, not the harness domains awf adds.
