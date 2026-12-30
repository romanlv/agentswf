---
id: "039"
title: "An author learns one way to do each thing"
type: story
status: done
---

# An author learns one way to do each thing

What an author has to learn is awf's cost, and the API often offered two ways to do one thing: two
context types, two `testWorkflow` signatures, five ways to write a time, two words for one state. Now
there is one of each; the calls are on the
[Workflow API](https://agents.wf/reference/workflow-api). The old forms were deprecated in 0.1.0-beta.5
and removed in the next beta (task 10); those that would silently do something else are refused,
naming the replacement. Accepted by the owner 2026-11-06, the live checks below not run.

## Decisions

Numbered as other stories cite them.

| # | Candidate | Outcome |
| --- | --- | --- |
| 1 | Two kinds of workflow | one `defineWorkflow`, one context type. A run without events still waits in its process and never parks |
| 2 | `run` and `start` | both kept: the engine records a started turn so it survives a crash or a park, so it must know which kind a turn is when it begins. A wait names the agent, not its turn |
| 3 | Three ways to talk | participants declared in `events` (task 7) |
| 4 | Five calls for the calling session | `attach` removed; `caller` and `forkCaller` stay two, as only `caller` needs `--here` |
| 5 | Panes in the author API | workspace and keeping panes are the operator's (task 9) |
| 6 | Model and effort in three places | kept; `fork` takes `runtime`, as `open` does |
| 7 | `testWorkflow` | one signature |
| 8 | Labels, `wf.decisions`, `usage` beside `allowance` | kept |
| 9 | Testing's `reply` | `noAnswer.*`: `reply` everywhere else answers |
| 10 | Two words for one state | one word in `wfa`, `awf` and the records (task 8, wire version 6) |
| 11 | `awf send --event-id` | `awf emit {run} {key}:reply` |
| 12 | `--continue` beside `--id` | kept: one `--id` meaning start or go on risks continuing by accident a run meant to be new |
| 13 | Event runs differ beyond `receive` | they take `--from-stage`, and any route takes a `timeout`; where runs live and how stages are reused stay different |
| 14 | Stopping an agent is two calls | `agent.close()`; `stop` is the word for ending the attempt |
| 15 | Time has several shapes | one grammar, a decimal and `s`, `m`, `h` or `d`; a bound on a call is `timeout`. Records keep milliseconds |
| 16 | Smaller | `ref` in `out.json`, `eventId` in tests |

### Context and types

- **A bare `WorkflowContext` takes any `signal` name.** The type is invariant in its events, so a helper
  typed `(wf: WorkflowContext)` would otherwise refuse a workflow with events. A workflow's own `run`
  is typed exactly, and the run-time check catches the rest.
- **`AgentRef` extends `CallerRef`,** which has no `set`, `compact` or fork `tools`: the calling session
  is the operator's. A helper for any agent, the caller included, takes a `CallerRef`.
- **`agentswf/workflow` and `agentswf/testing` export an explicit list:** anything exported is API to
  keep.
- **A tool's and a route's `timeout` take no `Date`:** each is a budget per call, and a `Date` on a
  reusable tool would fail every later call.

### Events (task 7)

- **What a workflow declares is what can wake it.** `{key}:reply` and `{key}:ended` are declared in
  `events`; `start()` for a key without its `{key}:ended` throws.
- **No `*:reply` or `*:ended` wildcard.** A `*:reply` would route a coordinator's messages to the code
  instead of to its agents. So an agent key made at run time can't be waited on; whether that changes is
  [[runtime-agent-keys]].
- **No colon in an agent's, participant's or decision's key:** `{key}:ended` must split at one colon.
- **The record keeps `participant:reply` and `agent:ended`, for good;** the code is handed the declared
  name. Recording the declared one would give one event two spellings when a workflow starts declaring
  it between attempts.
- **awf's two event schemas are known by their `$id`,** since a workflow's installed `agentswf` may be
  another version than the awf loading it.
- **`awf emit {run}` takes only `{key}:reply`,** and never starts a run.
- **An agent is the only way to wait on its end;** `wf.signal("{key}:ended")` is refused.

### `--from-stage` on a run with events (task 3)

A redo reruns the stage and those entered after it, and keeps reuse by content before it. Ordering
stages by when their records were written was tried and rejected: a caught failure rerun later, a stage
added by a new version, or two records in one millisecond misorder it. The mark is now `redo` on the
stage's line ([ADR 0014](../adr/0014-a-run-settles-its-facts-as-lines.md)). An attempt that would park
or return before reaching the stage stops instead: no wake carries the flag, so the redo would be lost.

### Panes (task 9)

- **The workflow says which agents share a tab and which one to look at (`pane`); the operator says
  where and whether panes stay** (`awf run --workspace`, `--keep-panes`), kept in `run.json` so a wake,
  which passes no flags, keeps them. A run an event starts takes the defaults.
- **Agents with the same `tab` don't share one.** That is the automatic layout [[pane-layout]] turned
  down.
- **`front` works only in the operator's own workspace,** as awf never moves their view elsewhere.
  Whether Herdr's `tab focus` in another workspace moves an attached client is unmeasured; if it
  doesn't, the limit can go.

### Tests

- **A throw in a message script fails the test,** so a failing `expect` can't pass as a failed turn the
  workflow tolerates. Failing the turn on purpose is `return noAnswer.failed(reason)`.
- **A workflow's args are never told from the options by their keys,** which they can share.
- **`testWorkflow` takes `panes`,** the settings `awf run` records, or a test couldn't keep a pane.

### Cost (task 10)

A run without stages has a row per agent and per decision key. It grouped by the key's part before a
colon (`grouping: "prefix"`, still readable); grouping at `-` would silently regroup existing keys.
A key made per item gives a row per item; one key for all gives one row.

## Left out

Live checks never run:

- `close()` on a real TUI agent closes its Herdr pane, or keeps it as asked, and hands a `--here`
  session back.
- A participant's `awf emit` reply reaching the code in a live run (one cheap model turn).
- A real harness's `wfa` in a pane across a reinstall of awf mid-run. Each side is built to refuse the
  other's wire version, naming both.
- `--workspace`, `--keep-panes always` and `front` in Herdr, which also settles `front`'s limit.

Out of scope and undecided: whether the operator can refuse `metered: true` in a workflow installed from
npm.
