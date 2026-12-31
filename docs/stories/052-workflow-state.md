---
id: "052"
title: "A workflow keeps state the engine saves"
type: story
status: awaiting-human-review
depends_on: ["034", "037", "041"]
---

# A workflow keeps state the engine saves

## Outcome

An event workflow remembers things between events, and across a park, a crash and a restart, without
a file of its own, and a crash no longer makes it do an event's work twice.

Today such a workflow writes its own ledger file. The write and awf's record that the event is
handled are two writes, so a crash between them leaves the file ahead. In a QA workflow, someone asks
to run every case again: the run notes `rerun` in its file, starts pass 4, clears `rerun`, and is
killed during the tests. awf delivers the event again, `rerun` is set again, and once pass 4 is done a
full pass 5 runs that nobody asked for. (Read from the code, not seen happen.)

## How it works

```ts
const qa = wf.state("qa", { pass: 0, rerun: false });

qa.value.rerun;                         // read
qa.set((s) => { s.rerun = true; });     // change
await wf.commitState();                 // done with the event in hand: save now
```

What `receive` or `select` returned is **in hand** until the next `receive` or `select`, or
`commitState()`, has recorded it as handled. A `set` meanwhile is saved in that same record: both, or
neither.

| | A `set` is saved | If the run dies |
| --- | --- | --- |
| Nothing in hand | at once | the state has it |
| An event in hand | when the loop asks for the next | the state goes back, the event comes again, and finished stages are reused |
| After `commitState()` | at once | the state has it, and the event doesn't come again |

A run that fails, stops, or parks at a `race` or `sleep` inside a handler does as one that dies: its
event is still in hand, so the handler runs again from the state before it. Nothing resumes in the
middle: `run()` starts from the top, as it does today, with the saved state.

**State says what to do next; stages do what touches the outside.** A stage's result is kept under
its name at once, whatever becomes of the state. A counter that went back gives the same stage names
again, so what was finished is reused, not repeated.

## Three workflows on it

**Nudges** (`examples/site/guide/nudges`). The `Ledger` class goes, and no `commitState()` is needed:

```ts
const asked = wf.state("asked", { nudges: 0, next: wf.after("1d").toISOString() });
for await (const due of wf.select({
  reply: wf.signal("engineer:reply"),
  nudge: wf.at(() => new Date(asked.value.next)),
})) {
  if (due.reply) return { answer: due.reply.data.text };
  const n = asked.value.nudges + 1;
  await wf.stage(`nudge-${n}`, () => engineer.post("Any news?"));
  asked.set((s) => { s.nudges = n; s.next = wf.after("1d").toISOString(); });
}
```

**Testing while it talks** (`examples/qa`). A retest asked for is lost today if the process dies
first, as its comment says. Now the talking side adds the round to the state, and the testing side
takes it off once done:

```ts
const qa = wf.state("qa", { rounds: ["first"] });
const begin = (round: string) =>                          // the testing side, one at a time
  rounds.add(async () => {
    await testAndReport(round);                           // in stages named by the round
    qa.set((s) => { s.rounds.shift(); });
  });
for (const round of qa.value.rounds) begin(round);        // what an earlier process left

if (meaning.includes("team.retest")) {                    // the talking side, a message in hand
  qa.set((s) => { s.rounds.push(id); });
  begin(id);
}
```

The testing side needs no `commitState()`: its `set` is saved at once, or with the message the
talking side has in hand.

**Hours of work for one event** (the QA and code-review workflows). The request is taken in, then the
work is driven by the state:

```ts
const qa = wf.state("qa", { working: false, rerun: false, pass: 0, step: "idle" });
if (qa.value.working) await advance();                    // cut short by a crash
for await (const next of wf.select(wakers)) {
  if (next.merged) return cleanUp();                      // still in hand: a crash brings it back
  record(next);                                           // sets rerun, and working
  await wf.commitState();                                 // the request is in the state now
  await advance();                                        // each step: a stage, then a set;
}                                                         // the last clears working
```

One `commitState()` is enough, as each later `set` is saved at once. After it, nothing may depend on
the event: what is left to do must be in the state.

## Scope

In: `wf.state`, `wf.commitState`, the record line, saved state in `awf runs {ref} --json` and
`agentswf/testing`, the two examples above, and the site.

Out:

- **Moving the owner's workflows:** their own repository's, after a release. QA and code-review gain by
  it. In code-review three stages go, `unapproved-`, `rereview-` and `signoff-`; `closed-` and
  `apply-pass-` also write files and stay. The Datadog watcher keeps its files: its tick shares them.
- **Taking state back for `--from-stage`:** saved state stays as it is, as a ledger file does today. A
  stage the state has moved past isn't reached, and the attempt stops with `never reached`, as now.
- **State shared by runs, or kept after one:** files, as today.

## Evidence

- The `wait` line that asks for the next event acknowledges the last (`packages/engine/src/waits.ts`,
  `#wait`). Its type has had a `state` field since [041](041-run-record-layout.md), which `readRun`
  folds and nothing writes.
- A race or a sleep leaves the loop's event held, so a run parked at one gets it again (`race`, there).
- `awf tick` continues a crashed run whether or not an event waits (`wake.ts`, `interrupted`), so work
  left after `commitState()` is picked up.
- Size: reading a run with 500 saves of a real 72 KB ledger takes about 30 ms, with 100 about 5 ms. The
  largest ledgers on the owner's machine are 30 to 72 KB.
- LangGraph reruns a node from its start and restores finished tasks; Durable Entities roll back a
  failed operation's state but not its outside calls. More in
  [`timers-waits-and-state`](../research/timers-waits-and-state.md).

## Design

```ts
state<T extends object>(name: string, initial: T): State<T>;
commitState(): Promise<void>;

interface State<T> {
  readonly value: DeepReadonly<T>;
  set(change: (draft: T) => void): void;
}
```

**`wf.state(name, initial)`**

- The first call in a run saves `initial` at once, so a time in it stays what it was. Later the saved
  value is used, and a top-level field it lacks, which newer code added, is filled from `initial` and
  saved. A field renamed or reshaped is the author's to handle.
- One handle per name in an attempt. Names follow `nameProblem`.
- Values are JSON, checked when saved or set; a `Date` is refused, and kept as an ISO string.
- It throws in a workflow without `events`, which has stages for this.

**`set`**

- Applied at once, whole: a `change` that throws changes nothing, and one that returns a promise is
  refused, as is one that removes a top-level field `initial` has, which would come back.
- **It throws in a stage and in a tool's handler.** A reused stage doesn't run, and a turn whose end or
  answer is recorded isn't run again, so a change rolled back there would be lost for good. Return the
  value and set it after. A tool that must record something itself writes a file, as today.
- Saved at once, its line comes before any line the code causes after it, such as a stage's. A write
  that fails fails the next wait or `commitState()`, as a timer's does.

**`commitState()`**

- Writes the changed state and the ids in hand as one line, and resolves once it is on disk. It
  finishes everything in hand: after a `receive`, the whole batch. With nothing in hand it waits for
  what is queued.
- An event an earlier attempt left is not in hand until a wait of this one returns it, so committing
  before the loop never drops it.
- It is the run's, not the caller's: called beside a loop, it finishes the loop's event. Only the code
  handling the event calls it. It throws in a stage and in a tool's handler.

**Ordering.** An event stays in hand until the line that records it handled is written, not when the
loop asks: a `set` beside the loop in that gap goes with the line or after it.

**Returning with an event in hand** records neither the event nor its state, as today: a completed run
takes no more events, and `--continue --from-stage` gets that event back, with the state from before it,
and so reaches the last handler's stages. So `saved` on a completed run lacks that handler's changes,
unless it called `commitState()`.

**A set beside a handler** goes back with the event in hand too. An agent's `onTimeout`, called while the
handler sleeps, isn't called again for a finished turn, so what it set there is lost. It is documented, not
refused: with nothing in hand, the usual case, it is saved at once.

**The record.** The `wait` line carries `state` with its `acks`, as 041 designed. What is saved at once,
and `commitState()`, write a new kind, each with the whole value of what changed:

```json
{ "kind": "state", "attempt": 2, "at": "…", "state": [{ "name": "qa", "value": { "pass": 4 } }], "acks": ["rerun-17"] }
```

An older awf refuses a run that has one, as it does 051's `answering`. One ADR covers this kind; the
reversal of 034's Q9, that state lives in files; and dropping the unwritten `state` field of the `stage`
line, which 041 meant for what is now saved at once.

**Reading it.** `awf runs {ref} --json` and a test's `run` gain `saved`, each name's saved value (`state`
is the run's status there). A test starts from a given state with a line in `earlier: { run }`.

**For the docs**, two catches. Code before the loop runs at every wake, so counting there counts wakes. And
state can go back while a file written for the same event doesn't: decide from the state, or
`commitState()` before writing the file.

Rejected:

- **Save every `set` at once, always:** the state gets ahead of the event, the bug above.
- **Save every `set`, the first one finishing the event:** what the handler hadn't done yet is skipped
  without a word.
- **Save only at waits:** hours of work go back, and code beside a loop never knows what is kept.
- **Assignment through a proxy**, as Vue's `ref`: no whole change to apply or drop.
- **A schema and `version` per state:** filling new fields covers the common change; it can be added.

## Tasks

- [x] 1. The ADR, and the `state` line in the contract and `foldWaits` — done when a run cut at any line
  has both or neither of an event and its state.
- [x] 2. `wf.state`, `set` and `commitState` — done when each row of the table, a race inside a handler, a
  return (and a redo of the last handler's stage after it), a `set` beside the loop and a park before the
  first `set` each have a test, and the rerun case runs one pass.
- [x] 3. `saved` in `awf runs --json` and `agentswf/testing`.
- [x] 4. The examples, the site and the changelog — done when nudges has no `Ledger`, and `examples/qa` has
  a test that a retest survives a crash.

## Open questions

None open. Decided by the owner, 2026-12-31:

- **Q1.** A `set` is saved at once when nothing is in hand. It keeps every update that can be kept, and
  leaves one `commitState()` in a long handler.
- **Q2.** The call is `commitState`, over `saveState`, which sounds harmless, `checkpoint`, which promises
  a resume, and `flush`.
- **Q3.** New code's `initial` fills in fields an older run lacks, over stopping the run, as a stage whose
  value no longer fits does.
- **Q4.** Two todos are dropped. `events-so-far`: slow work goes in a stage beside a `select`, as in
  `examples/qa`. `repeating-stages`: a counter in state makes `p${n}-comment` safe, though the name is still
  the author's to build and stages still run one at a time. `runtime-agent-keys` is next, on its own;
  `top-to-bottom-workflows` stays, as a library could be built on this.

## Verification

- **Killed at any line:** random workflows, continued from every line of their record and then killed and
  continued again, end with each event's change applied once. The rerun case runs one pass from every line.
- **Bugs put in on purpose:** over twenty one-line faults in the code, each failing at least one test.
- **Two reviews**, one for correctness and one for the surface and docs. They found a time set by code beside
  the loop just as the run parks, which was saved and never waited for, and a `commitState()` whose write
  failed while the next wait's didn't. Both are fixed and tested.
- **Live, 2026-12-31,** codex `gpt-6-luna` and claude haiku: a run killed with `kill -9` in an agent's turn
  before `commitState()` went back and took the event again; killed in a turn after it, it kept the state
  and went on from there. Two notes gave two lines, over five attempts, for about $0.01 at list prices. The nudges
  example, parked until the time in its state, was woken by `awf tick`, killed in its first nudge and
  continued by the next tick, and sent each nudge once.
