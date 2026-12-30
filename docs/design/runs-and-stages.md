# Runs, attempts and stages

How a run is identified, kept on disk, continued and broken into stages, as one model. Decided in
[ADR 0011](../adr/0011-a-run-continues-from-its-stages.md), built by
[story 018](../stories/018-workflow-stages.md). Users read it as [runs](../../site/guide/runs.md),
[durability](../../site/guide/durability.md) and the
[workflow API](../../site/reference/workflow-api.md); this page is the model and its reasons.

## The model in one picture

```text
workflow   implement-ticket                 the meta.name in the file; the file's path is not identity
  └─ run   PROJ-1515                        one piece of work: an id (given or generated), its argv
       ├─ attempt 1   flow.ts  v1.2.0        one `awf run`: the code it ran, its turns, its outcome
       │    ├─ stage doc-review   ran        succeeded  value ✓
       │    ├─ stage implement    ran        succeeded  value ✓
       │    ├─ stage review       ran        succeeded  value ✓
       │    ├─ stage mr           ran        succeeded  value ✓
       │    └─ stage qa           ran        failed     (agent settled without an answer)
       └─ attempt 2   flow.ts  v1.2.1        --id PROJ-1515 --continue, after a code fix
            ├─ stage doc-review   reused     the value attempt 1 recorded
            ├─ stage implement    reused
            ├─ stage review       reused
            ├─ stage mr           reused
            └─ stage qa           ran        succeeded → the run is completed
```

A **reused** stage is not run: its work isn't called, no agent is asked anything, and `wf.stage(…)`
returns the recorded value. The words are GitHub Actions': a workflow run with numbered attempts.
"Session" would collide with the agents' own sessions. "Reused", not "replayed": Temporal and Restate
replay by running the code again, the opposite. Not "skipped" either: `--skip-stage` (later) goes on
without a record at all.

A workflow with `events` runs on the same model, with two differences. Its run parks between events,
ending the attempt `parked`, and the next event starts the next attempt. And a stage there runs once
ever: its succeeded record is reused wherever its name is entered, whatever version of the code
recorded it.

## Code between stages

Stages are the only thing awf can reuse. Everything else is ordinary code that runs on every attempt,
and sees a reused value exactly as one just returned:

- **It must be safe to run again.** Creating a worktree, pushing, posting or compacting belongs inside
  a stage; a compaction between stages that ran again was a bug of the prototype.
- **A stage's only output is its return value.** A variable assigned inside a stage is lost when the
  stage is reused. awf can't see a closure; a test of a second attempt catches it.
- **Agent turns between stages run again on every attempt**, paid for again on each continue. awf
  allows it, and accounting counts them in a `(no stage)` row: whether to is the workflow's call.
- **A check on a stage's value that means "redo this stage" belongs inside the stage.** Written
  outside, a plain continue reuses the value and stops again.

A stage is entered at most once per attempt, and one is open at a time, so a loop or parallel work goes
inside one stage. A stage's value is the only hand-off between attempts, so it holds world identifiers:
branch, worktree, commit, doc path. Agents start fresh in each attempt; reopening native sessions is
[[stopped-run-recovery]]'s.

## State on disk

State lives in the project, `.awf/runs/{workflow}/{id}/`, as Terraform's does: the runs belong to the
work, a person finds them where they work, and deleting the project deletes its runs. What each file
is for is [run-record](run-record.md).

- **Files, not a database.** A person, an agent or `cat` can read a run; there is nothing to migrate,
  no server, and nothing for two processes to contend over. A run has tens of files and a workflow at
  most thousands of runs, which a folder scan handles.
- **Nothing stored that can be read off the files.** A stored status is the first thing a crash leaves
  wrong ("running" forever); a derived one is right as soon as the files are.
- **Nothing is moved or deleted.** One rule, a line older than the redo runs again, covers a redone
  stage, a crash mid-stage and a removed stage.
- **The run claim is one `rename`.** `run.json` is written into `.new-{random}/` and the folder renamed
  to `{id}`. Renaming onto a folder that isn't empty fails, so the first to rename holds the id, and a
  claimed folder always has its `run.json`.
- **The attempt claim is one `link`.** `n` is one more than the highest attempt file; a failed link
  tries `n + 1`. Having claimed `n`, the attempt reads the earlier ones; if one is live, it deletes its
  own file and refuses. Of two racing attempts the later always sees the earlier, since it could only
  pick a higher `n` once the earlier file existed. No lock file means no stale lock and no takeover
  race.
- **Mode 0600.** Records hold prompts' values and paths; secrets come from the environment, never argv
  or stage values.
- **A new id that differs only in case from an existing one is refused**, since APFS is
  case-insensitive.

### Sandboxes

A sandbox may contain the run root; its provider hides it. Each sandbox's own folder is
`~/.awf/sandboxes/{workflow}/{id}/{uuid}/`, outside the project: srt on macOS emits a deny nested in an
allowed path after the allow, so a run root inside the project, denied, would hide a sandbox folder
under it too. No sandbox reaches into `~/.awf`, and a run root holding its sandboxes is refused.

The run root goes in `ResolvedSandbox.hidden` when an allowed path holds it: srt denies it for reads
and writes, docker mounts an empty tmpfs over it. Only the run's own root is hidden: a sandbox that
reads a folder holding other projects reaches their `.awf/runs`, as it reaches their source.

## The stage plan

Until the attempt reaches its **start point**, each stage entered is reused. From it on, every stage
runs: a qa built on an implement that is being redone is stale. That is make's and dbt's rule, with no
graph to declare. The start point is the `--from-stage` stage, or the first stage entered with no
succeeded record, found as stages are entered, so stages need no outline and a branch not taken costs
nothing.

| A stage entered before the start point | Decision |
| --- | --- |
| a succeeded record whose value the `result` schema accepts, or no value and no `result` | reuse |
| a succeeded record from another major `meta.version` (under `0.x`, another minor) | stop |
| a succeeded record that no longer fits its schema | stop |
| no succeeded record, with `--from-stage` given | its value from `--values`, else stop |
| no succeeded record, plain continue | this is the start point: run |

- **A record that doesn't fit stops rather than reruns.** Rerunning a 3-hour stage and everything after
  it is the operator's choice, made by typing `--from-stage`.
- **A value is checked when it is returned**, by a JSON round trip and then the schema: one the next
  attempt couldn't reuse fails the stage now, while its context is live. The raw value is stored, so a
  schema with defaults parses it the same way next time.
- **A `--from-stage` never entered** (a typo, a branch not taken) ends the attempt `stopped`; one that
  ends earlier for another reason goes on with the same flag, so the redo isn't dropped.

### Starting at a stage

A new run can start at `--from-stage` too, with nothing recorded before it: qa for a ticket built by
hand. Each earlier stage then needs its value from `--values`, a JSON object by stage name, recorded as
`provided`.

A stage with no record and no value doesn't stop the attempt at once. It hands back a stand-in its
schema accepts, and the attempt looks on: each later stage with no value is noted the same way, until
the start point, where it stops with `needs`, each stage's `result` as JSON Schema. Nothing is written
while it looks on and no stage's work runs; a turn, compaction, decision or sandbox that would start
ends the look there, since the code between stages is running on values no one gave. So one stop usually
names every value. A real value can take another branch, and the next attempt stops for what it then
finds. The loop is meant for an agent: read `needs`, find the values, write the file, rerun.

### Stops and endings

- **Inside a stage**, a stop, a throw or a cancellation cancels the turns still open in it and leaves no
  succeeded record, so a plain continue starts there.
- **Between stages**, no record changes, and a check there checks again.
- **`wf.stop` throws an engine-private error.** A workflow that catches it and returns ends the attempt
  `failed`, "stop was caught".
- **A refusal exits 2 and leaves nothing behind.** So does a new run whose attempt ends before it
  starts, its host or sandbox failing to open: its folder goes, and the same command starts it again.

## What breaks it, and what happens

**The workflow file is renamed, moved or copied.** Nothing breaks. A run belongs to `meta.name`, so two
copies are one workflow, which is how a fix gets tried.

**`meta.name` changes.** Old runs stay under the old name. A continue that finds nothing looks the id up
under the other workflows and says which folder to move.

**The code changes between attempts.** Expected: restarting after a fix is the main use. awf doesn't
hash code. The defences, from coarse to fine: the current `prepare` parses the recorded argv or the
continue is refused; another major version stops it; a value is reused only if the current schema
accepts it; a renamed or added stage has no record. A minor change, a prompt reworded, still reuses:
whether this run should redo a stage after a fix is the operator's call.

**An attempt dies** (`kill -9`, a crash, the Mac's power). Its file has no `ended` and its process is
gone, so it reads `interrupted`. Its finished stages were written as they ended; the one it was in has
no line, so a continue starts there. Its panes and sandboxes may still be alive, so the next attempt
names it, its last stage and its Herdr workspace, and leaves it: a person may be in it. What a turn left
running when awf dies is [[047-reap-crash-leftovers|story 047]]'s.

**Someone deletes files by hand.** A run's folder: its id is free again. `run.jsonl`: the run forgets
what it settled, and a continue runs every stage. `log.jsonl`, `out.json`, `report.md` or `work/`: a
continue does the same as with them. A file that doesn't parse refuses a continue, naming the file.

**The world changed since a stage was recorded** (the worktree moved, the change was merged). Not
detected. The continue shows each reused stage with the attempt that ran it and its age, and a check
between stages can stop on what it can see.

**The harness, model or environment changes.** Records stay valid.

**awf's own record format changes.** A run of another format is `unreadable`: listed so, and nothing
reads it further. Nothing migrates a run while agents.wf is in evaluation.

## Where things are deliberately simple

- **No index of runs.** A workflow's runs are one folder, fine for thousands.
- **No change to a run's argv.** Different input is a different run.
- **No `always`, no `default`.** A check on every attempt is code between stages; `default` comes back
  with `--skip-stage`.
- **No check that the project changed** since a reused stage, such as its git HEAD. Workflows are
  generic; a stage's own values (a commit, a branch) are where that belongs.

## Later, on the same model

Each is a reader of the same files, or a row in the stage plan:

- `awf continue {workflow}/{id}`: the last attempt's file and the recorded argv.
- `--to-stage` and `--only-stage`: a stopping point, and a `paused` outcome.
- `--skip-stage {stage}`, with a stage's `default`.
- `fresh` per stage: a stale record reruns.
- `--set qa=file.json`: edit a recorded value, checked by its schema, then continue (LangGraph's
  `updateState`, Inngest's rerun with new input).
- Fork: a new run seeded with another run's records, with `forkedFrom` in `run.json` (DBOS's
  `forkWorkflow`), likely as `--from`, which is why stage flags say `-stage`.
- Stops worth retrying (the provider down, out of credits, a usage limit): `stop` records whether a
  retry could help, as Restate's `TerminalError` and Temporal's `nonRetryable` do.
- A status the workflow sets (set aside 2026-10-04): "waiting on CI", "MR open". Likely a declared
  `meta.statuses` with a typed `wf.status(…)`. Prior art: Temporal's `setCurrentDetails`.
- A lint rule for workflows: a turn between stages, a variable assigned inside a stage and read after
  it.
- Stages in child workflows.

Not to copy: deterministic replay of whole functions (Temporal histories, Restate journals, DBOS step
numbers), `patched()` branches, code hashing, idempotency TTLs, and GitHub's rerun on the original
commit, the opposite of continuing after a fix. A pause is a stop and then a continue, not a process
kept alive waiting.
