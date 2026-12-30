---
id: "049"
title: "A workflow says when it starts and what it repeats"
type: story
status: done
priority: P1
epic: long-runs
---

# A workflow says when it starts and what it repeats

`schedules` on a workflow start a new run, and `wf.every` repeats a task inside a run, which an
agent's `.md` writes as `repeat`. `awf tick` does the waking. Before it, a morning job needed a
crontab line outside the workflow, and a repeated task kept its next time in a file by hand.

- The list of workflows turned on, and why awf has one:
  [ADR 0018](../adr/0018-a-workflow-starts-on-a-schedule.md).
- For users: [`site/guide/schedules.md`](../../site/guide/schedules.md).
- The options weighed: [[schedules-and-timers]].

## Decisions

- **Q1. Start times are not in a `.md` of the workflow's own.** It was built as `workflow.md` and
  removed at review (ADR 0018). It can be added later without breaking a workflow.
- **Q2. A new `repeat` needs two lines of code**: its name in `readAgent` and a branch in a `select`.
  With the name in the file alone, awf would have to route what `tsc` can't see.
- **Q3. A parked run doesn't hold the next start.** One night's unanswered approval shouldn't stop
  the next night. Unanswered runs add up, so `awf schedule` counts them.
- **Q4. A workflow must declare `events` to park and be retried**, scheduled or not. The other way is
  a new kind of run, through the tick, crash cleanup and the client. The cost: a reboot during a
  morning report loses that morning, unless the workflow declares `events`.
- **Q5. awf doesn't notice a `repeat` put back on a parked run** that waited on nothing else. It would
  have to watch the files of parked runs; `--continue` does it.
- **A missed time runs late, once, and doesn't expire.** `since` is the time before, whether or not
  its run succeeded.
- **awf installs nothing that runs `awf tick`** (2026-12-20). `awf schedule add` prints a crontab
  line.
- **The schedule record is in `~/.awf/schedules`, not the project**, where git would see it and a
  sandboxed agent could rewrite it. It holds the operator's `PATH`, since a run started from a bare
  environment records an empty one.
- **The run's id is made of the schedule's name and the time**, so two ticks at once, or one cut off
  halfway, start one run.
- **A run started by hand is marked so.** It holds nothing and leaves the timetable as it was.
- **`remove` then `add` lets go of a stuck run**: the hold reads only runs made since `add`.
- **A `wf.every` time taken and not handled comes back after a crash**, even if the timetable has
  moved on. `wf.at` differs: it reads the state again.
- **`wf.scheduled.name` is a plain `string`.** Typing it as one of the `schedules` keys needs another
  type parameter on `defineWorkflow` and `WorkflowContext`. It can be narrowed later.

Rejected:

- A start schedule in an agent's file: it starts the whole workflow, and with two agents neither
  file is the place.
- A schedule that sends an event to a new run, a named one or every waiting one: three targets and
  a table of run states, for what two plain mechanisms do.
- `every` on `wf.timer`: a timer's first call fixes its time, so an edit wouldn't apply.

## Measured

2026-12-19, on Linux:

- `awf tick` continued a run that repeated by hand with `wf.at` 200 times of 200. Each time added
  about 2 KB and 2 files; a woken attempt took 116 ms at first and 126 ms after 200.
- A made-up year of half-hourly records read in under 0.2 s and took 81 MB of disk, so a run's
  record needs no compaction yet.
- `Bun.cron.parse` takes a time zone on Bun 1.4.0 and 1.4.5, so there is no new dependency. Over
  clock changes, a daily time that doesn't exist that night runs an hour later, and one that comes
  twice runs once.
- End to end on pi 1.5.0 with a scripted model, from an environment with only `HOME` and the socket
  folder: a scheduled start and a `wf.every` both came, and the woken run resumed pi's session.

## Left out

- **Not run: a schedule with a live model on the owner's machine.** Whether cron or launchd finds a
  harness's login isn't checked.
- `awf tick` loads every workflow turned on at each tick, about 0.2 s each.
- awf deletes no run, so frequent schedules pile them up and slow the ticks:
  [[finished-runs-build-up]].
- `agentswf/client` doesn't know schedules.
- Arguments for a scheduled start, and `wf.every` in `receive` or `race`.
