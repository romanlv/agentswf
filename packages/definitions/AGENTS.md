# @agentswf/definitions

Turns an agent's or a router's `.md` file, and the code's side of it, into what awf already takes
(ADR 0017). It runs nothing: the engine doesn't know an agent came from a file.

- **The file has no logic.** No condition, step or order: those are the workflow's, in TypeScript. A
  field with behaviour of its own waits until a workflow can't be written without one.
- **A mistake is never silent.** What the file says and the code doesn't know is refused at its line,
  and the other way round. Before accepting more, ask what a typo of it would do.
- **A field is awf's or the workflow's.** The workflow's go under `fields`, so awf can add one without
  breaking anyone.
- **A value knows its line.** What finds a mistake calls `tell` on the value it is in, and never counts
  lines. Each step tells all it finds and ends with `report.throwIfWrong()`, so the next relies on it.
- **An entry is matched to the code once,** in `readAgentFile`. A new rule is one more `tell` there.
