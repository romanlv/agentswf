# @agentswf/definitions

Turns an agent's or a router's `.md` file, and the code's side of it, into what awf already takes
(story 048, ADR 0017). It runs nothing: the engine doesn't know an agent came from a file.

| Entry | Owns |
| --- | --- |
| `@agentswf/definitions` | `readAgent` and `readRouter`, published as `agentswf/definitions` |
| `@agentswf/definitions/collect` | what the engine's loader gathers every file's problems with; never published to authors, and never loads `yaml` |

- **It imports contract only**, with `typebox` and `yaml`. `scripts/check-boundaries.ts` holds this.
- **The file has no logic.** No condition, step or order: those are the workflow's, in TypeScript. A
  field with behaviour of its own waits until a workflow can't be written without one.
- **A mistake is never silent.** What the file says and the code doesn't know is refused, at its line, and
  the other way round. Before accepting more, ask what a typo of it would do.
- **A field is awf's or the workflow's.** The workflow's go under `fields`, so awf can add one without breaking
  anyone.
- **Read, check, define, in that order.** `parseAgent` gives plain data with lines; each rule of
  `agent-checks.ts` tells what is wrong with it; `defineAgent` runs on a file with nothing wrong. A new
  rule is a new function there.
