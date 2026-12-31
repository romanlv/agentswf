# A run's record

Why a run's folder is laid out as it is. The files, their fields and every line kind are in the
[data reference](../../site/reference/data.md), typed in `packages/contract/src/records.ts`; the
decision is [ADR 0014](../adr/0014-a-run-settles-its-facts-as-lines.md). Built by
[story 041](../stories/041-run-record-layout.md).

## The rule: one home per fact, chosen by its writer and its reader

| Kind | Written by | Relied on by | Home |
| --- | --- | --- | --- |
| **Identity**: what the run is, fixed for its life | whoever makes the run | everything | `run.json` |
| **Claims and endings**: which attempt holds the run, whether it lives, how it ended | each attempt; a launcher | everything | `attempts/` |
| **What the run settled**: stages, races, timers, what waits took, state, started turns, sessions | the attempt that holds the run, alone | continue, the waits, `wake`, `awf tick`, `awf emit`, the client | `run.jsonl` |
| **What came in**: events the run's code takes | senders, under the run's lock | the waits | `in.jsonl` |
| **What happened**: the story | the attempt, best effort | people, `awf logs`, `awf runs`, `awf inbox` | `log.jsonl`, `ops/` |
| **Views**: the attempt's result and report | the attempt, at its end | `awf run --json`, the lab | `out.json`, `report.md` |

Three rules make the split hold:

- **Nothing reads the log to decide what the run reuses, takes or wakes for.** Before 041 the engine
  resumed agents' sessions from it, though it is written best effort. The log may be read to present a
  run, or to choose a default the live run then checks, as `awf reply` picks the question a
  participant answers.
- **A settled fact is written once, in one place.** The log may name what settled ("stage `plan`
  succeeded"), but never carries a value a continue reads.
- **`run.jsonl` is a closed set of lines with a published reading,** `readRun` in `contract`. A reader
  refuses a kind it doesn't know rather than skip it, since a skipped `stage` line misreports what a
  continue reuses. Only the log, which nothing acts on, skips what it doesn't know.

What the engine does with the lines (whether a stage is reused, what a wait takes, which turns need an
end) is policy, in a pure engine module, and not published: only the engine acts on it, so publishing
it would make each change to a wait's internals a format change for no reader.

## run.jsonl: what the run settled

### The rules

- **The latest line under a key is its current line**, a key being a kind and a name.
- **A stage has two answers.** `last` is its latest line of any outcome; `settled` its latest
  `succeeded` one. The engine reuses `settled` only when it is also `last`, so a stage that failed
  after its success runs again.
- **A timer is `due` at its time, and whether it has fired is the reader's to say** against its own
  clock. A fired timer is never written as an event: a wait that takes it names it in `took` by an id
  derived from its name. So the run never writes its own inbox.
- **A turn is (agent, turn, began).** Code rerun from the top begins the same turn id again in a later
  attempt, and that is a turn of its own. `turn-ended` keeps the end the code was handed, so an end
  returned again after a crash is the event the code saw.
- **A message is unanswered** once a wait has taken it, until an `answered` line names it. Its retry is
  a timer the lines imply, so a wake and a parked run's `until` need nothing more.

### Redo

The stage an attempt started at writes its line with `redo: true`, whatever its outcome. From then on,
in that attempt and every later one, a stage first entered after it whose line is older runs again; one
not entered after it keeps its reuse, so a per-event stage before the redo point still runs once.
Races, timers, what the waits took and saved state are not stage results: a redo leaves them.

```text
attempt 1   plan ✓   build ✓   qa ✓            a bug in build is found
attempt 2   --from-stage build
            plan     reused: entered before build
            build ✓  runs; its line has redo: true, attempt 2
            qa ✓     runs: entered after build, and its settled line is from attempt 1
attempt 3   (a continue, no flag)
            plan, build, qa   reused: each settled line is from attempt 2 or is entered before build
```

**No reader can say what a continue will reuse, only what it may**: whether a stage is entered after
the redo stage is known only while the code runs. Two cases the lines can't tell, and both change only
what is shown: a stage dropped from before the redo stage looks reused there; a stage first run before
it, in an attempt that reused the redo stage, looks as if it came after.

A crash inside the redone stage writes no line. In a run without events the next continue sees the
dead attempt's `flags.fromStage` and starts there again. A wake carries no flag, so in an event run the
redo is lost, the old value stands, and the operator issues it again.

### Taking and acknowledging

- **Held** is the one batch a wait returned and no later wait has acknowledged. An attempt's first
  `receive` or `select` hands it back; a first `select` that doesn't take the held event waits, and its
  line carries `returns`: the batch goes back unacknowledged.
- **State and the acks that changed it are one line**, the acknowledging `wait` or `commitState()`'s
  `state` line: both or neither after a crash. State changed with nothing in hand is a `state` line at
  once ([ADR 0019](../adr/0019-the-engine-keeps-a-workflows-state.md)).
- **What a wait can take** is a merge of `in.jsonl`, `turn-ended` lines and due timers, ordered by
  time. For equal times a timer comes before a turn's end, before an event; a time read from state
  comes after every ready event.

### Writing it

- **One writer, fenced by a claim.** A new attempt waits until the previous attempt's process is gone,
  cuts the file back to its last newline, so a torn line never merges with the next, and appends
  `claimed`. The wait is bounded: five minutes, then `SIGTERM`, then `SIGKILL`. A kill mid-close can
  leave panes or sandboxes, which is [[047-reap-crash-leftovers|story 047]]'s to clean.
- **After an ending, only `session` lines.** Until the next claim, an ended attempt may still append them
  while it closes its agents, so a session that moved in a compaction or fork at close is resumed.
- **The fence is there because that `SIGKILL` isn't confirmed.** A line from an earlier attempt after a
  later one's `claimed` is ignored by every reader. One case it can't mend: a process thought killed
  that finishes a short-written line after the claim cut its start leaves a line that isn't JSON, which
  a reader refuses rather than guess at.
- **Whole lines, durably**: one `O_APPEND` write each, fsynced before the step it settles returns. On
  macOS that is a plain `fsync`, not `F_FULLFSYNC`. A line not yet on disk matters only if the machine
  itself crashes, and then whatever acted on it went with it.
- **A stage's effects come before its line.** A crash between them runs the stage again: stages are
  at-least-once.
- **A crashed attempt's turns are ended by the next**, right after its `claimed`: a run never parks
  with a turn running, so an end is seen by its live attempt or by this recovery. Messages a crash left
  unanswered get an `untried` retry due at once, from the same recovery.

## in.jsonl: what came in

Events only, so a wait can take every line. Each sender appends holding `{id}.lock`, which is beside
the folder because an event that starts a run takes it before the folder exists. An id is unique in the
file, which makes a resent delivery a duplicate; `awf.`-prefixed ids are refused from a sender, which
keeps them free for the derived ones. It is `in.jsonl`, not `inbox.jsonl`, because `awf inbox` is
another thing: a participant's conversation, read from the log.

An attempt that parks takes the lock to read the events one last time, so one added after its last wait
wakes it rather than being missed.

## attempts/: claims and endings

`attempts/{n}.json` is claimed by one `link`, and says whether an attempt is live (`pid` and
`processStart`). It holds no priced total: a run is priced when it is summed, never when it is written.
[[047-reap-crash-leftovers|Story 047]]'s record of an attempt's processes belongs in this file when it
is designed.

A background launch that died before its attempt claimed a number, such as a file that no longer loads,
is an attempt file too, `kind: "failed-launch"`, linked by the launcher once the child has exited. If
the child did claim that number first, the launcher's `link` fails, which is the right answer. So
`stuck`, three failed or crashed attempts in a row, reads attempt files only. A failed launch never
hides the attempt before it: everything else reads the attempts that claimed. A launcher that gives up
on a child kills its process group with `SIGKILL`, since a `SIGTERM` is a cancel to `awf run`, which
ends an event run for good.

## ops/{op}/: one folder per operation

An id is `{key}.{n}`, the agent's or decision's `n`th operation in the run, so a path reads
`ops/reviewer.3/screen.txt` and `awf logs` shows the same id. `n` counts across attempts, so no id is
reused; a message operation withdrawn before it opens keeps its folder, so numbers may skip. Agents and
decisions share the names, so an id is one operation.

**`spend.json` is a measurement taken once**, while the native session files exist, so it is recorded,
not derived. The attempt writes it as it ends, with `link`, so only one write ever lands. For an
operation still without one, after a crash, the next attempt reads it as its first act, before any
agent opens. Agents are read in the order they first started, each request counted once by the first
session to log it, so a fork's copy of its parent's rows stays the parent's. A calling session isn't
read, since nothing says where the run's turns on it ended, so its spend is written unknown. A run
never continued keeps its unread spend in the agents' session files.

## Views

`out.json` is a full second copy, as a view is, and nothing is only there. Delete it or `report.md` and
the run continues the same.

## work/: scratch

Only the attempt that made it uses it. Skills placed for an agent on the host, and a host codex agent's
own home, are outside the run, in `~/.awf/skills/{workflow}/{id}/{uuid}/`; `work/agents/` is only the
fallback where no such root is configured.

## Considered and set aside

- **One file for everything**, Temporal's history: a continue would read every tool call and message
  to find a stage's value, and the log is the file that grows, written best effort.
- **The run's lines and the events in one file**, for one total order: the run would need the lock for
  every line it writes, and a sender could stall it. The order between them is the waits' merge.
- **State on a line apart from the acks** it goes with: a crash between two lines splits what must be one.
- **Keeping `stages/` as a view** for `ls`: a second copy of every value.
- **Values in files of their own**, referenced from a line: smaller lines, but two writes per stage and
  an orphan per crash, for runs with tens of stages.
- **A fixed list of voided stages on a redo**: tried and rejected, since it made a per-event stage
  before the redo point run twice.
- **Firing timers by a clock in the format**: two exceptions to keep a derived "fired" stable.
- **A `launches/` record for a launch that never began**: a file kind and a special case in `stuck` for
  what an attempt file already says.
- **A redo pending from `flags.fromStage` alone**: an attempt that never reached the stage would count
  as one.
- **Folding `run.json` into `run.jsonl`'s first line**: one file fewer, but a first line unlike the
  rest, inside an append-only file.
- **A priced total in each attempt file**: one read per attempt for `awf runs`'s cost, but a price
  fixed at write time, against foundation §8.
- **SQLite**: transactions for free, but no `cat`, and a binary file where the record is meant to be
  read.

## Open

- **A child call's record.** When `wf.call` ([composition](composition.md)) is built, it adds a scope to
  every name-keyed line and derived id, and a settled result under its id: a new `format`. Reserving
  the field now would publish a shape for an interface nobody has used.
- **`returns` and the first-wait rule** are carried over from the waits as 037 built them. If either
  exists only by accident, dropping it is a behaviour change, and a new `format`.
- **`awf runs`'s cost over many runs.** Priced at read, a listing reads every operation's `spend.json`
  of every run listed. If a listing of thousands is slow, a cache beside the attempt file, marked as
  one, is the fix, not a priced fact.
