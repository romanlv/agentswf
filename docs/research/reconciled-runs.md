# Reconciled runs: `on`, `act` and `wants`

**Set aside** 2026-10-31, nothing built. A run written as three functions, with the engine owning the
loop:

- `on(event, state)` folds one event into the state, with no I/O;
- `act(state)` does the effects the state now asks for, as stages, once per pass;
- `wants(state)` returns the times, sources and work the run wants now, each under a key. The engine starts,
  moves or cancels the difference, as React does with elements.

It came from [[037-workflow-timers]] Q1, a nudge that has to move. Ported to review-loop3 it asked too much
of an author: four handlers in place of one loop, to-do flags in the state for effects owed, and an `act`
that can't see the events behind them.

Chosen instead, keeping the loop:

- **A time that moves** is `wf.at(() => Date | null)`, a `select` branch read from state (built, story 037).
- **State the engine saves** is [[052-workflow-state]], for later.
- **Work running while events arrive**, kept and cancelled by key (`wf.work`), waits for a workflow that
  needs it.

The frameworks behind it are in [[timers-waits-and-state]]. The hazards below were found by two reviews on
2026-10-30, one against the engine and one porting workflows. They hold for anything that derives waits or
work from state, or has the engine save state.

## Hazards of waits and work read from state

- **The time that never comes.** A duration in something re-read each pass means "from now" every time, so
  it never arrives. Only absolute dates there; a duration becomes a date where the state is written.
- **The condition that never wakes.** Nothing re-reads state just because time passed, and a parked run
  can't run code. A condition on time has to be a time.
- **The time that fires forever.** A past time left in state would fire at every pass. The engine remembers
  the time each key fired for. The flip side: a fired time left in state looks armed and never fires again.
- **The ghost timer.** When a key's time moves, a due already queued for the old time must be withdrawn.
- **The nudge from yesterday.** After a sleep a computed time can be in the past, and events are ordered by
  time, so it would jump ahead of earlier ones. Order a past time when it was read, not when it was due.
- **The debounce that never settles.** A time that activity puts off needs a cap.
- **The parked run.** It has no process, and `awf tick` reads only the record, so the run must record
  its next time when it parks.
- **The turn that starts twice.** A key whose turn ended doesn't start again while it is still wanted; a
  retry is a new key.
- **The reworded prompt.** A turn's prompt is read when its key first appears. Compared later, a rewording
  would cancel a running turn.
- **The lost end.** Every end is delivered and acknowledged, cancelled ones too. The old turn ends before
  the new one starts, since an agent runs one turn at a time.
- **The review that no longer blocks.** Work in the background lets nudges and posts run during it, which a
  workflow may not want.
- **The forgotten source.** A list of wanted sources that leaves one out never hears it, so sources are
  wanted unless refused.

## Hazards of state the engine saves

- **The stage that forgets.** A stage that writes state inside it loses the write: a crash rolls the state
  back, and the stage is reused without running. A stage returns its value, and the code sets it outside.
- **The effect that runs twice.** A stage isn't an outbox: a crash between its effect and its record runs the
  effect again. A rerun reuses it only if it builds the same name, so a name comes from saved state, an
  event or another stage's value, never from an unstaged read.
- **The half-saved pass.** State and acks in two files can't be saved together. Write the state as a new
  file, then one line that makes it current, acknowledges the events and records any ending.
- **State that changes shape** needs a version and a migration, and one that still doesn't fit stops the
  run, as a stage record does (ADR 0011).
- It reverses two rules, "files, git and forges hold state" (story 034) and "nothing stored that can be read
  off the files" (ADR 0011), so it needs an ADR.

## Also rejected

- **Elm's commands**, where the state function returns effects as data. A post's note id would come back as
  an event, and every kind of effect would be a type awf publishes. Stages already run an effect once per
  name and hand back its value.
