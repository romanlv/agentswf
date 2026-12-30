---
id: "024"
title: A run's agents open in a Herdr session of their own
type: story
status: done
priority: P2
epic: observability
---

# A run's agents open in a Herdr session of their own

A run's pane agents open in a headless Herdr session awf starts and keeps, `awf` unless
`AWF_HERDR_SESSION` names another, so they set off no sounds or toasts in the operator's session.
`awf run` says where they are and which is blocked. The code is
`packages/engine/src/herdr-run-session.ts`; which workspace and tab a pane goes to is
[`pane-layout.md`](../design/pane-layout.md).

## Decisions

- **Two questions, two sessions.** Where awf was called from, for `--here`, stays the session owning
  `$HERDR_SOCKET_PATH`. Where agents open is the run session.
- **Not muted in Herdr instead**: Herdr 0.9 has no mute per workspace, only global or per agent kind,
  which would mute the operator's own claude. Nor can agents be hidden from Herdr: awf needs its
  reading of their screens.
- **awf starts only sessions named `awf` or `awf-…`.** The session is shared, so which run made it
  can't be known; the name is the whole ownership rule. Any other name that is down may be an
  operator's stopped session with a saved layout.
- **The server starts from an allowlisted environment** and a system `PATH`; each pane's login shell
  builds the rest. It outlives runs, so what a denylist missed (`GH_TOKEN`, `AWS_*`, `SSH_AUTH_SOCK`,
  a project's `bin/`) would reach every later run of every project. `HERDR_HOME` and `XDG_*` are kept,
  or the server and awf's calls look in two places.
- **The session is never stopped when a run closes**: that would kill a concurrent run's agents. One
  session per run was rejected: a server each, and nothing to attach to between them.
- **A run's workspace is marked by id, not by label.** A label is unique only within a project, so a
  sweep by label closed another project's live workspace. The mark is machine-wide because the session
  is shared across projects. A process `ps` can't see is unknown, not dead.
- **A stale server is restarted only when nothing is open in it and no live mark names it.**
- **The closing block does not repeat the `agents` line**: the workspace closes with the run.

## Measured

Herdr 0.9.1, 2026-10-05 and 2026-10-06:

- Sounds and toasts are made by an attached client from its own config. A server nobody is attached to
  should make none; **M1**, checking that by ear, was left to the operator.
- **M2.** Two runs starting the session at once leave one server; both say they started it.
- **M3.** `herdr --session {name} status server --json` says itself that a server is stale
  (`restart_needed`). A real `herdr update` under a running session has not been seen: Herdr refuses to
  update from inside one of its sessions.
- **M4.** Herdr reading a pane as blocked settles the turn at once, so the turn's end is the moment it
  is blocked.
- **M5.** In a server with the minimal environment, a pane's login shell found claude, codex, pi and
  cursor-agent, with no `*TOKEN*` variable, and claude (claude.ai) and codex (ChatGPT) were logged in.
  cursor's login was not checked.
- **M6.** `herdr session attach` from inside a Herdr pane fails ("nested herdr is disabled by
  default"), so there the line says "from a terminal outside Herdr".
- Herdr writes `release-notes.json` beside the config it is given.

## Left out

- Unsandboxed agents of different runs share the session and can drive each other's panes through
  `$HERDR_SOCKET_PATH`. That is narrower than before, when the session was the operator's own.
  Sandboxed agents have no Herdr socket.
- Two runs that both find a stale, empty session may both restart it, failing the first's opening
  agent. And a run between finding its session ready and writing its mark is invisible to another's
  restart. Both windows are short, and accepted.
- Choosing the session in a config file: [[025-operator-config]].
