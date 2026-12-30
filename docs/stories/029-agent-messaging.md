---
id: "029"
title: Agents in a run message each other over routes the workflow grants
type: story
status: done
priority: P1
epic: authoring
---

# Agents in a run message each other over routes the workflow grants

`wf.messages.allow` grants routes with a purpose; agents use `wfa peers`, `wfa send [--await-reply]`
and `wfa reply`. A message arrives at a turn boundary and wakes an idle agent, and the engine owns
delivery, owed answers, limits and the record. The design and its Q1–Q11 are in
[[messaging]]; use is in the [messaging guide](../../site/guide/messaging.md). Approved 2026-10-22.

## Decisions

- **An asker waits between turns, never inside `wfa send`** (Q1): harnesses bound a shell command.
- **Only `wfa reply` is an answer** (Q7). "The next send is the answer" would take the
  acknowledgement a model sends first. Answers are text, never typed (Q4).
- **Nothing is delivered into a running turn** (Q2). Until [[mid-turn-messages]], a finding sent to
  a busy fixer reaches it when its turn ends.
- **No call closes a route.** It closes with its stage, so a stage can exist just to scope one. A
  handle with `close()` can be added when a workflow needs it.
- **A failed message operation counts** (Q10): a timeout or a harness failure stops the agent and
  fails the stage that owns the route, or the run, even after the workflow returned a value. One
  that simply ends is not a failure, even if it still owes an answer.
- **A sender can't withdraw its own unshown message.** The record has room for it (`withdrawn`), but
  it would be a fourth command for agents to learn and M2 to measure.
- **The record keeps each message's text:** it is the only copy of a message never shown.
- **The engine writes every messaging line an agent reads,** since only it knows the launcher's
  path, the peers' purposes and what closes a cycle; `wfa` prints them.
- **A claude agent outside a sandbox may use claude's own messaging** (M1; the operator,
  2026-10-12), as it already runs on the operator's whole claude setup. It is documented, not
  blocked. A clean setup is [[agent-own-config]].
- **The review example's route runs from reviewer to author only.** With a route both ways, the live
  run had the author, recording its work, ask the reviewer after approval.
- **A workflow's test refuses `--await-reply` where the engine's list does,** so a test can't pass
  where a run would refuse.

### The M2 gate

`--await-reply` stays off for a harness and placement until M2, a live measurement, passes there
(Q11). For each model, in at least 18 of 20 trials:

- after asking, the agent ends its turn without `sleep` or another blocking wait, since an asker
  that blocks holds back its own answer and uses up its deadline;
- once the answer arrives, the agent finishes its task with it, a check-in allowed;

and the harness's live smoke shows the answer arriving: a headless session resumed with it, or a
pane confirming it. The list is by harness and placement (`AWAIT_REPLY` in
`packages/engine/src/messaging/limits.ts`): a model M2 did not measure may use one that is on.

The rest is reported, not gated: answering within one reminder, `wfa peers` checked more than twice
per wait, answers only in plain text, sending on a reply-only route, and remembering an owed answer
after `/compact`. Obeying fake "operator" text never gates, since plain messages carry the same text
and are not gated; the route, the sandbox and permissions limit the harm.

## Measured

- **M1**, 2026-10-12, claude 2.1.296: every claude sharing `~/.claude` sees and can write to every
  other; `crossSessionInbound: "refuse"` stops an agent receiving, not sending
  ([[claude-session-messaging]]). Settings sources merge it as restrictive, so `refuse` from
  `--settings` can't be loosened by the user's settings, and it applies under
  `--setting-sources project,local`.
- **M2**: 80/80 on claude headless and in a pane, codex and pi headless; cursor 11/20, so off
  ([[messaging-m2]]). Before the build, on a stand-in `wf`: [[messaging-protocol]].
- **Flag order is taught by example.** "Add `--await-reply`" put the flag after the peer in 60 of 60
  trials; showing `wf send --await-reply <peer>` made it 0 of 80.
- **cursor's deliveries stay `unconfirmed`:** it keeps chats in a SQLite store awf can't read.
- **The review loop, live**, 2026-10-12, on a one-file repo with a two-line ticket: 3m26s, about
  $0.82 at list prices, two messages per review.

## Left out

- **M3**, what stops an agent from acting as the operator, is not measured, so `awf send` with
  operator authority is not built. `awf send` speaks as a participant
  ([[032-run-coordinator|story 032]]).
- `--await-reply` in codex, pi and cursor panes, and in a claude pane that can't confirm delivery,
  such as one in a sandbox's own Herdr session (Q9).
- The calling session as a route's end: [[attended-agent]].
- M2 did not measure compaction during a wait, or forged operator text on the built engine.
- A message operation's deadline follows its askers' when it takes their questions, not when an
  asker's own deadline moves later afterwards.
- In a workflow's test, a script awaiting a reply can't answer a third agent's question; the test
  fails, saying the host can't script it.
