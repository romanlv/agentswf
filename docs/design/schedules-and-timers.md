# Schedules and timers: options

Written 2026-12-19, for [[049-schedules|story 049]]. Written before anything was built: its
`schedule:` key and `.schedule()` are `repeat:` and `.repeat()` in what was built.

**Picked 2026-12-19: C.** A was wanted first; then starting runs was wanted in the workflow too.
[[049-schedules|The story]] is now C. Below is the note as it was when you chose, where "the story's
first design" means its first draft.

## The two things "on a schedule" can mean

| You mean | Example | Where it has to live |
| --- | --- | --- |
| **Do something in a run that is there** | every 30 minutes, a progress note on each PR being tested | in that run |
| **Start work when nothing is there** | every weekday at 9, a standup report | outside any run |

The story's first design made both one thing, a schedule that sends an event, and picked between
them with `to`. That is why "it starts a new run" was a surprise.

## Is there a common abstraction with timers?

**Inside a run, yes.** A timer is a time at which a wait ends. The engine already folds timers and
times read from state into one "next due" (`nextTimer` in `run-policy/waits.ts`), and `awf tick`
wakes on it. A repeating time is one more of the same:

| | Fires | Starts a run |
| --- | --- | --- |
| `wf.sleep`, `wf.timer` | once, at a time set when first called | no |
| `wf.at` | at a time read from the run's state | no |
| `wf.every` (new) | again and again, on a timetable | no |

**For starting runs, no.** A timer belongs to a run, and here there is none yet. Something outside
has to remember the file, which is what `awf schedule add` was for.

What both can share is the **timetable**: `{ every: 30m }` or `{ cron: "0 9 * * MON-FRI" }`, written
and read one way.

## Options

In each, an agent's `.md` can hold the timetable:

```yaml
on:
  - event: progress
    schedule: { every: 30m }
    do: progress
```

### A. Only inside runs: `wf.every`

```ts
for await (const next of wf.select({
  progress: wf.every(tester.schedule("progress")),
  closed: wf.signal("pr.closed"),
})) {
  if (next.closed) return;
  if (next.progress) await report(tester.turn("progress"));
}
```

A morning job is one long run that you start once, by hand, and that waits for 9:00.

- **Good:** smallest. No `awf schedule` commands, no list of workflows, no `to`. Applies to the
  runs you have, each counting from its own start. A busy run gets it late, not never.
- **Bad:** if the long run that does the morning job returns or is lost, mornings stop, and nothing
  says so (a stuck run is reported by `awf tick`). Its record grows for ever, slowly.

### B. Only starting runs: `schedules`

```ts
schedules: { "standup.due": { cron: "0 9 * * MON-FRI" } },
```

- **Good:** a clean run each time. The story's design, without `to`.
- **Bad:** nothing new for runs already there; "every 30 minutes on this PR" is `wf.at` and your
  own arithmetic.

### C. Both, and the code says which

A's `wf.every` for runs that are there, B's `schedules` for starting them, one timetable for both:

```ts
progress: wf.every(tester.schedule("progress")),                // in a run
schedules: { "standup.due": reporter.schedule("standup.due") }, // starts a run
```

- **Good:** each does one job, and you can see in the code whether a run is started. No `to`, no
  broadcast, no table of run states for `open`.
- **Bad:** two things to learn. The `.md` says how often, not which of the two.

### D. One declaration, and awf decides

`schedules` only. An event that `starts` allows gets a new run; any other goes to the runs waiting
for it.

```ts
starts: ["pr.ready"],
schedules: tester.schedules, // progress.due is not in starts: sent to the PR runs
```

- **Good:** for an existing run, the code only has to listen.
- **Bad:** where it goes depends on a list somewhere else. A busy run misses the occurrence.
  `every` counts from `awf schedule add`, so a PR opened at 10:29 may get its note at 10:30. It
  needs the most engine.

### A long run, measured

A can be written today: a `select` on `wf.at`, the next time kept in a file, `Bun.cron.parse` or
`wf.after` giving it. Checked on 2026-12-19 under `tsc` and `testWorkflow` (three weekday mornings),
and with 200 real wakes by `awf tick`, with no agent:

- Each wake added about 2 KB and 2 files. A woken attempt took 116 ms at the start and 126 ms
  after 200.
- A year of half-hourly wakes (17,520), made up from real lines: `run.jsonl` is 12 MB and reads in
  126 ms; the attempt files read in 57 ms and take 69 MB of disk. Agent turns add more to each wake.
- So the run's record needs no compaction yet. None is built (story 034 left it out).
- The agent's session does need it: `agent.compact({ prompt })` after each task, or a new agent
  key each time when nothing has to be remembered.
- A stage in such a run happens once ever, so its name carries the time.
- `events` can't be empty, so the workflow declares one, which can serve to stop it.

`wf.every` would remove the file and the three lines that keep it.

## Compared

| | A | B | C | D |
| --- | --- | --- | --- | --- |
| Applies to runs that are there | yes | no | yes | yes |
| Starts runs | no | yes | yes | yes |
| Needs `awf schedule add` | no | yes | only to start runs | yes |
| A busy run | late | — | late | misses it |
| Retiming by editing the `.md` | at the run's next wake | next tick | by kind, as A or B | next tick |

## Recommendation

**C, built in two steps: `wf.every` first, then `schedules`** once a morning job is wanted for real.
The first step is your reading, it is small, and it needs none of what makes the story long: no list
of workflows, no `awf schedule`, no change to [`foundation.md`](../foundation.md) §9.

One cost against what you decided in Q2: in a run that is parked, an edited timetable applies only
at its next wake, so a weekly one changed to 5 minutes can wait a week. That is "the next time it's
due", which you allowed, but it is worth knowing.

I would change my mind towards B first if your main need today is the morning job.

## For tomorrow

1. Which do you need first: something in runs that are there, or something that starts them?
2. Are you happy for the code, not the `.md`, to say which of the two it is?

Whatever you pick, nothing fires unless something runs `awf tick`.

## Where this came from

A second agent was given the questions and the code, and formed its view before reading the story.
It recommended A alone, and found the two faults of `to: open` above. It also argued that A covers
the morning job with one long run; C keeps `schedules` for that because such a run can stop without
a word.
