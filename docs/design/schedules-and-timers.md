# Why a schedule and a timer are two things

"On a schedule" means one of two things, and they live in different places:

| Meaning | Example | Where it lives |
| --- | --- | --- |
| do something in a run that is there | every 30 minutes, a progress note on each PR being tested | in that run: `wf.every` |
| start work when nothing is there | every weekday at 9, a standup report | outside any run: `schedules`, which `awf schedule add` remembers |

A repeating time inside a run is one more time at which a wait ends, so it joins timers in the
engine's one "next due". A timer belongs to a run, and starting one needs something outside to
remember the file. What both share is the timetable, written and read one way. Picked 2026-12-19;
built by [[049-schedules|story 049]]
([ADR 0018](../adr/0018-a-workflow-starts-on-a-schedule.md)).

## Rejected

- **Only inside runs**, a morning job being one long run that waits for 9:00. If that run returns or
  is lost, mornings stop and nothing says so.
- **Only starting runs.** It gives nothing to runs already there: "every 30 minutes on this PR" stays
  the author's own arithmetic.
- **One declaration, and awf decides**: an event that `starts` allows gets a new run, any other goes
  to the runs waiting for it. Where it goes then depends on a list somewhere else, a busy run misses
  the occurrence, `every` counts from `awf schedule add` rather than from the run, and it needs the
  most engine.

One cost was accepted: in a parked run, an edited timetable applies only at its next wake, so a weekly
one changed to 5 minutes can wait a week.

## A long run, measured

2026-12-19, 200 real wakes by `awf tick`, with no agent:

- Each wake added about 2 KB and 2 files. A woken attempt took 116 ms at the start and 126 ms after
  200.
- A year of half-hourly wakes (17,520), made up from real lines: `run.jsonl` is 12 MB and reads in
  126 ms; the attempt files read in 57 ms and take 69 MB of disk. Agent turns add more to each wake.
- So the run's record needs no compaction yet, and none is built. The agent's session does:
  `agent.compact` after each task, or a new agent key each time when nothing has to be remembered.
- A stage in such a run happens once ever, so its name carries the time.
