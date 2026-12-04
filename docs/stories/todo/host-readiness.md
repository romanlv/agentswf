---
title: A host is checked before a run needs it
type: story
status: todo
priority: P1
epic: long-runs
discovered_in: "the AIR factory's move to a new account and host, 2026-12; awf-improvements #4, #10, #11"
depends_on: []
---

# A host is checked before a run needs it

One check of what a project's runs need from the machine (each harness's login, the Herdr session),
run by a person with `awf doctor` and by `awf tick` before it wakes anything.

Why it matters: a host that was set up once runs fine until its first agent start. Three reports
from one move are the same gap:

- A new host's login was missing, and nothing said so until a run failed in 1 s on "Claude
  subscription authentication is required". `LOGINS` is checked only inside `openAgent`, once per
  harness per run (`packages/engine/src/operator-runtime.ts:474-540`).
- A stale `AWF_HERDR_SESSION` went unnoticed for a day, since ticks that start no agent run fine.
  The session is made ready at the first TUI agent (`herdr-run-session.ts:158-161`).
- The login was fixed hours later and the day's run stayed failed. An event run that failed is
  relaunched by every later tick with no backoff (`wake.ts:120-125`), and after three failures in a
  row it is `stuck` and never woken (`run-state.ts:287`, `:320-324`): a per-minute tick uses that up
  in three minutes. A plain run's failed attempt is final, and tick skips plain runs.

## Proposed

1. **One function** over an environment: the `LOGINS` checks and the session-running check,
   extracted from where they run today.
2. **`awf doctor`** runs it for the project, with the environment a woken run gets
   (`attemptEnvironment()` and the project's `.env`), and exits non-zero naming each fix. It starts
   no session, checks no sandbox, and is not a general diagnostics command.
3. **`awf tick` runs the same check** once per project, only when it has something to launch, for
   the harnesses the run's recorded agents used. Not ready: it launches nothing, exits 1 and names
   the fix, as it does for a missing engine (`tick-command.ts:61-65`). No attempt is written, so
   `stuck` is untouched and the next tick retries by itself. That replaces "park with backoff" and
   needs no new attempt outcome.

A login lost in the middle of a run still fails that attempt. Story 047's sweep runs before this
check and is independent of it.

Not proposed, and why:

- `AWF_PASS_ENV`, a list of the waker's variables a woken run keeps. A run should behave the same
  whoever wakes it (`wake.ts:136-141`); what it needs goes in the project's `.env`.
- `--if-new` for a run id that exists. A workflow with events already wakes its run and exits 0 on
  a second `awf run --id` (`emit.ts:326-338`), and [[workflow-schedules]] makes an occurrence its
  own run. Until then a daily job is an event workflow.

## Built, in review

[Pull request 6](https://github.com/romanlv/agentswf/pull/6), 2026-12-04. What building it found:

- **A fresh run is not covered.** Tick knows the harnesses a run needs only from its log, and a
  failed `agents.open` writes nothing, so a run that fails at its first login is woken unchecked
  and can still reach `stuck`. `awf emit` and `awf run --id` check nothing. The guard for now is
  the cron line, `awf doctor claude && awf run …`.
- The environment has to be read by Bun itself: an attempt loads `.env.local`, drops comments and
  expands `${VAR}`, which awf's own `.env` reader does not.
- Tick holds back the runs that need what is missing, not the project: it can't know every run it
  will launch before it starts.
- A check for a metered key was added, the same failure in the same environment.

## Open questions

- **Q1.** `awf doctor`, or `awf tick --check`? Proposed: `doctor`, since a host is set up before
  any run exists.
- **Q2.** A tick on a host that is not ready launches nothing, or launches and records a new
  ending? The second changes `AttemptOutcome`, a published type. Proposed: nothing.
- **Q3.** The tick's check covers only harnesses a run has already used, so a harness a run opens
  for the first time is missed. Proposed: accept it; tick can't know more without loading the
  workflow.
- **Q4.** Should a failed `agents.open` write a log line naming its harness, so tick covers a
  fresh run after its first failure? A new public event kind, and it makes a wake decision read
  the log.
- **Q5.** Does a held run need an override, for a check that is wrong?

Notes: `unattended-runs`' Q1, what marks a run unwatched, gets "launched by a wake" from the same
place (`Launched`, `login-environment.ts:12-17`). Design study 2026-12-04.
