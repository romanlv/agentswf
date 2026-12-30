---
title: A fresh run is checked for its logins before it starts
type: story
status: todo
priority: P2
epic: long-runs
discovered_in: "the AIR factory's move to a new account and host, 2026-12; awf-improvements #4, #10, #11"
depends_on: []
---

# A fresh run is checked for its logins before it starts

`awf doctor` checks a machine's logins and Herdr session, and `awf tick` holds back a run whose
harness isn't ready. A run that has not opened an agent yet is still launched unchecked.

Why it matters: tick knows the harnesses a run needs only from its log, and a failed `agents.open`
writes nothing there. So an event run that fails at its first login is woken again by every tick,
and after three failures in a row it is `stuck`: with a per-minute tick, in three minutes. `awf emit`
and `awf run --id` check nothing. The guard for now is the cron line, `awf doctor claude && awf run …`.

Settled, so not to propose again: no list of the waker's variables for a woken run to keep
(`AWF_PASS_ENV`). A run behaves the same whoever wakes it, and what it needs goes in the project's
`.env`.

## Open questions

- **Q1.** Should a failed `agents.open` write a log line naming its harness, so tick covers a fresh
  run after its first failure? It is a new public event kind, and makes a wake decision read the log.
- **Q2.** Does a held run need an override, for a check that is wrong?
