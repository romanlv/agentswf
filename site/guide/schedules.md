---
title: Schedules
description: "Starting a run on a timetable and repeating a task inside a run, every so often or by cron."
---

# Schedules

A workflow can say when work happens, so no crontab line of your own has to. There are two kinds:

| | Start | Repeat |
| --- | --- | --- |
| What happens | a new run | a task is done again in a run that is there |
| Written as | `schedules` in the workflow | `wf.every`, or `repeat` in an agent's `.md` |
| Turned on by | `awf schedule add`, once | the run reaching it |
| For | a morning report, a nightly cleanup | a progress note on each pull request, a watcher that remembers |

Both need something to run [`awf tick`](#tick).

## A timetable

| Written | Means |
| --- | --- |
| `{ every: 30m }` | every 30 minutes: `m`, `h` or `d`, at least `1m` |
| `{ cron: "0 9 * * MON-FRI" }` | five cron fields, or `@hourly`, `@daily`, `@weekly`, `@monthly` |
| `{ cron: "0 9 * * *", timezone: Europe/London }` | cron read in that zone; without it, the machine's |

In code it is the same object: `{ every: "30m" }`.

## Start a run

A workflow says when it starts in `schedules`:

<<< @/../examples/standup/workflow.ts#workflow

`team-morning` is a name you choose. It tells one schedule from another, and is part of each run's
id. The agent has a file of its own, [as any agent may](/guide/definitions):

<<< @/../examples/standup/reporter.md{md}

<<< @/../examples/standup/workflow.ts#read

- **A scheduled run takes no arguments.** Its [`wf.scheduled`](/reference/workflow-api#scheduled)
  says which schedule started it, `at` which time, and `since` when: the time of the one before.

A test gives the schedule that started the run:

<<< @/../examples/standup/workflow.test.ts#test

The whole example is
[`examples/standup`](https://github.com/romanlv/agentswf/tree/main/examples/standup).

### Turn it on

Writing a schedule starts nothing. Turn the workflow on once, from the shell whose `PATH` its agents
should have:

```sh
awf schedule add examples/standup/workflow.ts
```

Its runs are kept, and its agents work, in the workflow's project: the nearest folder at or above
the file that holds `.awf/`, else the file's own folder. `awf schedule`, `awf runs` and `awf inbox`
show them from there; `awf schedule --all` lists every project.

| Command | Does |
| --- | --- |
| `awf schedule` | lists what is on: each next time, the last run, and why one is held |
| `awf schedule run {workflow.ts} {name}` | starts one now, to try it |
| `awf schedule remove {workflow}` | turns it off, and leaves its runs |

A scheduled run has no terminal. What it posts waits in [`awf inbox`](/reference/awf#inbox), or goes
to a connected app. Like any run `awf tick` or `awf schedule run` starts, it gets little of your shell's
environment: a token it needs, or a harness setting such as `PI_CODING_AGENT_DIR`, goes in the
project's `.env`.

## Repeat a task

An agent's file puts `repeat` on the entry that says what to do:

<<< @/../examples/site/guide/schedules/tester.md{md}

The code declares that event with awf's `Tick`, so its prompt may use `{since}` and `{at}`:

<<< @/../examples/site/guide/schedules.ts#agent

and waits on it with `wf.every`, a branch of [`select`](/reference/workflow-api#select):

<<< @/../examples/site/guide/schedules.ts#repeat

- **Each run counts from when it first waits.** A pull request opened at 10:29 gets its first note
  at 10:59.
- **The run parks in between**, with no process, and `awf tick` wakes it. So the workflow declares
  [`events`](/guide/events); without them `wf.every` throws.
- **A stage in the loop is named by the time**, `progress-${next.progress.id}`: in a run with
  events a stage runs once under its name.
- **A `select` that doesn't name the branch changes nothing.** A time that came due meanwhile comes
  once, when the run waits on it again.

A run that repeats for months compacts its agent after the task, with
[`agent.compact`](/reference/workflow-api#agent-compact), or opens a new agent each time.

## `awf tick` {#tick}

Nothing of awf stays running, and awf installs nothing that would. `awf tick` starts what is due and
wakes the runs that are, whenever something of yours runs it: cron, launchd or another scheduler.
How often it runs is how late a run can be, and however many times were missed, one run starts.
`awf tick --all` covers every project. `awf schedule add` prints a cron line for every minute:

```text
* * * * * /path/to/bun /path/to/awf tick --all
```

A run keeps the `PATH` of the shell that turned its workflow on, so cron's short one doesn't matter.
Whether a harness finds its login from cron or launchd depends on your machine: run
[`awf doctor`](/reference/awf#doctor) in the project before `awf schedule add`, then check with one
run before you rely on it. [Hosting events](/guide/hosting-events) says more about what a woken run
gets.

## When it can't be on time

- **Late runs once**, for the latest time missed, after the machine slept or a run took long.
- **A start is held** while a run its schedule started is running, waiting to be retried or stuck. A
  [parked](/guide/events) run doesn't hold it.
- **A repeat** comes at the run's next `select`.
- **A failed scheduled run** of a workflow with `events` is retried by `awf tick` until it has failed three times in a row. One
  without `events` is not: `awf tick` reports it, and the next time is its retry.
- **After the third failure the run is stuck**, and holds its schedule. There is no wait between
  tries, so with a tick every minute a few minutes without a network are enough. Neither a tick nor
  an event wakes it then: once the cause is gone, `awf runs {run}` says what to run.
- **A lost login doesn't use up those tries** once the run's agent has opened: `awf tick` says what
  is not ready, and continues the run when it is. A run whose first agent never opened isn't
  checked, so there a missing login does.

## Change a timetable

Edit the file. Nothing has to be turned on again.

- **A start** applies at the next tick.
- **A repeat** applies when the run next wakes, as a parked run has no process to see an edit.
  `awf run {workflow.ts} --id {id} --continue` wakes it now.
- An edit never fires a time already past. Removing the line pauses the schedule or the task. A
  parked run that waited only on a removed `repeat` has nothing to wake it: continue it after
  putting the line back.

## Which wait on time

| I want | Use |
| --- | --- |
| a task again and again | `wf.every` |
| one wait, two days from now | [`wf.sleep` or `wf.timer`](/guide/timers) |
| a time the run's state holds, which moves | [`wf.at`](/guide/timers#keep-the-time-in-state-with-wf-at) |
| a new run every morning | `schedules` |

## See also

- [`wf.every`](/reference/workflow-api#every), [`wf.scheduled`](/reference/workflow-api#scheduled)
  and [`schedules`](/reference/workflow-api#schedules).
- [`repeat` in an agent's file](/reference/definitions#agent-file).
- [`awf schedule`](/reference/awf#schedule).
