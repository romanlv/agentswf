---
id: "003"
title: Report what a failed run spent
type: story
status: done
---

# Report what a failed run spent

A run that throws, passes its deadline, fails cleanup or is cancelled still reads what every agent
spent. `runWorkflow` rejects with a `WorkflowRunError` carrying it, and `awf run` keeps and prints the
record. An autoresearch loop pays for the variants that fail too; without this, one that crashes after
twenty agents looks free. Approved 2026-09-24.

## Decisions

- **The error wraps, it does not mutate.** `cause` is exactly what the run threw. Adding the accounting
  to the thrown value would change an object the engine does not own, and a workflow can throw
  something that is not an object.
- **Reject rather than return `{ ok: false }`.** A caller that forgot to check `ok` would take a
  failure for a success.
- **One record for every run**, marked with its `outcome`, not a separate `failure.json`: a reader
  finds each run in the same place (the owner's choice).
- **The read has its own abort signal.** The cancellation that ended the run has already aborted the
  run's signal, so reading under it would lose exactly the runs an operator stopped.
- **A stop during the end-of-run read does not cut it.** Only a second stop does. At first any stop cut
  it, and a SIGINT that landed after the body succeeded lost the spend.
- **A deadline has its own outcome**, `timed-out`, since [story 008](008-review-scorer.md). Here it was
  `failed`.
- **A failure before the host opens rejects with the plain error**: no agent ran.

## Measured

- On codex `gpt-6-luna`, agents mistyped the launcher's long macOS temp path (`…/gn/T/…` as
  `…/gnT/…`) in 3 of 8 sessions. The control plane's directory moved from the system temp directory to `/tmp`;
  the eval then passed 4 of 4. A host whose `/tmp` is read-only cannot run agents.
- Ctrl-C reaches the whole process group, so the eval runner had to stop its agents, not only the
  eval's process.
