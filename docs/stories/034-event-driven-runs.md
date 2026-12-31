---
id: "034"
title: "An event starts a run, and wakes it while it runs"
type: story
status: done
---

# An event starts a run, and wakes it while it runs

A workflow declares the events it takes. `awf emit` starts the run its sender names or lands in that
run's mailbox, the code takes events at a wait, and between events the run parks with no process
left. Before it, a running workflow was reached only through an agent's turn or by polling files.

For users: [`site/guide/events.md`](../../site/guide/events.md) and
[`site/guide/hosting-events.md`](../../site/guide/hosting-events.md). The style was chosen by
comparing four against eight automations ([`workflow-styles.md`](../research/workflow-styles.md)).
Sessions kept across attempts: [ADR 0012](../adr/0012-a-kept-session-and-its-window.md).

Later stories changed parts of it:

- [[037-workflow-timers|037]] replaced a wait's `until` with timers.
- [[039-one-way-author-api|039]] removed `take: "oldest"` and `to: "code"`, and named awf's events by
  key.
- [[041-run-record-layout|041]] moved the mailbox into `in.jsonl` and `run.jsonl`.
- `awf emit {run} {key}:reply` is how a chat host now delivers a reply.

## Decisions

- **Q1. A wait takes every waiting event**, in arrival order. The next call acknowledges the last
  batch; after a crash the unfinished batch comes back once.
- **Q2. The engine writes a started turn's end as an event.** A library over agents and emit would
  lose it at a reboot mid-turn.
- **Q3. The sender names its target workflow.** That is what lets an event be checked statically.
  There is no registry and no routing by event name.
- **Q4. A run started by an event is detached**, in a session of its own, with no terminal. It has no
  pane of its own: closing the pane or restarting Herdr would crash it, and `awf logs -f` shows as
  much.
- **Q5. A lock per run**, so two events at once start one run. An event is appended before the
  running process is told of it, or one sent as the run parks would be lost.
- **Q6. A turn cut by a reboot ends as failed and isn't started again.** The code decides on a retry.
- **Q7. A run that may reopen doesn't `return`.** It records the close in its files and parks.
  `return` ends it for good.
- **Q8. `awf tick` wakes its own project's runs**, and `--all` every project's (changed 2026-10-26,
  task 12). A tick that reached every project let a test in a scratch folder wake real runs, and one
  folder gone failed every tick on the machine.
- **Q9. A wake doesn't replay the loop.** State lives in files or a stage, never in a variable (or in `wf.state`, [ADR 0019](../adr/0019-the-engine-keeps-a-workflows-state.md)). The
  first draft replayed each wait by its recorded events, with a name per round. Plain code in the old
  rounds then read today's files, so it would start real turns about weeks-old events, and the record
  grew every round.
- **Q10. Event ids and stage names are lowercase**, since records are files on a case-insensitive
  disk. Run ids keep their case, as a ticket's key has it.
- **Q11. The definition carries `file: import.meta.path`.** Finding the file among loaded modules
  would be magic with a fallback. It is now required only with `starts`.
- **Q12. In a run with events a stage's record is reused whatever `meta.version` recorded it**, as
  long as its value fits the schema. A case parked for weeks meets every code change.
- **Q13. Three failed or crashed attempts in a row make a run `stuck`**, reset by a parked ending.
  Events are then only appended, and a person continues it. Without a limit, every event and every
  tick would fail a buggy run again.
- **Q14. A returned run's id can't be started again.** No workflow needed it.
- **Q15. A run lives in its target file's project, whoever sends**: the nearest folder above the
  file that holds `.awf/`, else the file's own. Otherwise two senders in different folders would
  start two runs for one case.
  - The attempt gets a short list of the waker's environment and the `PATH` recorded at its first
    start (`attemptEnvironment`, `wake.ts`). Everything else goes in the project's `.env`, read again
    at every start, so a rotated token reaches a run parked for weeks and no secret is recorded.
  - A file directly in the home folder is refused, as `~/.awf` is awf's own.
- **Q17. After a crash, agents open on new sessions** (task 6). Two writers corrupt a session.
- **Q18. A reply for the code goes through the same append and `wake` as any event**, not the run's
  socket, so it continues a parked run.
- **Q19. Every event that can wake a run is declared in `events`** (2026-10-27), awf's own as
  `{key}:reply` and `{key}:ended`, and each is checked when it is sent. Reading the definition, the
  owner couldn't tell that a reply starts an attempt. Built as task 13 in story 039, without the
  `*:reply` and `*:ended` wildcards planned here.
- **Stages by content (task 2).** In a run with events a stage is named by its one effect, such as
  `close-{event id}`, and a succeeded one is reused wherever its name is entered. An effect wanted
  again needs what makes it new in its name.
- **One policy, `wake`, decides what an accepted event does to a run.** An emit's outcome says only
  whether the run has the event, so a limit on live runs can be added in `wake` without changing a
  published type.
- **Task 10: the sender names the run's id.** `key` and a routing function `id(e)` were built and
  removed: every sender already knew the run. A routing function can come back for senders that can't
  name one, such as webhooks. `--id` is always the run's id, and `--event-id` the occurrence's.
- **Task 11: one `defineWorkflow`, `events` optional.** A second function existed for typing alone.
  A run an event starts gets what `prepare` makes of no argv.

Rejected styles:

- A live script with state in closures and strict replay: a code fix stops weeks-old runs as
  diverged.
- A handler per event kind: a sequence spreads over handlers and a hand-kept phase.
- The Restate SDK: four processes, re-registering after each change, and a failing step that pauses
  the key.

## Measured

- **M1. A pane claude opened by a detached run uses the claude.ai login** (2026-10-25): no login
  prompt, and awf recorded `billing: "subscription"`, its label, not a bill. Started with
  `nohup … &` instead, the run was cancelled when its tab closed: a detached run needs `setsid`, or
  Bun's `spawn` with `detached: true`.
- **Task 5** (live): codex headless and claude in a pane each parked, were continued by the next
  event on the same native session, and recalled a word from the first turn without their
  instructions being sent again.
- **Task 6** (2026-10-26): with the killed attempt's process group stopped and its panes swept,
  codex still refused to resume the session it was writing: "thread … already has an active writer".

## Left out

- A harness process orphaned by a crash is not stopped, as it runs in a session of its own:
  [[047-reap-crash-leftovers]].
- Not run: task 9's live Datadog case.
- A limit on live runs: a tick that changes twenty cases starts twenty runs.
- Compacting a run's record: every wake reads it whole.
- A post made again after a crash may reach a chat host twice, as its id is new in each attempt.
