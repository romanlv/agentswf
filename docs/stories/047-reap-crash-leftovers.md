---
id: "047"
title: "A later awf ends what a dead one left running"
summary: "Every awf process that starts things keeps an owner record under ~/.awf/owners, held by a lock while it lives; one sweep, at the start of a command that starts things, on --continue and in awf tick, ends what a dead owner recorded, and tick also reaps an ended or overdue attempt still alive."
type: story
status: draft
priority: P0
epic: long-runs
discovered_in: "cleanup audit, 2026-10-29 (an orphaned bun test under PID 1 for 3.5 days); story 027's live checks in codex's sandbox, 2026-10-07; folds the todos crash-leftovers-reaper, woken-run-bounds and process-liveness"
depends_on: []
---

# A later awf ends what a dead one left running

## Outcome

An awf that dies without its cleanup — `SIGKILL`, an OOM kill, a crash, a `bun test` killed
under it — leaves nothing running for long. The next awf that starts things finds what the dead
one recorded and ends it: harness command groups, sandboxes and their process groups, boxes with
their copied logins, control-plane directories, and the panes of its Herdr workspace. `awf tick`
does the same on a schedule, and also ends an attempt whose process outlived its ending or its
deadline. A woken run gets a deadline when nobody gave it one.

Whether another awf process lives is read one way everywhere, from a lock that process holds, not
from `ps`. So the engine inside `awf run --in srt`, where `ps` is refused, reads it as the host
does.

It matters now: the aim (todo README, 2026-11-02) is a run that parks with no process left, and
cleanup today runs only in the dying process. A dead awf's leftovers are the P0.

## How it works

```text
 awf run / tick / open / test / lab / testWorkflow      (any awf process that starts things)
  ├─ take ~/.awf/owners/{id}.lock   held for life: an exclusive lock only a live process holds
  ├─ write ~/.awf/owners/{id}.json  v1: kind, pid, attempt?, and what it started so far
  │     rewritten whole as it starts and ends each thing; removed at a clean exit
  └─ an attempt it claims names it: attempts/{n}.json "owner": "{id}"

 the sweep                              (at a starting command, on --continue, in awf tick)
  for each record but its own:
  ├─ pid gone, or its lock free?  ──no──▶  live: leave it
  ├─ take its lock                         (another sweeper holding it reads it live: one acts)
  ├─ end each thing it lists, safest first, each step safe to repeat
  │     groups ▸ sandboxes (the provider's own sweep) ▸ boxes ▸ directories ▸ Herdr marks
  └─ remove the record and the lock

 awf tick, besides
  ├─ an owner whose attempt ended over a minute ago and still lives: SIGKILL, then the sweep
  └─ an owner whose attempt is past started + timeout + 5 min: the same
```

**The record** is machine-level, one file per awf process, because most of what a process starts
lives outside any run: `~/.awf/sandboxes`, `~/.awf/boxes`, `/tmp/awf-doors-*`, a harness's group.
Many owners have no attempt at all (`awf open`, `awf test`, the lab). An attempt names its owner,
so a run's state is read from it.

**Liveness** is the lock. A process takes it before it writes its record and holds it until it
exits; the system drops it when the process dies, however it dies. A checker that can take the
lock knows the holder is gone, whatever has become of its pid since. A process whose pid is gone
is dead without asking. Nothing else is read, so there is no `ps` and no `unknown`.

**The sweep** acts only on a record whose owner it has proved dead and whose lock it now holds.
Two sweepers at once cannot both act: the second finds the lock taken and reads the owner live.

The case people ask about first: *can a sweep kill something live?* Only through a group id or a
path a record names. A group is killed only when its leader is gone or is still the process that
started it (below); a path is removed only under awf's own prefixes. Anything the sweep cannot
tell is left, and said.

## Scope

In scope:

- The owner record, version 1, its lock, and its reader and writer; `owner` on an attempt.
- What each owner kind writes: `awf run` (by hand, detached by `awf emit` or `awf tick`, and the
  awf inside a box), `awf tick`, `awf open`, `awf test` and a workflow's tests, the lab.
- One sweep, at the start of every command that writes a record, on `--continue` of any run, and
  in `awf tick`; it replaces `stopCrashed`.
- One reading of liveness for attempts, run locks and `awf open`'s claim, `--here`'s caller
  marks and Herdr workspace marks; `ps` leaves the engine but `groups.ts`'s leader check.
- `awf tick`'s reap of an ended attempt still alive and of one past its deadline; a default
  deadline for a woken attempt.
- What leaves a sandbox's process group (`setsid`), and the conformance cases that prove each
  provider ends it.
- `awf run` refusing, first thing, inside codex's sandbox.

Out of scope:

- Ending an owner that is alive: the lab's `awf run` children run on when the lab dies, as owners
  of their own; a box's inner run finishes before its box is swept (Q2).
- A person's process: `awf open`'s TUI, a kept pane. A sweep never ends one; what it runs in is
  swept after it exits.
- Keeping an agent's session through a crash ([[run-through-sleep]]), and recovering a stopped
  run ([[stopped-run-recovery]]).
- A limit on live runs or agents ([[concurrent-agents]]).
- Containing an agent that hides on purpose (a cleared environment, a double fork into another
  uid): security edge cases wait (todo README, Priorities).

## Context and evidence

What the cleanup audit (2026-10-29) reproduced or counted, checked against the code 2026-11-29:

- Fact: every harness command runs in a session of its own (`harness/src/command.ts`,
  `runProcess`, `detached: true`, so `setsid`). Its group is killed when the command ends, and by a
  `process.on("exit")` hook over the in-memory `running` set, which `SIGKILL` skips. `SIGTERM` and
  `SIGHUP` skip it too in a caller without awf's signal handlers (`cancelOnSignals` in
  `engine/src/operator-cli.ts` serves `awf` alone; `bun test`, the lab and scripts have none). The
  audit found a harness group under PID 1 after each.
- Fact: `stopCrashed` (`engine/src/stop-crashed.ts`) kills only the dead attempt's own group and
  sweeps its Herdr session, and runs only when an event run is continued (`operator-cli.ts`, the
  continue path). Its own comment says a harness's orphaned group isn't reached.
- Fact: srt's `release` and `close` kill the groups named in pid files under the sandbox's
  directory, `pids/{agent}/` (`sandbox/src/srt/index.ts`, `LaunchedGroups` in `groups.ts`), and
  remove its short directories in `/private/tmp/awf-doors-*`. After `SIGKILL` of awf nothing reads
  them; `killAll()` by hand ended srt's `cli.js` and the agent under it.
- Fact: a docker box ends itself at its deadline plus 10 minutes (`EXPIRY_GRACE_SECONDS`), its
  network at the next docker open (`sweepExpired`). A run with no `--timeout` gives a sandbox the
  harness bound, 7 days (`harnessDeadline`, `engine/src/deadlines.ts`), so a crashed run's box
  lives a week.
- Fact: the result control plane makes `{CONTROL_PLANE_ROOT}/awf-doors-*` and only `close()`
  removes it (`engine/src/control-plane.ts`); the audit counted 267 in `/tmp` on one machine.
  `awf open` makes `awf-open-*`, a workflow's tests `awf-test-*`, the lab `awf-lab-*`.
- Fact: `awf test` spawns `bun test` as a plain child, not detached, and kills it at its own exit
  (`engine/src/test-command.ts`); a `SIGKILL` leaves it, and what the tests started.
- Fact: `awf run --in` makes `~/.awf/boxes/{uuid}` (a home holding copied logins) and
  `/private/tmp/awf-box-*`, removed by `finish()` once the box exits (`engine/src/run-in.ts`). The
  box is the outer awf's child, not detached, so the run inside outlives an outer `SIGKILL`. The
  inner awf's `HOME` is the box's home, which goes with the box; each continue of a boxed run is a
  new box.
- Fact: even a clean release misses a process that calls `setsid`. The audit ran "fork and exit;
  setsid; exec sleep" in an srt sandbox; after `release()` and `close()` the `sleep` ran on under
  PID 1. Orphaned codex app-server daemons were found on the same machine. The conformance suite's
  `pgrep` checks use only a `sleep &` that stays in the group.
- Fact: liveness is pid plus `ps -o lstart=` in four records, and `unknown` (no `ps`) reads four
  ways: not alive in `sameProcess` (`runs.ts`), alive in `gone` (`run-lock.ts`), running and
  unchecked in `statusOf` (`run-state.ts`), unknown in the workspace marks' `liveness`. In
  `awf run --in srt` every check of another process is `unknown`, so a continue there claims beside
  a live attempt, and a lock a killed holder left is waited on 120 s and refused.
- Fact: a woken attempt is `awf run --continue` started detached by `wake.ts`, with no
  `--timeout`, so no deadline; a body that blocks the event loop never fires its own timers, and
  `awf tick` answers a live run with `nudgeLive: false` and leaves it. `previousGone` stops a live
  previous attempt after five minutes, but only when a new attempt is claimed.
- Measured: `experiments/liveness/` (2026-10-07, macOS 26 and Linux in `oven/bun:1`; sqlite on
  macOS 2026-11-29). A Unix socket reads a `SIGSTOP`ped holder as dead after 128 checks on macOS
  (`kern.ipc.somaxconn`), and a refused connect cannot tell a reused pid from a stopped one. A lock
  reads every case right: `flock` through `bun:ffi` on both systems, and an exclusive `bun:sqlite`
  transaction on macOS, 0.031 ms a check, with no `bun:ffi`.
- Constraint: [`run-record.md`](../design/run-record.md) ("attempts/: claims and endings") says an
  attempt is live by `pid` and `processStart`, and that this record of an attempt's processes
  belongs in the attempt file. This story keeps the attempt as the run's say on its process, by
  naming its owner, and moves the list of what was started to the machine: a change to that page
  (task 9).
- Constraint: foundation §10, "crash recovery": built when "the record each owner writes as it
  launches is designed". This story is that design.
- Constraint: boundary 4: `sandbox` imports contract only; boundary 5: the lab imports contract
  only. The record's type is contract's, pure; each writer does its own I/O.
- Constraint: ADR 0015: a project's runs run on its own engine, so engines of several versions
  read one `~/.awf/owners`.

## Code map

- `packages/contract/src/records.ts` — `OwnerRecord` (new, v1) and a pure check;
  `ClaimedAttempt` gains `owner`, loses `processStart`.
- `packages/engine/src/owners.ts` (new) — take the lock, write and rewrite the record, read all,
  `isOwnerLive`, `sweep`. `machine.ts` — `owners`.
- `packages/engine/src/runs.ts` — `isLive`, `sameProcess`, `processStart`, `probeProcess`,
  `claimAttempt`, `previousGone`; `run-state.ts` — `statusOf`; `run-lock.ts` — `Holder`, `gone`;
  `here.ts` — `claimCaller`; `herdr-workspace-marks.ts` — `WorkspaceMark` (to v3), `liveness`;
  `herdr-run-session.ts` — the mark sweep, without starting a server; `wake.ts` — the launch's
  default `--timeout`; `tick-command.ts` — the sweep and reap; `stop-crashed.ts` — removed.
- `packages/engine/src/control-plane.ts`, `run-in.ts`, `open-command.ts`, `test-command.ts`,
  `workflow-testing/run-test.ts` — record what each makes.
- `packages/harness/src/command.ts` — `runProcess` reports each group it starts and ends to a
  listener the composition root sets (`operator-runtime.ts`).
- `packages/sandbox/src/seam.ts` — an opened sandbox's `left`, and the provider's `sweep(left)`;
  `srt/index.ts`, `docker/index.ts`, `groups.ts` (keeps its `ps`); `testing/conformance.ts`.
- `packages/lab/src/shared/` — the lab's own record writer.
- Checked, no change: `jsonl.ts`, `run.jsonl`'s lines, `out.json`.

## Proposed design

### The owner record

`~/.awf/owners/{id}.json`, beside `{id}.lock`. `{id}` is a time and random hex, as a run id is.

```json
{
  "v": 1,
  "id": "20261129T101500Z-3f9a2c41",
  "kind": "run",
  "pid": 41237,
  "started": "2026-11-29T10:15:00.412Z",
  "lock": { "inode": 88123456 },
  "attempt": { "run": "{project}/.awf/runs/review/r-1a2b", "n": 3 },
  "groups": [
    { "pgid": 41301, "at": "2026-11-29T10:15:04.120Z", "command": "claude" }
  ],
  "sandboxes": [
    { "provider": "srt", "left": { "directory": "{home}/.awf/sandboxes/review/r-1a2b/9c1e…" } },
    { "provider": "docker", "left": { "sandbox": "awf-5d1e2f3a4b5c" } }
  ],
  "boxes": [
    {
      "directory": "{home}/.awf/boxes/0b7e…",
      "controlRoot": "/private/tmp/awf-box-Xy12Zw",
      "pgid": 41250,
      "logins": [{ "file": "{home}/.codex/auth.json", "copied": "sha256:9f2c…" }]
    }
  ],
  "directories": ["/tmp/awf-doors-Qw34Er"],
  "herdr": ["awf"]
}
```

- `v` is the format's version. A reader meeting a `v` it does not know, or a record it cannot
  parse, leaves it and says so once; an older engine never sweeps a newer one's record.
- `lock` is the inode of `{id}.lock` as its owner took it (below, Failure modes).
- `kind` is `run`, `tick`, `open`, `test`, `workflow-test` or `lab`: for what a person reads, and
  for the tick's reap, which acts on `run` alone. `attempt` is present once the run claims one.
  The awf inside a box adds `box`, the box's directory, which its outer owner's record lists.
- `groups` are process groups the owner leads by `setsid`, each with when it started. `left` is
  what the provider returned at open, its own to read: the record stores it and never looks inside.
  `logins` hold a digest of each login copied into a box, so the sweep can apply `writeBack`'s
  rule. `herdr` names the sessions the owner marked a workspace or pane in.
- The record is written whole, to a temporary file then renamed, each time an entry is added or
  removed: an entry before the thing exists where its name is known first (a directory made with a
  chosen name), else right after (a group's pid). At a clean exit the owner removes it, then the
  lock. A record lists only what is still running or still on disk.

### Liveness

- `isOwnerLive(record)`: `kill(pid, 0)` finds no process: dead. Else try the lock without waiting:
  taken by another process: live; taken by this checker: dead.
- The lock is held from before the first write of the record to exit. A process never checks its
  own record, and never opens its own lock file a second time (a POSIX lock is the process's, and
  any close of the file drops it).
- Every record that names a holding process names an owner instead of `pid` and `processStart`:
  an attempt (`owner`, `pid` kept for people), a run's lock and `{id}.open` (`Holder`), a caller
  mark, a workspace mark (v3). Each reads it with `isOwnerLive`. `ps` leaves `runs.ts`,
  `run-lock.ts`, `here.ts` and the marks; `processStart` and `probeProcess` go.
- An owner whose record and lock are both gone is dead: an owner removes both at a clean exit,
  and a sweep after it has ended what it left.
- Two values, live and dead. A lock file that cannot be opened (a sandbox denying it, a broken
  file system) reads live: what waits on it waits, and is said.

### What each owner writes

| Owner | Writes, besides itself |
| --- | --- |
| `awf run`, by hand or detached | its control-plane directory, harness groups, sandboxes, boxes, Herdr sessions; `attempt` once claimed |
| the awf inside a box | the same, with `box`, in the operator's `~/.awf/owners`, which the box lets it write: its own home goes with the box, and a later box continuing the run must see it |
| `awf tick` | nothing more: its record lets the run locks it takes name it |
| `awf open` | its doors directory, the sandbox it reopened; never the TUI |
| `awf test` | `bun test`'s group |
| a workflow's tests | `awf-test-*` directories (fakes start no processes) |
| the lab | its `awf-lab-*` directories; its `awf run` children are owners of their own |

### The sweep

Run before anything starts, by every command that writes a record; on `--continue`, for the
previous attempt's owner first, waiting for it as `previousGone` does; and by `awf tick`. Bounded:
past 10 s it stops and leaves the rest for the next.

For each record but its own whose owner reads dead, it takes the lock, reads the record again, and
ends, in this order, each step safe to repeat:

1. **Groups.** `kill(-pgid, 0)` finds none: forget it. The leader `pgid` is gone: the group is
   the dead owner's leftovers, since a live group's id is never handed out again; `SIGTERM`, then
   `SIGKILL` after 500 ms. The leader lives and started after `at` plus a second (`ps`, as
   `groups.ts` asks): another process took the id; forget it. `ps` cannot answer (in a box): leave
   it and say so.
2. **Sandboxes.** The provider's `sweep(left)`: srt kills each group its pid files name, by
   `LaunchedGroups`' rule, and removes its directories and short ones; docker removes the
   containers and network labelled `awf.sandbox={id}` now, not at expiry.
3. **Boxes.** The owners whose `box` is this one first: a live one leaves the box, and its entry
   stays in the record. Else the sweep runs on them, kills the box's group, writes each
   login back when the operator's file still has the digest copied, and removes both directories.
4. **Directories.** Removed only when the path is under one of awf's own: `{CONTROL_PLANE_ROOT}`
   or `/private/tmp` with an `awf-` prefix, `~/.awf/sandboxes`, `~/.awf/boxes`. Anything else is
   refused and said: a record is data.
5. **Herdr.** For each session named, the workspace-mark sweep runs if its server is running; a
   server that is down has no panes to close, and the sweep never starts one. Kept panes stay,
   as now.

Then it removes the record and the lock. A sweeper that dies part way releases the lock, and the
next one resumes. While a sweeper holds a dead owner's lock, that owner reads live: a wake in the
same instant passes over its run, and the next tick takes it.

The attempt files are left alone. A dead owner's attempt reads `interrupted`, as today, and the
next claim records it so.

### Herdr panes

Today a run's workspace mark (`~/.awf/herdr/sessions/{session}/workspaces/`) names its pid and
start, and `ensureRunSession` closes dead runs' workspaces and panes whenever a run next needs the
session; `stopCrashed` calls it on an event run's continue. That mechanism stays its own record: a
mark outlives its owner on purpose while it names a kept pane, and an owner record goes once its
leftovers are gone. The mark names the owner (v3), so it reads liveness the one way, and a dead
owner's sweep runs it at once rather than at the next pane.

### The tick's reap and a woken attempt's deadline

`awf tick`, after the sweep, reads every `run` record whose owner is live:

- its attempt has `ended` over a minute ago: the process has nothing left to do (it exits 2 s
  after its command returns, `EXIT_GRACE_MS`);
- or its attempt has `flags.timeout`, and `started` plus that plus 5 minutes has passed: its own
  timers did not fire, or its close did not finish.

Either gets `SIGKILL`, as a launcher that gives up does: a `SIGTERM` is a cancel to `awf run`,
which ends an event run for good. The owner is then dead, the same tick sweeps what it left, and
its attempt reads `interrupted`, which the next wake continues and `stuck` counts. The pid is safe
to signal: the owner's lock is held, so the process that holds it is the one recorded.

A woken attempt gets a deadline by its launch: `wake.ts` adds `--timeout {default}` when the run
has no other, so the attempt records it in `flags.timeout` like any other, its own timers end it,
and the tick reads it there. No record changes for it. The default is the owner's to set (Q5); it
then becomes a key of [[025-operator-config]].

### What leaves a sandbox's process group

Two ways: deny `setsid` in srt's profile, or find what escaped by a marker it does not shed.
Proposed: the marker. Each sandboxed command's environment carries `AWF_SANDBOX={id}`; at
release, close and sweep, the provider lists the operator's processes whose environment holds its
id (`ps -E` on macOS, `/proc/{pid}/environ` on Linux) and kills them. Docker needs none: `rm -f`
ends everything in the box. Denying `setsid` is rejected unless M2 shows seatbelt can and codex's
app-server works without it; it would also break an agent's own legitimate daemon. A process that
clears its environment escapes the marker: that is containment against intent, which waits.

### Failure modes

- **A sweep kills something live** — the worst. Prevented by: a dead owner proved by its lock or
  its missing pid, never by a pid's start time; the lock held for the whole sweep; group ids
  checked against reuse, `unknown` left; paths only under awf's prefixes; a record of an unknown
  version left; its own record never swept; a person's process never listed.
- **A lock file is removed while its owner lives** (someone clears `~/.awf/owners`): a checker
  would open a new file and take it. The record names the lock's inode, and a lock at the path
  with another inode reads live; such an owner is swept only once its pid is gone.
- **Two sweepers**: one holds the lock; the other reads live and moves on.
- **A crash between making a thing and recording it**: that one thing leaks. Names known first
  are recorded first, which leaves only a group's first instant.
- **A slow sweep at start**: bounded at 10 s; each check costs about 0.03 ms.
- **A file system without POSIX locks** (some network homes): M1 checks; the lock reads live
  there, so nothing is swept, and awf says so once.
- **A record left by an awf from before this story**: none exist; an attempt without `owner`
  reads as Q3 says.

Alternatives rejected:

- **The attempt file as the only record** — owners without an attempt, and things outside any
  run, have nowhere to go; `awf tick --all` reads only projects with event runs.
- **A socket per process** (the process-liveness todo's first proposal) — a stopped holder reads
  dead after 128 checks on macOS, a refused connect cannot tell a reused pid, a box's socket path
  is one more door srt must let through, and it does not serialise two sweepers.
- **`flock` through `bun:ffi`** — as exact, but on an API Bun calls experimental, and absent on
  Node ([[node-runtime]]); kept if `bun:sqlite` fails M1.
- **Signal handlers in the harness** for callers with none — they would race awf's graceful
  cancel, and do nothing for `SIGKILL`.
- **Sweeping `/tmp/awf-*` by age, with no record** — cannot tell a live run's directory from a
  dead one's.

## Tasks at a glance

- [ ] 1. The owner record and its lock; `awf run` records its directories; the sweep removes a
  dead owner's.
- [ ] 2. Harness groups and `awf test`'s `bun test`, recorded and swept.
- [ ] 3. Sandboxes and boxes: the provider's `sweep(left)`, srt, docker, a box's own owners and
  logins.
- [ ] 4. One reading of liveness: attempts, locks, caller and workspace marks name owners;
  `--continue` sweeps; `stopCrashed` and `ps` leave the engine.
- [ ] 5. Every owner kind: `awf tick`, `awf open`, a workflow's tests, the lab.
- [ ] 6. `awf tick` reaps an ended or overdue attempt; a woken attempt gets a deadline.
- [ ] 7. What leaves a sandbox's group: the marker, and the conformance cases.
- [ ] 8. `awf run` refuses inside codex's sandbox (independent).
- [ ] 9. Docs: `run-record.md`, foundation §10, the ADR, status, CHANGELOG.

## Open questions

### 1. The record and its lock

- **Q1.** The lock as `bun:sqlite`'s exclusive transaction (proposed), `flock` through `bun:ffi`,
  or the socket? Recommended: sqlite. It is exact in every measured case, built into Bun and Node,
  serialises sweepers for free, and has no path limit. Its catch, a POSIX lock dropped by any
  close in the holding process, is kept by one rule (never open your own lock twice).

### 3. Boxes

- **Q2.** A box whose outer awf died while the run inside lives: let it finish, then sweep it
  (proposed), or end it at once? Recommended: let it finish. The run is the operator's and live;
  ending it is the outcome this story exists to prevent. Its logins are written back by digest
  when the sweep comes.

### 4. Older records

- **Q3.** An unended attempt, lock or mark without `owner`, from an awf before this one: read it
  without `ps`, dead once its pid is gone and live while one holds it? Recommended: yes, with no
  `ps` fallback (beta, no shims). The cost is a run whose pid was reused stays "running" until that
  process exits.

### 5. The lab

- **Q4.** The lab writes its own record with a second writer (boundary 5 keeps it off the
  engine's), for what is only `awf-lab-*` directories? Recommended: yes, as decided, with the
  format and its check in contract so both writers are held to one type; the alternative is the
  lab clearing its own directories at its next start, with no record.

### 6. The tick's reap and deadline

- **Q5.** The default deadline for a woken attempt. Recommended: one day. A deadline that cuts
  honest work redoes a stage; one that is too long costs a wedged process and what it holds for
  that long. A day bounds the harm to a day, is far past keepAlive's hour window (ADR 0012), and a
  run wedged three times in a row becomes `stuck` and is woken no more.
- **Q6.** Does it apply to a run typed by hand with no `--timeout`? Recommended: no. A woken
  attempt has nobody watching; a person at `awf run` does, and "no deadline unless `--timeout`"
  stays what a typed run means.

### 7. What leaves a sandbox's group

- **Q7.** The marker (proposed) or denying `setsid`? Recommended: the marker, unless M2 shows srt
  can deny `setsid` and the harnesses run without it.

## To measure

- **M1.** The `bun:sqlite` lock in `oven/bun:1` (Linux), across an srt box (the awf inside
  writing and locking in the operator's `~/.awf/owners`, the host checking it, and the reverse),
  and on a home on a network file system.
- **M2.** Whether srt's profile can deny `setsid` on macOS, and whether claude and codex (its
  app-server) still run with it denied.
- **M3.** Whether `AWF_SANDBOX` survives into codex's app-server daemon, and `ps -E` reads it for
  the operator's own processes; it cannot from inside a box, so the host sweeps.
- **M4.** The counted damage, before and after, on fakes: `SIGKILL` an `awf run` mid headless turn,
  mid srt turn and mid `--in srt`; count `/tmp/awf-doors-*`, `/private/tmp/awf-box-*`,
  `~/.awf/boxes` entries and groups under PID 1. After the next `awf run` starts: none.
- **M5.** A sweep's cost at start with 1,000 records, most live.
- **M6.** `awf run` in codex's sandbox with task 8's refusal: codex asks to escalate, and the run
  then passes, with no `EPERM`.

## Task details

Every task runs the template's five steps (plan, implement, review by two subagents, resolve,
verify) before the next begins.

### 1. The owner record and its lock

Work: `OwnerRecord` v1 and its check in contract; `owners.ts`: lock, write, read, `isOwnerLive`,
and the sweep with its directory step; `awf run` records its control-plane directory and a box's
two; every command that writes a record sweeps first.

Done when: an `awf run` of a fake workflow `SIGKILL`ed mid-run leaves a record, and the next `awf
run` removes its `/tmp/awf-doors-*` and the record; a `SIGSTOP`ped owner reads live under 400
checks; a record naming `/` or `~/x` is refused; an unknown `v` and a torn record are left and
said; two sweeps started together act once.

### 2. Harness groups

Work: `runProcess` reports each group to a listener `operator-runtime.ts` sets; the record lists
it; the sweep's group step with its reuse check; `awf test` runs `bun test` detached and records
its group.

Done when: a fake harness command running `sleep 600`, its awf `SIGKILL`ed, is ended by the next
awf's start; a record naming the pgid of an unrelated group started after `at` leaves it; inside
a box, a group `ps` cannot check is left and said; an `awf test` `SIGKILL`ed leaves no `bun test`.

### 3. Sandboxes and boxes

Work: `left` on an opened sandbox and `sweep(left)` on the provider, in the seam and the
conformance suite; srt from its pid files; docker by label; a box's own owners, its group, its
logins by digest.

Done when: srt and docker local tests (`*.local.test.ts`, `sh` standing in for an agent, no
model) kill the owner mid-turn and the sweep ends every process and removes every directory;
`box.local.test.ts`, the outer awf `SIGKILL`ed: the box is left while the run inside lives, and
swept after, the operator's login file written back only when its digest is unchanged.

### 4. One reading of liveness

Work: `owner` on attempts, `Holder`, caller marks, workspace marks v3; every reader through
`isOwnerLive`; `--continue` sweeps the previous owner; `stopCrashed`, `processStart`,
`probeProcess` and `sameStart` removed; the mark sweep never starts Herdr.

Done when: the four readers agree in tests with a fake lock: live, dead, pid gone; in a box with
`ps` refused, a continue waits for a live attempt and takes over a dead holder's lock at once; an
older attempt reads as Q3 decides.

### 5. Every owner kind

Work: records for `awf tick`, `awf open` (its doors and reopened sandbox, never the TUI), a
workflow's tests, the lab's writer.

Done when: each kind, `SIGKILL`ed, leaves nothing after the next sweep, and `awf open`'s
sandbox stays while its TUI lives.

### 6. The tick's reap and a woken attempt's deadline

Work: the reap in `tick-command.ts`; `wake.ts`'s default `--timeout`.

Done when: an attempt that ended and whose fake body keeps a timer forever is ended by `awf tick`
a minute after; a woken attempt whose body spins (`while (true) {}`) is ended by the first tick
past its deadline plus 5 minutes, reads `interrupted`, and is continued by the next wake; a run
typed by hand gets no deadline (if Q6 holds).

### 7. What leaves a sandbox's group

Work: `AWF_SANDBOX` in each sandboxed command's environment; the provider's marker kill at
release, close and sweep; conformance cases for every provider: a parent killed mid-turn,
`setsid`, and a double fork.

Done when: the srt local test's "fork and exit; setsid; exec sleep" leaves no `sleep` after
release, and after a sweep of a `SIGKILL`ed owner.

### 8. `awf run` refuses inside codex's sandbox

Work: with `CODEX_SANDBOX=seatbelt` set, `awf run` says, before anything else, that it starts
processes and reaches Herdr, so it runs outside the sandbox.

Done when: a command test sees the refusal and its exit code; M6.

### 9. Docs

Work: [`run-record.md`](../design/run-record.md): the attempts paragraph (`owner`, not `pid` and
`processStart`), its sentence that the process record belongs in the attempt file, and its
mention of a kill mid-close; [`runs-and-stages.md`](../design/runs-and-stages.md)'s crash
paragraph; foundation §10's "crash recovery" row; an ADR for the machine-level record and the
lock, if the owner wants one; `docs/status.md`'s P0 and known gaps; CHANGELOG;
`site/guide/durability.md`, on what a crash leaves and when a later awf ends it.

Done when: every link resolves and no doc says `processStart`.

## Verification

Automated:

- [ ] Each task's focused tests, above.
- [ ] `bun test`, `bunx tsc --noEmit`, `bun run scripts/check-boundaries.ts`, `bun run check`.
- [ ] The srt and docker local tests and `box.local.test.ts` (free, no model).

Manual or live evaluation (cheap models, cents):

- [ ] One claude haiku headless turn, its `awf run` `SIGKILL`ed mid-turn: after the next `awf run`
  starts, `pgrep` finds no claude of that run.
- [ ] One codex turn in srt whose app-server daemon `setsid`s: after release, none is left.
- [ ] M4 on a real run, `--in srt`, with one claude turn.

## Review record

None yet.

## Readiness

- [ ] Outcome and boundaries are concrete.
- [x] Relevant implementation, callers, and tests are mapped.
- [ ] Evidence and research support the proposed design. (M1, M2, M3.)
- [ ] Expensive interface, record-format, and stage-gate decisions are settled. (The record, Q1,
  Q3; the seam's `sweep`.)
- [x] Tasks are ordered, coherent, and independently verifiable.
- [ ] Open questions are resolved or explicitly moved out of scope.

## Implementation notes

## Human review

- [ ] Every task is complete and story-level verification passes.
- [ ] Set the story status to `awaiting-human-review` and present the outcome, architecture
  decisions, task-level subagent findings and dispositions, exact verification results, deviations,
  and remaining risks.
- [ ] Record the human's explicit approval or requested changes here.
- [ ] If changes are requested, return to the affected task and repeat its review and verification.
- [ ] Only after explicit approval, mark the story `done` and update `Stories at a glance`.
