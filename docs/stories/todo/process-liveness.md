---
title: Tell a live awf process from a dead one without ps
type: story
status: todo
priority: P2
epic: long-runs
discovered_in: "story 027's live checks, codex's sandbox (2026-10-07)"
depends_on: []
---

# Tell a live awf process from a dead one without ps

Each awf process listens on a Unix socket of its own while it lives, and a record names that
socket; another awf asks whether the process lives by connecting to it, not by `ps`.

Why it matters: four records say which awf process holds something, and each is judged live
from a pid and the start time `ps -o lstart=` gives (checked against the code 2026-11-29):

| Record | Where | What a wrong answer costs |
| --- | --- | --- |
| an attempt (`ClaimedAttempt.pid` and `processStart`, `isLive` in `engine/src/runs.ts`) | `.awf/runs/{workflow}/{id}/attempts/{n}.json` | `--continue` runs beside a live attempt, or is refused after a dead one |
| a run's lock and `awf open --no-fork`'s claim (`Holder`, `engine/src/run-lock.ts`) | `.awf/runs/{workflow}/{id}.lock`, `{id}.open` | two writers append to `in.jsonl`, or a dead holder's lock is waited on for 120 s and refused |
| a run's workspace mark, version 2 (`engine/src/herdr-workspace-marks.ts`) | `~/.awf/herdr/sessions/{session}/workspaces/{pid}-{random}.json` | a live run's panes closed, or a dead run's never |
| `--here`'s caller mark (`claimCaller`, `engine/src/here.ts`) | `~/.awf/callers/{pane}.json` | two runs drive one session, or none can |

A pid alone is reused, so the start time tells the process apart, and that needs a second
program, whose start time is read to the second, with a second's tolerance. Where `ps` can't
run, the answer is `unknown`. In codex's sandbox `ps` is setuid root, which the sandbox does
not start, and `awf run` ended at once with `awf: EPERM: operation not permitted, posix_spawn
'ps'` (2026-10-07). Since then `processStart` answers for its own process without `ps`, from
`process.uptime()`, so a claim no longer fails there; a check of any other process still does.

That matters more now: `awf run --in srt` (story 046) runs the engine itself inside srt, which
refuses `ps` as codex's sandbox does. Every check the engine makes of another process there
reads `unknown`, and the readings of `unknown` disagree:

- `sameProcess` (`runs.ts`, ~392) reads it as **not alive**. So `isLive`, `previousGone`,
  `wake`'s check of the attempt before, and `claimCaller` take a live process for a dead one: a
  continue claims beside a live attempt and does not wait for it.
- `gone` (`run-lock.ts`, ~143) reads it as **alive**, so a lock a killed holder left is never
  taken over, and every claim of it waits 120 s and fails.
- `statusOf` (`run-state.ts`, ~178) reads it as **running, unchecked**.
- `liveness` (`herdr-workspace-marks.ts`) reads it as **unknown** when the pid exists, and no
  panes close.

## Measured (2026-10-07)

`experiments/liveness/{probe,flock,timing}.ts`, on macOS 26 (arm64, bun 1.4.0) and in
`oven/bun:1` (Linux arm64, bun 1.4.2):

| Case | Socket, macOS | Socket, Linux | `flock`, both |
| --- | --- | --- | --- |
| holder alive | live | live | live |
| holder `SIGKILL`ed | dead, `ECONNREFUSED`; the file stays | same | dead |
| holder `SIGSTOP`ped | live | live | live |
| stopped, 400 checks never accepted | **dead at check 128** | live | live |
| holder killed, a child it started alive | dead | dead | dead |
| socket file removed, holder alive | dead, `ENOENT` | same | (the same, for a lock file) |
| listener `unref`'d, nothing else to do | the process exits | same | — |

- A stopped holder accepts nothing, and on macOS a check's connection waits in its queue even
  once the checker has closed it. `kern.ipc.somaxconn` is 128, so the 129th check is refused,
  which is how a dead one reads.
- `flock` has no queue, but Bun reaches it only through `bun:ffi`, which Bun's docs call
  "experimental with known bugs and limitations" (1.4.0), and which Node lacks
  ([[node-runtime]]). A socket uses `Bun.listen`, as the control plane does, and `node:net`.
- macOS's daily `tmp_cleaner` removes only regular files and empty directories from `/tmp`, so
  not a socket; Linux's `systemd-tmpfiles` ages `/tmp` by time, any type.
- A check takes 0.009 ms against a live socket (p99 0.018 ms on macOS, 0.045 ms on Linux) and
  0.2–0.6 ms against a missing one (`timing.ts`), so checking every mark costs nothing.
- Inside codex's sandbox (`workspace-write`, the default) `flock` works and `ps` does not, and
  `herdr` is refused too (`Operation not permitted`): no liveness check makes `awf run` work there.

Added 2026-11-29, macOS 26 (arm64, bun 1.4.0): `experiments/liveness/sqlite.ts`, a lock held as
an exclusive `bun:sqlite` transaction the holder keeps open, reads every case right with no
`bun:ffi`: alive live, `SIGKILL`ed dead, stopped under 400 checks live throughout, holder killed
with its child alive dead, the same checker asking twice live both times; one check 0.031 ms.
Not yet run on Linux. `flock.ts` read the same that day.

## Proposed

1. **Refuse inside codex's sandbox, first.** Codex sets `CODEX_SANDBOX=seatbelt` and
   `CODEX_SANDBOX_NETWORK_DISABLED=1` in its sandbox. `awf run` there says, before anything
   else, that it starts processes and reaches Herdr, so it runs outside the sandbox; codex then
   asks to run it unsandboxed, as it did after the `ps` error. Independent of the rest. (S)
2. **One socket per awf process**, `~/.awf/live/{random}.sock`, opened at start, `unref`'d, and
   recorded in place of `processStart`: `{ pid, socket }`, the pid kept for what a person reads.
   Past a socket path's limit (104 bytes on macOS) it goes under `/tmp`, as the agents' sockets do.
   A box from `awf run --in` lets the engine inside reach the operator's `~/.awf/live`.
3. **A check connects**, and closes at once. Connected: live. `ENOENT` or `ECONNREFUSED`, and
   `kill(pid, 0)` finds no process: dead. Refused while a process holds the pid: a stopped run
   with a full queue, or its pid reused, which no socket tells apart; each record says which it
   takes (Q2).
4. **Sweep.** A check that finds a socket dead removes its file; a socket's own process removes
   it at a clean exit.
5. **Versions.** Workspace marks go to version 3. An attempt record has no version: it gains the
   socket beside `pid`, and one without it is judged as today, by `ps`, until those records are
   gone (Q3).

`packages/sandbox/src/groups.ts` keeps its `ps`: it asks whether a pid is still a dead group's
leader before killing the group, which no socket of awf's answers.

## Open questions

- **Q1.** Socket, as proposed, or a lock on a file beside each record — `flock` through
  `bun:ffi`, or `bun:sqlite`'s, which measured exact on macOS with no `bun:ffi`?
- **Q2.** Refused while the pid lives: a workspace mark reads it `unknown`, as today, so no panes
  close. An attempt reads it dead, since 128 checks of one run while its attempt is stopped is
  out of reach, and a reused pid would otherwise refuse `--continue` for good?
- **Q3.** Keep `ps` for an older record, or read one as dead once its pid is gone and `unknown`
  while it is not?

## To measure

- **M1.** `awf run` in codex's sandbox, with the refusal: codex asks to escalate, and the run then
  passes, with no `EPERM` in its output.
- **M2.** `sqlite.ts` and `probe.ts` in `oven/bun:1`, and from inside an `awf run --in srt` box
  against a holder outside it.
