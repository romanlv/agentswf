---
title: Reopen an agent by its key, or reject
type: story
status: todo
priority: P1
epic: long-runs
discovered_in: "factory review, follow-up passes re-asking the lens that found an issue, 2026-11-27"
depends_on: []
---

# Reopen an agent by its key, or reject

`wf.agents.reopen(key, options?)`: the agent opened under `key` earlier in the run, on the runtime
and cwd it ran on and the session it left. In this attempt, the agent that is open. From an
earlier attempt of a run with events, its kept session, resumed. Anything else rejects, saying why.

Why it matters: a workflow that goes back to an earlier agent, such as a follow-up asking the lens
that found an issue whether a push fixed it, can only call `open({ key, runtime, cwd })` again.
Across attempts that resumes the session `run.jsonl` kept for the key, but when none was kept it
starts a fresh agent without a word, and op numbers go on across attempts, so the workflow can't
tell. The fresh agent then answers as if it remembered. The workflow also has to spell the runtime
and cwd out again, and only the harness is matched against the kept session.

The same goes for placement. In the factory's review-3 (6fa6198), a lens fork opened with
`placement: "headless"` and reopened in the same attempt had to repeat that placement, or `open`
conflicted on runtime. `reopen` should take the runtime the agent ran on.

## What happens today

Probed 2026-11-27 with the fake claude adapter: an event run's attempt 1 opened, forked or closed
each key, and attempt 2 called `open` on it.

| Key in attempt 1 | Attempt 2's `open` |
| --- | --- |
| opened on sonnet, reopened on another model | resumes the session on the new model |
| a fork | resumes the fork's session: `open` already reaches forks by key |
| closed with `close()` | resumes it: nothing records a close |
| never opened (a typo) | a fresh agent, no log |
| opened at `/tmp`, reopened without `cwd` | resumes at the run's cwd; claude keeps a transcript under `~/.claude/projects/{cwd}`, so a real claude resume there misses it |

A kept session exists only in a run of a workflow with `events` that isn't continued after a crash
(`workflow-runner.ts:638`, ADR 0012), and never for an agent with skills or a sandbox, whose home is
made anew at each open (`workflow-runner.ts:1990`).

## The design

```ts
interface AgentDirectory {
  /**
   * The agent opened under `key` earlier in this run, on the runtime, cwd and session it left:
   * the open agent in this attempt, or, in a run of a workflow with events, the session an earlier
   * attempt kept, resumed without its instructions again. Rejects when the key has neither.
   */
  reopen(key: AgentKey, options?: AgentReopenOptions): Promise<AgentRef>;
}

/** What an attempt gives an agent afresh; what it is, its runtime, cwd and instructions, comes from the record. */
type AgentReopenOptions = Pick<AgentOpenSpec, "timeout" | "tools" | "pane" | "keepAlive">;
```

- **In this attempt** it is `open` on an existing key with only `options` to match: the same
  `AgentRef`, its tools and `keepAlive` taken as a reopen takes them, a `pane` compared as `open`
  compares it. A key closed in this attempt rejects as `open` does: "its key is not opened again".
- **From an earlier attempt** it reads the key's latest `session` line and opens on that line's
  `execution` and `cwd`, resuming its session. Tools are functions of the workflow and can't be
  recorded, so the agent has only the tools `options` gives it: in this attempt, tools left out
  are kept; from an earlier attempt, none; a fork reopened doesn't get its parent's. A turn an
  earlier attempt began with `start()` and no wait took is restored as `open` restores it. A later
  `open` of the key in the same attempt matches its runtime and cwd against the record's, and not
  its instructions, which the session already holds.
- **A fork reopens as itself.** Its session line names its own session, so a reopen resumes the
  fork, not a new fork of its parent, and it is a root agent of the attempt from then on. A later
  `parent.fork({ key })` of the same key in that attempt rejects, as forking an open key does today.
- **It rejects, naming the reason:**
  - the key has no session line: never opened, or its session was never known;
  - the run has no kept sessions: a workflow without `events`, or the attempt straight after a
    crash, as today (`operator-cli.ts:734`);
  - the line was written by an attempt that didn't end, even when attempts have ended since: today
    a key the attempt after the crash didn't open goes on to resume the crashed writer's session;
  - the session was released: its pane kept by `--keep-panes`, its harness still running and the
    operator's (ADR 0008);
  - the line has a `home`, `sandbox` or `skills`: the agent had a home of its own, which isn't
    kept; a fork of such a parent inherits its `home`, and with it the reject;
  - the key is the calling session's or an outside participant's, as `open` refuses them;
  - the line was written before `execution` and `cwd` were recorded.

  A workflow that wants a fresh agent then calls `open`, and knows it did.

### The record

The `session` line gains `execution` (the `AgentExecution` the agent runs at, after any `set`),
`cwd`, and `released: true` when the session was handed to the operator. All are optional, so older
lines still read. Today `SessionLines.known` writes a session once per attempt by its id
(`session-lines.ts:43`), and a `set` keeps the id, so a line would keep the model it was first seen
at. It writes the line again when the execution changes or the session is released, and the runner
calls it as a `set` settles; `readRun` already takes the latest line per agent and numbers
sessions by first naming (`run-read.ts:16`), so a repeated id is safe. Some wiring follows from it:

- `SessionLines` keeps one current state per session (execution, cwd, released), and a retry after
  a failed write writes that state, never a snapshot, so an older line can't land last.
- `released` is written from `LogicalAgent.terminate`, which serves `close()`, a failed turn and the
  attempt's end, once `session.close` says the pane was kept (`pane().kept`), not when it was asked
  for: a host that can't keep a pane closes it. It is the agent's state from then on, so
  `recordSessions()` at the attempt's end keeps it on the line.
- A released line whose write fails fails open, as any session line does today: a warning, and the
  next attempt resumes the session. Failing the park instead is a later choice.
- Which attempts ended is on the attempt records (`ended`), not in `run.jsonl`, so
  `run.resumeSessions` (`workflow-runner.ts:259`) becomes the set of attempts that ended, passed by
  the operator CLI and by `agentswf/testing`'s root.

The fields go on the session line rather than being read from the key's latest `ops/{id}/op.json` because a fork's line
and a line written as the agent closes have no operation, and a `set` after the last operation
changes the model the session goes on at. Changing the line's format is the hard-to-change part of
this story: these fields are what any reader of `run.jsonl` sees from then on.

### `open` on a kept session it can't match

The same lines change `open` across attempts. It starts afresh, as it does on a harness change
today, after a crash's line or a released session, and at another cwd, where claude doesn't find
the transcript it keeps under the cwd. Each says so in the log.

On another model `open` keeps resuming: its spec is what the code asks for now, and a long-lived
run whose operator changes an alias's model should keep its agent's context. Refusing would fail every later attempt
of the run. With `execution` recorded, it logs the change, as it already logs a harness change:
"agent {key} ran {model} when its session was kept; it resumes on {model}". `reopen` never meets
this, since it takes the recorded runtime.

## Open questions

- **Q1. `--keep-panes` makes a parked run start its agents afresh.** Under `--keep-panes always`
  every pane is kept, and every session released, at every park; under `on-failure`, an agent's
  whose last turn wasn't answered. So in an event run every later attempt's `open` starts afresh and
  every `reopen` rejects: the run loses its agents' context. Today it resumes the session the
  operator's kept pane is still running, two writers, which ADR 0008 rules out. Recommended: the
  rule as written, said in the CHANGELOG; the alternative, a kept pane that the next attempt takes
  back, needs proof its process is gone ([[herdr-pane-settlement]]).

## Not in this story

- **Refusing a closed agent.** A `close()` whose pane was closed still reopens in a later attempt,
  as every parked agent's does (ADR 0012); only a released session is refused. No workflow asks for
  more.
- **Keeping a home with skills or a sandbox across attempts.** Story 042 records where such a
  session lives (`home`, `sandbox`, `skills` on the line) so `awf open` can reopen it; the runner
  doing the same is its own story.
- **Kept sessions in a run without events.** A plain run's `--continue` reruns from its stages on
  fresh agents (ADR 0011).

## Tasks

- [ ] `execution`, `cwd` and `released` on the `session` line (`records.ts`, `session-lines.ts`),
  written again on a `set` and on a release, with one current state per session.
- [ ] `run.resumeSessions` as the set of attempts that ended.
- [ ] `reopen` in `AgentDirectory`, the runner, `agentswf/testing`'s composition root, and the
  author docs.
- [ ] `open` across attempts: afresh after a crash's line, a released session, or another cwd, and
  the log on resuming at another model; `keptSessionsOf` keeps the attempt to tell a crash's line.
- [ ] Amend ADR 0012: a kept session is every agent's, a fork's too; `reopen` reads it beside
  `open`; a crashed attempt's lines are never resumed. Amend ADR 0008: a released session is
  recorded, and not resumed.
- [ ] Tests: each row of the probe's table under `reopen`; a fork reopened in a later attempt; a
  reopen in the same attempt returning the same ref; a `set` then a park, reopened at the set
  model; a crash's line two attempts on, its attempt record still without an end; a released session; a `start()` turn restored.
- [ ] CHANGELOG under Unreleased, with Q1's consequence for `--keep-panes`.
- [ ] Factory review: the follow-up reopens the lens that found an issue rather than reopening it
  with `open` and a runtime rebuilt from the key's name. (The `rechecked` and `recalled` workaround
  named when this was filed isn't in `~/dev/braintrust/factory`; check with the session that wrote
  it.)
