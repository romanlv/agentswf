---
id: "037"
title: "A workflow waits on time in code that says what it waits for"
type: story
status: done
---

# A workflow waits on time in code that says what it waits for

Named timers, `race`, `select`, `sleep` and `wf.at` replaced the anonymous `until` on `receive`,
which left the code to work out from the clock which of two deadlines had passed. For users:
[`site/guide/timers.md`](../../site/guide/timers.md). How other engines wait on time:
[[timers-waits-and-state]].

## Decisions

- **Straight-line code names its waits; a loop isn't replayed.** A `race` or `sleep` records its
  answer under its name, and a rerun gets it back. A loop over `receive` or `select` keeps its state
  in files ([[034-event-driven-runs|034]]'s Q9).
- **A timer's first call fixes its time.** Code reruns from the top, so an unnamed "in two days"
  would move at every wake.
- **A race cancels only the timers written inline as a duration** (`nudge: "4h"`). At run time awf
  can't tell a `wf.timer()` made in the race's call from one made just before it, so a timer passed
  in is the code's to cancel.
- **A wait wakes only for what it would take.** One test decides taking, parking and `wake`, so an
  event no wait names never wakes a parked run in a loop.
- **A timeout is a branch, never an exception.** It is an expected answer.
- **`select` stands beside `receive`.** Replacing `receive` would have needed extra sources to give
  back what a batch gives: acting once after everything waiting, and taking what no branch names.
- **`wf.signal(name)` is the word** because agents know it from Temporal for a message into a
  running workflow.
- **A test skips the clock rather than mocking the waits**, as Temporal does, so the workflow is
  tested as written. It skips only where the run would park, never past a turn, a stage or a scripted
  event. Stage and turn records keep real time.
- **Q1. A time that moves is read from state: `wf.at(() => Date | null)`**, a `select` branch
  (2026-10-31). A workflow that nudged and retried needed a counter to name each new timer and a
  check to drop the stale ones, while its state already held the time.
  - It has no name: a rerun reads the same state and gets the same `Date`.
  - A ready event is taken before it, whatever the times, as the handler may move the time.
  - A time is returned once per run under its branch's name, so a handler that leaves the state
    alone neither spins nor wakes on every tick.
  - Only in `select`: a race would read it once and answer from its record.

Rejected:

- An unnamed race: a rerun can't tell what it answered, since a reply already taken is gone.
- "A fired timer stays fired" in place of a race's record: it replays a race's timers, not its
  events.
- Strings as sources (`closed: "dd.closed"`): a promise would look as valid.
- A callback per branch or on a timer: `return` leaves the callback, not the workflow.
- A deadline scope around code: cancelling code midway fights the rerun from the top.
- A timer that moves by name, by `reset` or by a handle: the time is then kept twice, in the state
  and in the timer, and they drift.
- `select(() => ({ … }))`: more general, but a bare `Date` changes meaning silently.
- State, effects and work reconciled by key: [[reconciled-runs]].

## The cases

What a new wait is judged by:

1. **Case 1**: an approval, with a reminder every two days and an expiry at fourteen.
2. **Case 2**: a question, nudged after four hours.
3. **Case 3**: a retry after a failed turn, backing off.
4. **Case 4**: new events batched, by a delay after the first or a debounce.
5. **Case 5**: a case closed after thirty days of silence.
6. **Case 6**: a follow-up in straight-line code, fourteen days after a release.

A debounce or a silence is a timer per event, or a `wf.at`.

## Known limits

- **Task 4: a workflow without `events` never parks.** It waits in its process, and a continue after
  a crash keeps the recorded due time. Parking one needs a decision on where such a run lives.
- Code beside an idle wait that moves a `wf.at` time earlier isn't seen until the wait's next pass. A
  file changed while the run is parked isn't seen until something wakes it.
- No test proves a time moved by an agent's real `onTimeout`.

## Left out

- The engine's own deadlines on a test's clock: [[workflow-test-virtual-time]].
- State the engine saves: [[052-workflow-state]].
- A delayed emit to another run, `awf emit --in`.
- Lints for workflow code, for mistakes types can't stop:
  - `Date.now()` or `new Date()` in a workflow, in place of `wf.now()`;
  - a random or clock value in the name of a stage, timer or race;
  - a constant race or timer name inside a loop;
  - a timer nothing matches;
  - a declared event nothing takes, in a workflow without a plain `receive()`;
  - `receive()` used to read the starting event, in place of `wf.started`.
