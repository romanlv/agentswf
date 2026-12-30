# @agentswf/engine

**The engine is the only writer of the run directory**, but for each sandbox's `homes/`, which the
sandboxed harnesses write, and what a provider keeps in its sandbox's directory. Formats come from
`@agentswf/contract/records`; the I/O is here and stays here.

- `src/agent-cli/` is `wfa`, bundled into one file an agent's sandbox can read. It reaches the engine
  only over the per-agent socket
  ([why](../../docs/design/README.md#what-an-agent-inside-a-session-sees)). The socket says which
  agent is answering, so a call id is a name, not a secret.
- `result-validation.ts` never repairs a value. A near-miss is a rejection the agent corrects.
- `result-slots.ts` is package-internal; callers outside the engine use `runWorkflow`.
- `src/decisions/`: `directory.ts` owns aliases, deadlines, retries and records; a provider
  (`seam.ts`) only sends one request and translates it.
- `src/workflow-testing/` runs a workflow's tests through the real engine on fakes (ADR 0006).
- If an engine deadline cannot prove a native turn quiesced, that logical agent is terminalized
  before its queue advances.
