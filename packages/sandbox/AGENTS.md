# @agentswf/sandbox

Agents inside sandboxes a workflow opens ([story 004](../../docs/stories/004-sandboxed-agents.md)).
`src/seam.ts` is the seam, `src/srt/` and `src/docker/` the providers; harness and engine hold no
provider's code, and only the engine's `operator-runtime.ts` imports one.

- **Every provider holds the seven invariants** in
  [`permissions.md`](../../docs/design/permissions.md). The conformance suite
  (`src/testing/`) checks what a provider can show with `sh`; its own tests check the rest.
- **`git.ts`** lists what in a writable gitdir the host's git runs or follows, which every
  provider keeps from an agent.
- **A pane is typed, then adopted** (`PaneTerminal`): the prelude gives the pane's shell exactly
  its environment and a zsh whose prompt carries a nonce, with job control off so `release` ends
  its jobs. srt's pane is in the run's Herdr; docker's in the box's own.
- **`groups.ts`** records the process group each launch leads, so a provider ends what an agent
  still runs at `release` and `close`.
- **Resolution runs no process.** `resolve.ts` reads `realpath`, `~`, and a `.git` file's `gitdir:`
  and `commondir`.
- **`*.local.test.ts`** runs a real provider with `sh` for an agent, no model, and is skipped where
  its provider is not installed.
