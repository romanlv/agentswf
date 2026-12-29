# @agentswf/definitions

Turns an agent's or a router's `.md` file, and the code's side of it, into what awf already takes
(story 050, ADR 0017). It runs nothing: the engine doesn't know an agent came from a file.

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
- **A value knows its line.** The frontmatter is a tree of `Spot`s, and a `Text` finds its own lines: what
  finds a mistake calls `tell` on the value it is in, and never counts lines.
- **Steps end with `report.throwIfWrong()`.** The text is read (`source.ts`), held to its shape (`shape.ts`), then
  matched to the code (`agent-file.ts`, `router.ts`). Each step tells all it finds, and the next relies on it.
- **An entry is matched to the code once,** in `readAgentFile`, which gives a `Task` for each event. `agent.ts`
  only fills and hands over. A new rule is one more `tell` there.
