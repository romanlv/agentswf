---
id: "027"
title: A run forks the session that started it
type: story
status: done
priority: P2
epic: authoring
---

# A run forks the session that started it

`agents.forkCaller({ key, … })` opens an agent on a copy of the session `awf run` was started from, or
answers `null`. The workflow's agent starts knowing what that session knows, and the session's context
is not spent on the work. The rules are in
[ADR 0010](../adr/0010-the-calling-session-is-an-agent.md), and its use in
[the guide](../../site/guide/calling-session.md).

## Decisions

- **Asked for, never assumed.** A workflow that doesn't call it behaves the same however it was
  started. `caller()` answering for a session that only waits was rejected, since it changes what
  shipped workflows get; so was `open({ from: "caller" })`, which would fork or open depending on how
  the run was started.
- **The session is found from its harness's own variable**, kept only if its file was written in the
  last 10 minutes: a terminal, tmux or a Herdr server can pass on a variable long after its session.
- **`null` when the session's files name no model**: an operator's cursor chat, or a session still in
  its first turn, which holds nothing to fork.
- **No guard against a fork re-running the command it was copied during.** It would stop a fork's own
  sub-workflow from forking it, against a loop not seen to happen (M4).
- **A fork can't name another model**: it would miss its parent's cache.
- **`awf-lab` withholds the session variables** from the runs it starts, so an eval started from an
  agent's shell never forks that agent.

## Measured

2026-10-06 and 2026-10-07; claude 2.1.292, codex 0.160.1, pi 0.87.1:

- **M1.** Two codex sessions at once each forked their own: `CODEX_SESSION_ID` is the pane's own.
- **M2, M4.** A claude fork copied mid-way through the tool call that started the run resumed cleanly
  and did not run the command again. Claude writes a turn's request late, so its copy ends at the
  prompt, without the running call.
- **M3.** A fork run from another directory finds the session by the directory its file records.
- **M5.** Inside codex's default sandbox every `awf run` stopped at its run lock's `ps`:
  `EPERM: operation not permitted, posix_spawn 'ps'`. awf now goes on where `ps` is forbidden; the fork
  has not been run there again.
- **M6.** A claude session on a 1M-context model logs the model without `[1m]`, so its fork runs at the
  default context. Overflow past 200K tokens was not run.
- How long a harness waits on a command: claude's Bash tool stops at 10 minutes, so a longer run goes
  through `run_in_background`; codex polls a background terminal; pi has no timeout unless given one;
  cursor's `is_background` reports back. A harness that kills the command kills the run.

## Left out

- Whether a fork works inside a session's own sandbox (M5): the refusal was to name `--here`, which
  starts the run outside it. Not settled.
- A run that does not block the session: [[run-in-background]].
- An operator typing into the fork while it works: [[attended-agent]].
