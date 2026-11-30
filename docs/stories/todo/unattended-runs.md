---
title: Unattended runs
type: story
status: todo
priority: P1
epic: agent-config
discovered_in: "factory review run 2619's settler, 2026-11-27, after 8ed1fe2f"
depends_on: ["agent-permission-mode"]
---

# Unattended runs

A run nobody watches is marked so, and its agents behave accordingly: a claude agent denies Claude
Code's safety-check prompts at once, sandboxed or not, so the turn goes on and isn't recorded as
`blocked`; and its agents may default to a placement that opens no pane.

Why it matters:

- **Safety-check prompts.** 8ed1fe2f sets `permissions.denyInsteadOfPrompting` only for sandboxed
  agents (`packages/harness/src/sandbox-needs.ts:82`, the only place it is set), and it closed the
  self-expiring-prompts todo. On 2026-11-27, a factory settler without a sandbox, woken by
  `awf tick`, ran a zsh-only command (`${(f)d}`). Claude Code couldn't parse it and prompted,
  nobody answered, and awf recorded the turn as `blocked`. The run failed that step and retried.
- **Panes nobody looks at.** No setting says "nobody watches these agents": the factory review
  opened 10 Herdr TUI panes a pass, unwatched, on a loaded machine (2026-11-27), until its lenses
  were switched to `placement: "headless"` by hand. A run-level default placement for unattended
  runs would have done it once.

Notes:

- On a host claude, `denyInsteadOfPrompting` would deny ordinary permission prompts too, not only
  safety checks, since a host claude has no bypass mode. So it is decided with the host permission
  mode, [[agent-permission-mode]].
- A person resuming the session must not inherit the setting, as 8ed1fe2f already ensures for the
  sandbox.
- Related: [[attended-agent]], the opposite case.

## Open questions

- **Q1.** What marks a run as unwatched: a run started by `awf tick` or a service, a headless
  placement, or every run unless an operator attaches?
- **Q2.** Does an unattended run's default placement override a workflow's explicit
  `placement: "tui"`?
