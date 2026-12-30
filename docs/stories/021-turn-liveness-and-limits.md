---
id: "021"
title: Turn liveness and limits
type: story
status: done
priority: P0
epic: long-runs
---

# Turn liveness and limits

An idle agent has not necessarily finished. In the first implement-ticket run a worker started a
deploy watch in the background and ended its turn; awf nudged it, returned `unanswered` and closed
the run, killing the watch, an hour and $18.29 at list prices in. Now the agent can say it is waiting
(`wfa waiting {id} --reason … [--timeout 2m]`), awf checks in again when the wait passes, and one
fixed deadline bounds the whole operation. The policy is in
`packages/engine/src/operation-liveness.ts`, the evidence and the support table in
[[turn-liveness-and-limits]], and the changed rules in
[ADR 0008](../adr/0008-a-pane-agent-continues-in-its-pane.md) and
[ADR 0010](../adr/0010-the-calling-session-is-an-agent.md).

## Decisions

**A cooperative protocol.** awf does not discover background tasks, prove that a wait is needed or
check the reason given. Task registries were rejected as authority: claude's is empty before the
agent has read the completion that emptied it. The hard deadline bounds a mistaken or endlessly
responsive agent.

**1. The engine owns the conversation.** One operation can hold several native turns, with one result
slot. The harness owns prompt delivery, the native turn and its cancellation; no native task ID
reaches the engine's policy. The operation keeps its agent's queue position until its outcome and
release.

**2. A waiting request grants one interval.**
- The reason is untrusted display text, shown as the agent's own.
- The grant is computed on engine time, at least 30 s and never past the deadline. Requests take
  effect in admission order, and the client never retries one it is unsure of: a repeat is a new
  request.
- If a result is admitted first, waiting is rejected. If waiting wins, a later result is still taken
  at once.

**3. Check-ins never overlap.**
- The first prompt names only `wfa result`: waiting is rare, and every extra instruction costs
  attention on every operation. A check-in adds `wfa waiting` and the deadline. A live run saw an
  agent report waiting on its first check-in with nothing about it in the first prompt.
- Dispatched, accepted and received are three facts. The response window starts only once the model
  is seen to have received the check-in, never from a timer, a queue entry or the CLI's exit. Input
  whose acceptance is unknown fails after its grace and is not resent.
- One check-in is unanswered at a time. Only a waiting request permits another.
- A native wake-up can race a check-in; that is accepted.

**4. One hard deadline.** It is computed before the operation joins its agent's queue, and waiting,
activity and check-ins never move it. (Since then, waiting for an outside participant's answer does not
count against it: [`messaging.md`](../design/messaging.md).) The internal intervals, not author options,
are conservative choices rather than measured optima:

| Interval | Value |
| --- | --- |
| Quiet before a check-in, and the shortest grant | 30 s |
| A grant without `--timeout` | 2 min |
| Response after confirmed receipt | 2 min |
| Receipt after the check-in's native turn completed | 2 min |
| Acceptance after dispatch | 30 s |
| Native release after an answer | 60 s, then 5 s to confirm a stop |

At the exact deadline, expiry wins. After a system sleep the deadline is checked first, and missed
check-ins never come in a burst.

**5. Admitting an answer and releasing the agent are separate** (cited as §5).
- Admission is the deciding moment, with its own timestamp. The write may finish after the deadline,
  within a bound of its own.
- `answered` is returned only after the native turn ended, or a next step could overlap the agent's
  wrap-up. A check-in already dispatched must be received before a completion can prove release.
- A run-owned turn still going past the release bound is stopped and its answer kept. Settled
  2026-11-30, after an answered headless claude and an answered codex each outlasted 30 s and failed
  their run; the bound went from 30 to 60 s the same day so fewer turns are stopped mid wrap-up.
- If neither the end nor the stop is confirmed, the operation fails with `cleanup-unresolved`, the
  answer stays as evidence, and the run fails.
- A run-owned agent's native work is stopped after every outcome but `answered`, even when its
  foreground turn had completed: skipping that left a pane's background watch alive.
- The calling session is never stopped after its answer. Ending awf's own watching is not release.

**6. Outcomes stay honest.** A cleanup failure can replace an answered or unanswered outcome; a
cancel or a timeout keeps its cause. `TurnOutcome` has no `waiting` variant. The diagnostics
(`live.jsonl`) are bounded and never an input to the protocol.

## Measured

Numbers and versions are in [[turn-liveness-and-limits]]. A claude pane on the host and in srt ran
two check-ins, an answer and a follow-up in the same session; silence, a hard timeout, a cancel and a
lost result route each ended as designed.

## Left out

- Waiting on any harness or placement but a claude pane, until its receipt can be confirmed. Headless
  waiting is refused.
- A live prompt queue longer than 30 s was never measured.
- The full live suites could not run at the time, blocked by cursor's login.
- Proof that detached or remote work has stopped. Proof that a closed pane's process is gone is
  [[herdr-pane-settlement]].
- Live spend limits ([[live-spend-limits]]) and recovery after the engine dies
  ([[stopped-run-recovery]]).
