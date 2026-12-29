---
id: "049"
title: "A workflow says when it starts and what it repeats"
summary: "One timetable, every so often or by cron, used two ways: schedules on a workflow start a new run, and wf.every repeats a task inside a run, which an agent's .md writes as repeat; awf tick does the waking."
type: story
status: done
priority: P1
epic: long-runs
discovered_in: "a request from the operator, 2026-12-18; datadog-watcher's hourly tick, 2026-10-26; deferred by story 034"
depends_on: ["034", "037", "050"]
---

# A workflow says when it starts and what it repeats

**Where it stands, 2026-12-20.** Done, and approved to ship. Built with the open
questions taken as recommended. No live agent has run on a
schedule: that part of task 4 is yours.

## For your review

Read the [schedules guide](../../site/guide/schedules.md) as a user would, then
[what was built differently](#implementation-notes). The [open questions](#open-questions) were
taken as recommended and can still be changed before a release.

## Outcome

When work happens is part of the workflow, and can be changed without opening its code. Today a
morning job needs a crontab line outside the workflow, and a repeated task keeps its next time in a
file by hand.

## How it works

**One timetable, used two ways.** A workflow **starts** on a schedule, and a task **repeats** inside
a run. Each is a plain value in code. An agent's `.md` is a more readable way to write a repeat; the
engine never reads one.

```text
 in the .md                          in code          who acts
                                     schedules    ─▶  awf tick starts a run
 agent.md   repeat: how often   ─▶   wf.every     ─▶  awf tick wakes the run
```

| | Start | Repeat |
| --- | --- | --- |
| Affects | the whole workflow | one task |
| Written in | `schedules` in code | an agent's `.md`, or `wf.every` in code |
| Happens in | a new run | the run that waits on it |
| Turned on by | `awf schedule add`, once | the run reaching it |
| For | a morning report, a nightly cleanup | a progress note on each PR, a watcher that remembers |

### A timetable

| Written | Means |
| --- | --- |
| `{ every: 30m }` | every 30 minutes. `m`, `h` or `d`; no seconds, as a tick comes once a minute |
| `{ cron: "0 9 * * MON-FRI" }` | five cron fields, or `@hourly`, `@daily`, `@weekly`, `@monthly` |
| `{ cron: "0 9 * * *", timezone: Europe/London }` | in that zone; without it, the machine's system zone, whatever `TZ` a shell exports |

### Starting a run

The workflow says when:

```ts
const reporter = readAgent(new URL("./reporter.md", import.meta.url), {
  events: { report: { input: Tick } },
});

export default defineWorkflow({
  meta: { name: "standup", description: "Say what changed in the repository." },
  schedules: { "team-morning": { cron: "0 9 * * MON-FRI" } },
  file: import.meta.path,
  async run(wf) {
    const due = wf.scheduled;
    if (!due) return wf.stop("try it: awf schedule run standup/workflow.ts team-morning");

    await wf.stage("report", async () => {
      const agent = await wf.agents.open({ key: "reporter", ...reporter.open });
      await agent.run(reporter.turn("report", due));
    });
    return null;
  },
});
```

`team-morning` is a name you choose, not a keyword. It tells two schedules apart, and appears in the
run's id. `reporter.md`, the agent, says what to tell it:

```md
---
runtime: { harness: codex, model: gpt-6-luna, placement: headless }

on:
  - event: report
    do: report
---

You report on this repository. Change nothing.

## report

Say what changed since {since}, in five lines at most.
```

A scheduled start is an ordinary run with no arguments. `wf.scheduled` says which schedule started
it, and its id is `team-morning.20261221-1400z`.

The operator turns a workflow on once. Until then awf doesn't know it exists.

| Command | Does |
| --- | --- |
| `awf schedule add {workflow.ts}` | turns its `schedules` on; run again only if the file moves |
| `awf schedule` | lists them: next time, the last run and how it ended, why one is held |
| `awf schedule run {workflow.ts} {name}` | starts one now by hand, turned on or not. It holds nothing, and the timetable stays as it was |
| `awf schedule remove {workflow}` | turns it off; `--cwd` names the project when two have the name |

### Repeating a task

An agent's file puts `repeat` on the entry that says what to do:

```yaml
on:
  - event: progress
    repeat: { every: 30m }
    do: progress
```

In code it is `wf.every`, a branch of `select` beside `wf.signal` and `wf.at`. In a PR workflow
whose agent file is `tester.md`:

```ts
for await (const next of wf.select({
  progress: wf.every(tester.repeat("progress")), // or wf.every({ every: "30m" })
  closed: wf.signal("pr.closed"),
})) {
  if (next.closed) break;
  await wf.stage(`progress-${next.progress.id}`, async () => {
    await agent.run(tester.turn("progress", next.progress));
  });
}
```

- Each run counts from when it first waits, so a PR opened at 10:29 gets its first note at 10:59.
- The workflow declares `events`, so the run can park in between and survive a reboot (Q4).
  Without them `wf.every` throws.
- A `select` without the branch changes nothing. A time that came due meanwhile fires once, when the
  run waits on it again.
- A branch name has one timetable. Two under one name throws.

One long run that repeats for months compacts its agent after the task
(`agent.compact({ prompt })`), or opens a new agent each time. Its record grows by about 2 KB a
time, which needs nothing done yet.

### What a task is told

Both give `at`, the time it was for, and `since`, the `at` of the one before: of this schedule, or
in this run. The first time, `since` is when it was turned on, or first waited on. `Tick` is awf's
schema for the two, so a prompt may say `{since}`. It allows other fields beside them, such as the
`id` of a repeat.

### When it can't be on time

Late runs once, for the latest time missed. Nothing queues up.

- **Repeat:** a busy run gets it at its next `select`.
- **Start:** held while a run this schedule started is running, waiting for a retry, or stuck. A
  **parked** one doesn't hold it (Q3).

What happens to a run that fails is today's rule, which turns on `events`:

| The workflow | A failed or crashed run | Holds the next start |
| --- | --- | --- |
| declares `events` | retried by `awf tick` until it fails three times in a row, then stuck | while it is waiting for a retry or stuck |
| doesn't | not retried, as the next start is the retry; `awf tick` reports it while it is the schedule's latest | no |

### Changing it

Edits apply by themselves:

- `schedules`: at the next tick.
- `repeat`: at the run's next wake, as a parked run has no process to see an edit.
  `awf run {workflow.ts} --id {id} --continue` makes that now.

An edit never fires a time already past. Removing a line pauses that schedule or task. A parked run
that waited only on a removed `repeat` has nothing left to wake it, so putting the line back needs
`--continue` too (Q5).

Something of the operator's runs `awf tick --all`; how often is how late a run can be. A run keeps the `PATH` of the shell
that turned it on or started it.

### When something is wrong

`awf check` refuses, at the line:

- a cron expression or duration that doesn't parse or never comes, or an unknown time zone;
- `repeat` on an event the code doesn't declare with `input: Tick`.

Not caught: a `repeat` whose event the code declares but never passes to `wf.every`. It never
fires, which a test of the workflow shows.

`awf schedule add` refuses a name already on in the project for another file that still exists. `awf tick` says on
stderr, and exits 1, when a workflow that is on no longer loads or its name has changed.

## Use cases

| I want | Write |
| --- | --- |
| a report every weekday at 9 | `schedules` |
| a nightly update that asks before merging | `schedules`, in a workflow with `events`, so the run parks on its question and the next night still starts |
| the same nightly job for two repositories | two `schedules` names; the code picks by `wf.scheduled.name` |
| a progress note every 30 minutes on each PR being tested | `repeat`, in the PR run's `select` |
| a watcher every hour that remembers what it saw | `repeat`, in one long run started once. A crash is retried; if it returns or is cancelled, nothing starts another |
| a reminder only while waiting for approval | `wf.every` in that `select` alone |
| one task at 9:00 and 17:00 | one cron, `0 9,17 * * *` |
| a job with no agent | `schedules`, or `wf.every` in a workflow with `events` |

Not these: `wf.sleep` and `wf.timer` are for a time that comes once, `wf.at` for a time the run's
state holds.

## Open questions

- [x] **Q1. Do start times go in a `.md` of the workflow's own?** No (2026-12-21). It was built as
  `workflow.md`, with `readWorkflow`, and removed at review: it added a file format and a check that
  it matched the code, for what `schedules` says as plainly. It can be added later without breaking
  a workflow.
- [x] **Q2. Should a new repeated task need no code at all?** A new `repeat` needs its name in
  `readAgent` and a branch in a `select`. The file could carry the name alone; awf would then need a way to route what
  `tsc` can't see. **I'd keep the two lines for now.** It can be loosened later without breaking a
  workflow.
- [x] **Q3. Does a parked run hold the next start?** **I'd not**: a night's approval shouldn't stop
  the next night. The catch is that unanswered runs add up, which `awf schedule` would count.
- [x] **Q4. Must a workflow declare `events` to park and be retried?** That is today's rule, and a
  workflow with nothing to receive declares one it may never use, such as a stop. The other way is
  that a scheduled run, and one with `wf.every`, park and are retried without `events`. **I'd keep
  today's rule**: the other is a new kind of run, through the tick, crash cleanup and the client.
  The cost is that a reboot during a morning report loses that morning, unless the workflow declares
  `events`.
- [x] **Q5. Should awf notice a `repeat` put back on a parked run?** It would have to watch the
  files of parked runs. **I'd not**: `--continue` does it, and it is rare.

Q2 to Q5 settled as recommended, 2026-12-22.

Settled: edits apply by themselves (your comment, 2026-12-19); starts are turned on with
`awf schedule add` (2026-12-19).

Smaller ones, taken unless you say: a missed time runs late and doesn't expire; `since` is the one
before, whether or not its run succeeded; a scheduled start takes no arguments; compacting is
written in code; `awf schedule add` prints
the crontab line and doesn't install it.

## Scope

In scope:

- `schedules` and `wf.scheduled`; `wf.every` as a branch of `select`; awf's `Tick` schema.
- `repeat` on an entry of an agent's file, and `.repeat(name)` on what `readAgent` returns.
- `awf schedule add`, list, `run`, `remove`; `awf tick` starting what is due.
- `testWorkflow`: a run started by a schedule, and its clock skipping to a `wf.every`.

Out of scope:

- A `.md` for the workflow itself (Q1).
- Arguments for a scheduled start. It gets what `prepare` makes of none.
- A schedule that sends an event to a run that is there. `wf.every` is how a run does that.
- `wf.every` in `receive` or `race`, as `wf.at` is in `select` only.
- Installing whatever runs `awf tick`; spend limits ([[live-spend-limits]]); keeping the machine
  awake ([[run-through-sleep]]).

## Context and evidence

- Fact: a `select` already reads times at each wait and records them, and `awf tick` wakes a parked
  run when the earliest is due (`nextTimer`, `pendingTimes`,
  `packages/engine/src/run-policy/waits.ts`). `wf.every` is such a time, worked out by awf.
- Fact: `awf tick` only wakes runs that exist, and only those of workflows with `events`
  (`tick-command.ts`). Starting one is new.
- Fact: there is no list of workflows, and [`foundation.md`](../foundation.md) §9 says not to add
  one without a reason. `awf schedule add` is that list, and this story is the reason.
- Constraint: the engine reads no definition file
  ([ADR 0017](../adr/0017-agents-defined-in-files.md)), so the code passes the file's values on.

Measured 2026-12-19 on Linux, with scratch scripts that aren't kept:

- A repeat written by hand with today's `wf.at` and no agent: `awf tick` continued it 200 times of
  200. Each added about 2 KB and 2 files; a woken attempt took 116 ms at first and 126 ms after
  200. A made-up year of half-hourly records reads in under 0.2 s and takes 81 MB of disk.
- `awf run … --continue` on a parked run read a changed time and parked on it.
- `Bun.cron.parse` takes a time zone, on Bun 1.4.0 and 1.4.5, so there is no new dependency. Over
  clock changes, a daily time that doesn't exist that night runs an hour later, and one that comes
  twice runs once.
- A run started from a bare environment records an empty `PATH`, so `awf schedule add` must record
  the operator's.

Not verified: that a run started or woken from cron or launchd finds a harness's login. The
samples here can't run until what they use exists.

## Code map

- `packages/contract/src/workflow`: the `Schedule` type, `Tick`, `schedules` on the definition,
  `every` and `scheduled` on the context; the wait record's take gains the timetable it read, and
  the run record what started it.
- `packages/engine`: a pure "next time" in `run-policy/`, with `Bun.cron` outside it; the `every`
  source beside `at`, and a held time returned after a crash (`firstSelect`);
  `schedule-command.ts`; `tick-command.ts` starts; `schedules/` has the records, the runs and one tick's firing;
  `workflow-loader.ts` holds a file to the workflow.
- `packages/definitions`: `repeat` in `agent-front.ts`, `agent-file.ts` and `agent.ts`.
- Left alone: how a run parks, is woken and is retried.

## Proposed design

**Repeat.** At each wait, a `wf.every` branch's time is worked out from the timetable and **from**:
the last time this branch fired, or when the branch last changed to this timetable, from another or
from none, whichever is later. If several times have passed since, it is the latest. The wait
records the time. A time taken and not yet handled comes back after a crash, before the next is
worked out, even though the timetable has moved on; this is where it differs from `wf.at`. The
branch's name identifies it. `repeat(name)` is `undefined` when the entry has none, and then it
never fires.

**Start.** One record per project and workflow name, in `~/.awf/schedules/`, out of the project's
reach: git doesn't see it, and a sandboxed agent can't rewrite it. It holds:

- the file, and the operator's `PATH`;
- for each name: the last time started, the timetable last read, when it was read, and when the name
  was first seen. A name the file no longer has is kept, turned off, so a line put back goes on from
  its last run.

The next time is counted from the later of the two times, so an edit is noticed and fires nothing
past; a held start moves neither. A tick claims the record, then loads the file in a process of its
own, in its project, and starts what is due. The run records the workflow and schedule that started
it, and the hold rule reads those records, for runs made since `add`: so `remove` and `add` lets go
of a stuck one. The run's id is made of the name and the time, so a tick cut off halfway, or two at
once, start one run; a run with no launch yet is started by the next tick.
`wf.scheduled.name` is typed as one of the keys of `schedules`, which are plain strings when they
come from a file.

A run started by hand is marked as such: the hold rule skips it, and its id is not the timetable's.

Names that are costly to change: `schedules`, `repeat`,
`every`, `cron`, `timezone`, `wf.every`, `wf.scheduled`, `Tick`, `at`, `since`, the `awf schedule`
commands, and the records.

Alternatives rejected:

- A start schedule in an agent's file — it starts the whole workflow, and with two agents neither file is the
  place.
- A schedule that sends the workflow an event, to a new run, a named one or every waiting one (this
  story's first draft) — three targets and a table of run states, for what two plain mechanisms do.
- `every` on `wf.timer` — a timer's first call fixes its time, so an edit wouldn't apply.
- A crontab line per workflow — works today, and is what this replaces.

The other options are in [[schedules-and-timers]].

## Tasks at a glance

- [x] 1. A timetable, and `wf.every`
- [x] 2. `schedules` start runs: `awf schedule` and `awf tick`
- [x] 3. `repeat` in an agent's file
- [ ] 4. Docs, an example, and a live run

## Task execution rule

Process one task at a time. Each is planned, implemented with focused tests, reviewed by two
read-only subagents (architecture and scope; correctness and proof), its findings resolved and its
`Done when` met, before the next starts.

## Task details

### 1. A timetable, and `wf.every`

Done when:

- On a clock the test sets: it fires at each time; once for several missed; late, once, after a
  busy spell; a timetable changed, changed back, removed or put back fires nothing past; a time
  taken before a crash comes back.
- A parked run is woken by `awf tick` when due, and not before; `wf.every` throws without `events`,
  and for two timetables under one name.
- `tsc` refuses a timetable with both `every` and `cron`, or neither.

### 2. `schedules` start runs

Done when:

- Nothing starts before the first time; one run at it; ten missed start one; two ticks at once, or
  one cut off halfway, start one.
- A running and a stuck run hold the next and a parked one doesn't; with `events` a failed one is
  retried, without them it is reported and the next starts.
- Two workflows of one name in a project are refused; `remove` and `add` lets go of a stuck run.
- A tick with an empty environment starts a run with the recorded `PATH`.
- `tick --all` starts a run in a project that has none yet.

### 3. `repeat` in an agent's file

Done when:

- An edit to a file alone retimes a schedule or a task, and removing the line pauses it.
- Each refusal above is told at its line.

### 4. Docs, an example, and a live run

Done when:

- The site, `CHANGELOG.md`, `status.md`, foundation §9 and ADR 0017 say it; `examples/standup` runs
  on scripted agents.
- On the operator's machine, `awf tick` from cron or launchd has started one run and woken another
  with a live agent, and what the login needed is written here.

## Verification

- [x] Focused tests of each task: `every.test.ts`, `schedules.test.ts`, `timetable.test.ts`,
  `tests/schedules-files.test.ts`, `examples/standup`, `examples/site/guide/schedules.test.ts`.
- [x] `bun test`: 3324 pass, 34 skip, 1 fail (2026-12-20). The one is a statistics test of
  `awf-lab`, untouched here, which takes 5.6 s on this machine against a 5 s limit; it passes at
  the 30 s CI gives.
- [x] `bun run check`, and `cd site && bun run build`.
- [x] Real ticks, no live agent: `awf tick --all` run from an empty environment started a run at each
  minute with the `PATH` `add` recorded, and woke a run parked on `wf.every`.
- [x] End to end on pi 1.5.0 against a scripted model, `tests/schedules.harness.ts`: `awf schedule
  add` and `awf run`, then `awf tick --all` from an environment with only `HOME` (and the socket
  folder) until a scheduled start and a `wf.every` had both come, in a real minute. The woken run
  resumed pi's session. Passed twice running.
- [ ] Task 4's live run with a real model, the operator's. Decided 2026-12-20: something of the
  operator's runs `awf tick`, and awf installs nothing that does.

## Review record

**The first draft, 2026-12-18,** was reviewed three times, and a fourth agent designed the options
in [[schedules-and-timers]] without it.

**The second, 2026-12-19,** one reader against the code. Fixed: a crash would have dropped a repeat;
the start record couldn't tell an edit from a due time; a timetable removed and put back fired at
once; retrying a scheduled run without `events` needs more than the tick.

**This one, 2026-12-19,** two readers: one against the code, one cold. Fixed: the hold rule
contradicted `remove` and `add`; two workflows of one name replaced each other's record; a repeat
in a workflow without `events` would die at a reboot without a word; two timetables under one
branch name could starve one; the record sat where git and a sandboxed agent reach it; the time
zone followed whichever shell. Taken from the first: no retry for a run without `events`, which
removes a new kind of run.

**The build, 2026-12-19,** two readers of the whole diff, one for correctness and one for design and
docs, in place of a pair per task. All of it fixed, each bug with a test:

- A workflow importing one with a `workflow.md` no longer loaded.
- Three failed launches held a schedule for good, and a stuck run was listed as retrying.
- My change to the wait loop made a `wf.at` that moves at every read spin, taking no event.
- `schedule remove --cwd` could turn off another project's workflow; a tick or an `add` through a
  link missed or refused it.
- Removing the last line under `schedules:` broke the workflow; a line put back reported "since" from
  long before.
- A workflow that printed as it loaded was not heard by the tick, and a hung one held it for ever.
- The docs missed ADR 0017's amendment, the new record fields, types and refusal codes.

**Before shipping, 2026-12-20,** readers of docs against behaviour, of the code for bugs, and of its
design. Fixed: `awf schedule add` could leave two records for a file, starting every run twice; a
tick read every run ever started, so it slowed without limit; a sibling importing from a workflow
with a `workflow.md` no longer loaded; a run by hand before the first time was "since" itself; a
failed launch counted twice in one tick; stale pages. Tidied: one choice of a project's engine, the
tick's child in a module of its own, one fold a pass in the wait loop.

## Readiness

- [ ] Outcome and boundaries are concrete.
- [ ] Relevant implementation, callers, and tests are mapped.
- [ ] Evidence and research support the proposed design.
- [ ] Expensive interface, record-format, and stage-gate decisions are settled.
- [ ] Tasks are ordered, coherent, and independently verifiable.
- [ ] Open questions are resolved or explicitly moved out of scope.

## Implementation notes

Where the build differs from the design above:

- `wf.scheduled.name` is a `string`, not typed as one of `schedules`' keys: that needs another type
  parameter on `defineWorkflow` and `WorkflowContext`. It can be narrowed later without breaking.
- A name the file no longer has stays in the record, turned off, so a line put back goes on from its
  last run.
- The wait record's take calls the timetable `schedule`.
- `awf schedule` counts a schedule's parked runs (Q3), and `awf tick --json` has `failed`.
- A tick gives a child five minutes to load and start before stopping it.

Known limits:

- A `repeat` put back on a parked run that waited on nothing else needs `--continue` (Q5).
- `awf tick` loads every workflow turned on at each tick, about 0.2 s each.
- awf deletes no run, so frequent schedules pile them up and ticks slow: [[finished-runs-build-up]].
- `awf serve` and `agentswf/client` don't know schedules, as scoped.
- Whether cron or launchd finds a harness's login isn't checked.

## Human review

- [x] Tasks 1 to 3, and task 4 but for its live run.
- [x] Approved to ship, 2026-12-20. The run with a real model on the operator's machine is left to
  do after.
