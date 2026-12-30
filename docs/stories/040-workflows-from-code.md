---
id: "040"
title: "A program drives a workflow's runs, typed from the workflow"
type: story
status: done
epic: authoring
---

# A program drives a workflow's runs, typed from the workflow

A Bun program imports a workflow and, through `agentswf/client`, emits events to it, starts runs,
waits on them and reads what they post, each call checked by `tsc` from the workflow's definition.
Use is in [Programs](../../site/guide/programs.md) and the
[Client API](../../site/reference/client-api.md). It came with two decisions of their own:
[[0015-one-engine-per-project|ADR 0015]] and
[[0016-a-run-started-from-code-records-its-args|ADR 0016]]. Accepted 2026-11-05.

## Decisions

- **The client hosts no run.** A run lives in its files and in detached attempts, so the program can
  exit or restart. Exporting `runWorkflow` was rejected: a webhook's restart would end the run.
- **Errors are values where the run decided, throws where the caller erred** (`ClientError`).
  `emit` doesn't throw on `launch-failed`: the event is recorded, and the next wake retries it.
- **`ok` on emit's and start's results** is the one field a program checks, as fetch's `Response.ok`,
  not a list of reasons it keeps in step with the engine. `nothing-due` is ok: when a run takes an
  event is the workflow's concern.
- **`start` is idempotent by id and args.** Other args for the same id throw `other-args`: a second
  `start` with `dryRun: true` must not quietly return the first run.
- **`args` is `NoInfer<Args>`.** Inferred from both parameters, `null` passed for every workflow.
- **`wait` reads rests from the attempt records, not by sampling the state:** sampled, a park that a
  wake continued between two polls would be missed. There is no result that rejects on failure, since
  an event run's failure isn't final.
- **`source` beside a closed `from`** names the integration that sent an event. It isn't `via`, which
  the inbox's messages already use for a closed set.
- **A program needs an installed `agentswf`.** The client refuses a project with none: it would run on
  whichever global `awf` is installed, which the client can't vouch is its version.
- **An engine may be found through the workflow's file.** A workspace whose root holds `.awf/` and
  whose packages each have a `node_modules` resolves none from its root, as this repository's
  `examples/` do (`engineOf`).
- **A run's engine is that of the project of the file it runs,** not of the folder `--cwd` puts it to
  work in: checking the folder refused `awf run review.ts --cwd ~/clone` whenever the clone pinned
  `agentswf`.
- **`defineWorkflow` has three overloads, not four:** past three, `tsc` reports only the last one's
  error. The cost is that a workflow with events given explicit type arguments loses `file` from its
  type.
- **The client is a value, not free functions,** so a handler's test passes `fakeClient` instead of
  mocking a module. The fake runs the real client's checks that need no files and follows the real
  `wake` rules; a change to either changes both.
- **Args from code get no runtime check** beyond being JSON; `tsc` checks them and `prepare` doesn't
  run. An args schema on the workflow would be an addition to the author surface.

## Measured

- 2026-11-04: `Bun.resolveSync("agentswf/workflow", dir)` with no `node_modules` above `dir` returns a
  copy from `~/.bun/install/cache`. The engine is found by walking up instead.
- `bun x.ts` reads a `.env` in its working directory; `bun --no-env-file` doesn't.
- 2026-11-05, live on codex `gpt-6-luna`, in a project pinned to another version than the global
  `awf`: an event started a run, a second continued it from its park, `start` completed a plain run,
  and a detached run's question was answered with `awf reply`. Each run was under $0.01 by awf's
  records.

## Left out

- Answering an agent's question, stopping a run, and continuing a failed plain run from the client. A
  shell does the first with `awf reply` and the last with `awf run {file} --id {id} --continue`;
  `awf stop` is in [[run-in-background]].
- `start`'s working directory, timeout and sandbox: a started run works in its project's root with no
  deadline. Each can be added later.
- Node: [[node-runtime]].
- A `wait()` that isn't final returns the last of several rests within one 500 ms poll, not the first.
