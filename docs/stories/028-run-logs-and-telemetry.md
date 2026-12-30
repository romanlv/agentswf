---
id: "028"
title: An agent sees what a run is doing, from the command line
type: story
status: done
priority: P1
epic: observability
---

# An agent sees what a run is doing, from the command line

`awf runs` and `awf logs` read a running or finished run as bounded, structured output with a
cursor, so an agent can watch another agent's run without grepping session files. The run's events
are written in a shape an OTel export can translate ([[030-otel-export]]). For users:
[`site/guide/following-runs.md`](../../site/guide/following-runs.md) and
[`site/reference/data.md`](../../site/reference/data.md). Story 041 later moved the event log from
`turns.jsonl` to `log.jsonl` ([[run-record]]).

## Decisions

- **The reader is an agent first.** Output is bounded to fit a tool result, every answer carries a
  cursor and the exact next command, and `--wait` returns on something new or at its timeout. `-f`
  is a person's.
- **The event log is observation, never what a continue acts on**
  ([ADR 0011](../adr/0011-a-run-continues-from-its-stages.md)). A failed write is said on stderr and
  never fails an attempt.
- **Each kind of event has its own version, and a reader skips what it doesn't know.** An added
  optional field leaves the version alone.
- **Span-shaped, with no span ids stored.** A start and its end carry the same keys, and the tree is
  read off them.
  - The run is not a span: it can always be continued, so it never ends.
  - An agent is not a span: it outlives its stages.
  - A fork is a link to the operation it was copied after, not a parent.
- **What an agent does is read from its native session file when asked**, not copied into the run
  and not followed in the background. Harness OTel is not used: only claude and codex have it, it
  lags, and it loses its buffer on kill ([reference](../reference.md)).
- **Only the run's own activity is shown.** The calling session shows only rows inside the run's
  operations, as the rest of its file is the operator's own conversation. What the operator types
  during such a turn is shown.
- **Credentials are masked, best effort.** The real protection is the cut at about 120 characters.
  `--full` has the masking only.
- **An agent names its own run by the printed `awf: {workflow}/{id} started` line.** That prefix is
  stable; what follows it may change. A variable can't flow back to the parent shell, and "latest"
  is wrong once two runs overlap.
- **Exit codes say whether the read worked, never how the run went.** Claude Code shows a non-zero
  exit as an error, which agents tend to retry.
- **A process check has three answers**: alive, gone, unknown. A sandbox that blocks `ps`, or
  BusyBox's `ps`, which refuses `-o lstart`, gives unknown, shown as `running (unchecked)`.
- **Herdr ids are never portable run state.** They may appear only as diagnostics.
- **No `telemetry` package.** All a package buys is control over who imports it, and nothing needs
  that. The activity readers sit in `harness`, the types in `contract`.

## Measured

What the harnesses export, from official docs and the codex and pi sources, 2026-10-10:

| Harness | OTel export | Lag and loss | Takes `TRACEPARENT` |
| --- | --- | --- | --- |
| claude | logs and metrics; traces in beta (`CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1`); no file | batched every 5 s, metrics 60 s; lost on kill; silent on failure | `-p` only |
| codex | `[otel]` logs, traces and metrics; metrics default to Statsig | batched; loss on kill not measured | `codex exec` only |
| pi | none: a span contract with no exporter | — | — |
| cursor | enterprise, server-side, team-wide; no traces | about a minute | no |

`@opentelemetry/*` did not list Bun as a supported runtime.

Live, 2026-10-11 and 12:

- **M1, reading a session file while its agent works.** Rows came in order under their turn, nothing
  repeated.
  - claude and pi are given their session id at launch, headless and in a pane, so their first turn
    can be read live. Headless codex names its session in `thread.started`, a second after launch.
  - A codex pane names its session only to Herdr, and is read from its first `wfa` call. When that
    is its last call, its rows appear only once the turn ends.
  - claude's subagent files are found once the log grows.
  - pi in a pane names its session twice, by id and by file; the file is read once.
  - Codex rewrites its rollout in place but keeps each line's length, so byte offsets hold.
  - cursor's activity can't be read: its `store.db` can't be read from an offset, and awf's sidecar
    holds usage only.
- **M3, how an agent waits on a silent 95 s command.** claude, pi and cursor waited it out in both
  placements, so `--wait 90s` fits them. Codex's shell call yields after about 30 s and the agent
  polls, so `--wait 90s` costs it about four steps, and works.
- Once in two runs, claude in a pane declined to run its result command, as text the user had not
  asked it to act on.

## Left out

- **M2, page sizes on an implement-ticket run, was not measured**, so nothing has confirmed the
  default of 40 events. A small run's log, quick-check's, was 9 lines, 2.2 KB.
- Spend during a turn: [[live-spend-limits]]. Context size: [[context-size]].
- `--before`, `--follow --json`, `liveness.jsonl` merged into logs, a filter by calling session, a
  dashboard.
