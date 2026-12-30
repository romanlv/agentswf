# @agentswf/harness

Drive one coding agent: prompt it, know when it settled, read its raw outcome and what it cost. It
knows nothing about workflows, run directories, or how a value gets reported, and never imports the
engine. [`docs/adding-a-harness.md`](../../docs/adding-a-harness.md) says what a harness takes: each
is one file in `src/harnesses/`, and `HarnessSpec` in `define.ts` is what it must fill.

- **`SettledState` keeps `unknown` distinct from `done`.** A reading that proves nothing must
  not read as a turn that completed (E1).
- **Each result-bearing operation gets a fresh process environment.** Scrub inherited metered
  credentials first. Nothing about the operation goes in: the return channel travels in the prompt
  ([why](../../docs/design/README.md#what-an-agent-inside-a-session-sees)). A nudge is another
  delivery into the same operation; a later operation never reuses its environment.
- **A saved answer is not native release.** The engine releases an answered turn with
  `awaitCompletion` and waits within its grace before returning success. Observer cancellation is not
  native cancellation. A caller session is never interrupted after an answer; an uncertain release is
  quarantined and handed back.
- **Receipt has three facts:** dispatched, accepted by the native queue, received by the model. A quiet
  screen or an exited prompt command is not receipt. The engine owns the timing; adapters expose only
  measured evidence, and one placement's measurement does not cover another.
- **Reads of a harness's files are bounded:** baselines, bytes, rows and tracked files.
- **A session adapter serves one placement** and refuses an agent asking for the other, so a direct
  caller of the headless adapter sets `placement: "headless"`. The engine opens sessions only through
  `AgentRunHostFactory`.
