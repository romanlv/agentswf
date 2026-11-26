---
id: "045"
title: "Run a whole workflow in a box"
summary: "awf run --in srt (or --in {file}) runs the engine, the workflow's code and every agent in one box awf makes, carrying each harness login in as a sandboxed agent's; awf-lab's box runs on it."
type: story
status: awaiting-human-review
epic: sandbox
discovered_in: "story 004, 2026-09-25; the codex-login-in-box finding, 2026-11-20"
depends_on: ["004", "010", "044"]
---

# Run a whole workflow in a box

## Outcome

`awf run --in srt review.ts` runs the whole run in one srt box: the engine, the workflow's code and
every agent. awf makes the box, carries in each harness login the operator has, the way a
sandboxed agent gets its own, and writes a refreshed token back after. The workflow's own
sandboxes are set aside, as srt does not nest.

It matters now because awf-lab's box, a whole `awf run --boxed` under srt that the lab built
itself, could not give codex its login: that takes `seedHome`'s copy-in and refresh-only
write-back of `~/.codex/auth.json`, which the lab may not import (boundary 5). Every harness's
login preparation was copied into the lab or missing there. Running a workflow whole in a box is
the operator's choice, so awf owns it; the lab now only says which paths a trial reaches.

What is left of [[workflow-in-sandbox]] (docker, a remote machine) stays there.

## How it works

```text
awf run --in {srt|spec.json} w.ts            (the operator's awf, on the host)
 ├─ resolve the box spec          @agentswf/sandbox resolveRunBox: a sandbox spec + hide
 ├─ ~/.awf/boxes/{uuid}/home      each logged-in harness: boxNeeds → seedHome (auth.json copied)
 ├─ /private/tmp/awf-box-XXXX     the box's control root and temp, short for sockets
 ├─ provider.box(spec, context)   srt: boxProfile + checkBoxProfile → "srt -s profile.json --"
 ├─ spawn  srt … bun awf.ts run --run-root … --cwd … w.ts -- args
 │          env: HOME=box home, AWF_BOX={…}, AWF_CONTROL_ROOT, each harness's state and token
 │          └─ the awf inside: AWF_BOX ⇒ boxed: sandboxes set aside, agents launched as sandboxed
 └─ on exit: writeBack (refresh-only, and only while the operator's file is still what was
             copied), then remove the box's folders; exit as the run inside did
```

- **The spec** is `--sandbox`'s format, naming its provider (`"srt": {}`), with `read`, `write`,
  `network`, `webSearch`, and `hide`: paths inside them nothing in the box reads or writes.
  `--in srt` is `{ "srt": {} }`, which reads `--cwd` only. Paths resolve as a sandbox's do: real,
  `~` expanded, refused where they would expose `~`, a key directory, harness state or awf's own
  folders in `~/.awf` (another tool's folder there, as awf-lab's store, may be reached). A `hide`
  may not hold the working directory or the run root.
- **What awf adds**: the run root, the box's folder and control root written; bun, awf's install
  (a checkout's `packages/` and installs, never its root; or the `node_modules` it is installed
  in), a preload, the workflow's folder and what its `node_modules` links lead to, read; each
  logged-in harness's executable, install and model domains. A harness runs by its name through
  one link in the box's own `bin/`, straight to its executable, so an installer's chain of links
  (codex's `~/.codex/packages/standalone/current`) needs no walk.
- **Logins** come from harness's `SANDBOXED` table through `boxNeeds`: claude's and cursor's
  tokens from the environment, codex's and pi's `auth.json` copied into the box home by
  `seedHome`, cursor's credential store in memory and its data directory under the control root.
  A harness the operator isn't logged in to, or hasn't installed, is left out; its agents fail the
  login check inside.
- **Inside**, `AWF_BOX` marks the process: the run is recorded `boxed: true` (the record format is
  unchanged), its sandboxes are set aside, and every agent's harness is launched with its
  sandboxed arguments (codex's apps and plugins off, cursor's own sandbox off, claude's prompts
  denied, web tools off unless the spec's `webSearch` keeps them).
- **Concurrent boxes** each copy `auth.json`; the first to write a refresh back wins, and a later
  one finds the operator's file no longer what it copied and leaves it, as two sandboxed agents
  do.

## Scope

In scope: `awf run --in` on srt; the provider seam's `box`; harness's `boxNeeds`; the engine's
`run-in.ts`; `--boxed` removed; awf-lab's trial and loop proposer moved onto `--in`; tests at each
level; docs.

Out of scope: docker and remote machines ([[workflow-in-sandbox]]); TUI agents in a box (no Herdr
pane reaches it); an environment allowlist for the box (see Decisions).

## Code map

- `packages/sandbox/src/seam.ts` — `SandboxProvider.box?`, `RunBoxContext`.
- `packages/sandbox/src/resolve.ts` — `resolveRunBox`, `ResolveOptions.machineOwn`.
- `packages/sandbox/src/srt/profile.ts` — `boxProfile`, `checkBoxProfile`; `srt/index.ts` — `box`.
- `packages/harness/src/sandbox-needs.ts` — `boxNeeds`; `launchArgs` takes `boxed`;
  `adapter.ts` — `HarnessActivation.boxed`.
- `packages/engine/src/run-in.ts` — `prepareBox`, `runIn`, `BOX_ENV`, `awfReads`,
  `workflowReads`, `selfCommand`; `run-command.ts` — `--in`; `operator-cli.ts` — dispatch, the
  continue check; `sandboxes.ts` — `boxWebSearch`; `workflow-runner.ts` — `boxed` on activations;
  `machine.ts` — `~/.awf/boxes`.
- `packages/lab/src/cases/lab/box.ts` — now the lab's paths only: `boxSpec`, `hiddenOf`,
  `hiddenAround`, `boxNetwork`, `boxReach`; `trial.ts`, `loop-command.ts`, `shared/runner.ts`.

## Tasks at a glance

- [x] 1. The seam and srt: `box`, its profile and check, `resolveRunBox`.
- [x] 2. Harness: `boxNeeds`; boxed agents launched with sandboxed arguments.
- [x] 3. Engine: `awf run --in`, `run-in.ts`, `AWF_BOX`, `--boxed` removed, a boxed run continues
  only boxed, a workflow with events refused in a box.
- [x] 4. awf-lab: trial and proposer call `awf run --in` with their spec; `box.ts` keeps the lab's
  decisions; the drift test of model domains goes, as awf adds them.
- [x] 5. Tests: pure profile and resolution, `boxNeeds`, `--in` parsing, write-back (refresh,
  concurrent, refused), end to end with a provider that boxes nothing, srt-backed box, the lab's
  trial and proposer under srt through `awf run --in`, the lab's e2e dataset under srt.
- [x] 6. Live: claude haiku, cursor `auto`, codex `gpt-6-luna` low, each in `--in srt`; codex's
  host login still valid after. The lab's srt checks through the new path.
- [x] 7. Docs: help, site (Sandboxes, Security, awf reference), `cases.md`, CHANGELOG, status,
  testing.

## Decisions

Settled here, for review:

- **One flag, one format.** `--in` takes a provider's name or a spec file in `--sandbox`'s format
  plus `hide`, rather than repeatable path flags or a second `--box` file: the two flags read
  alike, and `docker` later is `{ "docker": { "image": … } }`. A file named `srt` is `./srt`.
- **The marker is an environment variable**, `AWF_BOX` (JSON: `{ "webSearch": true }` or `{}`),
  not a hidden flag: a nested `awf run` inside the box is in the box too, and `--in` there is
  refused (boxes do not nest).
- **The box's folder is `~/.awf/boxes/{uuid}`**, not in the run root: the box writes the run root,
  which other runs share, and another box would read this one's copied credentials there. It is
  removed when the run ends; sessions in it go with it (`awf open` cannot reopen a boxed agent).
  A run killed hard leaves it, credentials included, for a reaper ([[crash-leftovers-reaper]]).
- **Agents in a box are launched as sandboxed ones** (new): the old `--boxed` ran them as host
  agents, codex with its apps and plugins on, which act through the login past any box.
- **The run root** is `--run-root`, else `--cwd`'s `.awf/runs`: the outer awf doesn't load the
  workflow, so a workflow's `file:` project root isn't known before the box is made.
- **Host-run config is guarded only in write paths that held something as the box opened**
  (accepted 2026-11-25). srt refuses writes to `.git/hooks`, `.claude/settings.json` and the like,
  so a later unboxed tool doesn't load what the box planted. An empty write path, as a trial's
  scratch folder, is the run's to fill, and is removed after it; a checkout holding `.claude/` could
  not be made there otherwise. srt starts in an empty folder of the box's own, so `git init` in
  `--cwd` works. A spec field that opts named paths out is the stricter design, kept for when a box
  writes a folder people work in.
- **A continue runs where its run started**: a boxed run continues only with `--in`, an unboxed
  one only without. Before, a boxed run's continue ran on the host with its sandboxes set aside.

For a person to weigh:

- **The environment passes through.** The box gets the operator's environment, less Herdr's and
  the coordinator's variables, `XDG_*` and `GIT_CONFIG_GLOBAL`; any key in it is readable inside,
  as it was under `--boxed`. An allowlist (`"env": [names]` in the spec) is the stricter design and
  a change to the published spec; not built.
- **CHANGELOG**: `--boxed` never shipped (it is on `workflow-cases` only, unreleased), so the entry
  replaces its Added line with `--in` rather than adding a Breaking one.
- **The lab's trial reach record** lists the lab's own domains; the harness domains awf adds are not
  in it.

## Verification

See the hand-off: `bun test`, `tsc`, boundaries, `bun run check`; live runs on claude, cursor and
codex in `--in srt`; the lab's e2e and box tests under srt.
