
here is a list of short asks, triage, categorize and assign priority
ask if anything is not clear

- **engine: the short bounds count time a workflow froze the event loop.** Workflow code runs on the engine's event loop, so a synchronous call there (a fixture build's `Bun.spawnSync` git checkout of a 700 MB repository, 14–30 s each) freezes every agent's bounds. When it resumes, the overdue timer fires before the waiting I/O: results already on disk fail with `result persistence timed out` (5 s, `result-slots.ts:88`) and the agent is redone, and a release past its 30 s grace (`operation-liveness.ts:24`) is `cleanup-unresolved`, which closes the run by design (story 021; concurrent-agents Q6). Fixed in the workflow by async git. Open: re-arm a bound that fires long after it was due; accept a write that wins after its bound; a guide line that workflow code must not block; and `attempts/{n}.json`'s `reason` repeats the `cleanup-unresolved` text twice.
