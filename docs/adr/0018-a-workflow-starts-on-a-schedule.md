# 0018 — A workflow starts on a schedule

**Decided:** 2026-12-19, in [[049-schedules|story 049]]; in force once the operator approves it.
**Amends:** [`foundation.md`](../foundation.md) §9, which has no registry of workflows.

## What was decided

- **awf keeps a list of workflows turned on to start runs,** one record each in `~/.awf/schedules/`,
  made by `awf schedule add` and read by `awf tick`. It holds a file's path, its project, a `PATH`
  and when each schedule last started. No timetable is run from it: each tick loads the file.
- **When a workflow starts is said in its code,** `schedules`; an agent's `.md` says only how often
  a run repeats a task (`repeat`). A file of the workflow's own for its start times was built and
  removed before release: it added a format and a check for what a line of code says as well.
- **Repeating is a wait, not a registry:** `wf.every` is a time a `select` reads, worked out from the
  run's own lines, and woken as any other.

## Why

A run that doesn't exist yet can't hold a timer, so something outside any run has to remember the
file. A crontab line per workflow does that today, and leaves overlap, missed times and the short
`PATH` to each person. §9 asked for a reason before a registry: this is one, and the list is no
catalogue, as nothing is found or named by it, only started.

## What it costs

`schedules`, `repeat`, `wf.every`, `wf.scheduled`, `Tick` and the schedule record are published
names. A tick loads every workflow turned on, in a process each.
