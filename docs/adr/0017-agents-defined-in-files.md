# 0017 — Agents are defined in files, read by a package of its own

**Decided:** 2026-12-16, in [[048-agent-definitions|story 048]]; in force once the operator approves it.
**Amends:** [`foundation.md`](../foundation.md) §6's package list, and the author surface of §9, which was
`agentswf/workflow` and a pure schema library.

## What was decided

- **An agent may be defined in a `.md` file**: the events it acts on, the prompt for each, its runtime and
  skills. The workflow stays TypeScript, and says which events there are, what comes with each, and the
  form of the answer. Each side's names are held to the other's.
- **The file has no conditions, steps or order.** A workflow's own settings are values with a schema; they
  have no behaviour. They go under `fields`, apart from awf's.
- **The reader is a package, `@agentswf/definitions`,** published to authors as `agentswf/definitions`. It
  imports contract, `typebox` and `yaml`, and makes what `agents.open` and `agent.run` already take.
- **The engine knows of no file.** It serves the package, as it does `agentswf/typebox`, gathers what the
  files got wrong while it loads a workflow, and checks the runtimes and decision models they name.
  Nothing of a definition is recorded.

## Why

A workflow that lives on events spreads an agent's prompts, and what makes it act, over a loop. The operator
could not tell from one what an agent is asked for, and when. Thirteen notations that put the whole
workflow in Markdown were built and turned down: each became a programming language, worse than the one it
replaced. One file per agent, with the logic left in TypeScript, was the part that read better.

Contract can't hold the reader, as it imports nothing and does no I/O. `agentswf/workflow` shouldn't, as most
workflows read no file and would load a YAML parser. A folder of the engine, as `wfa` is
([[0013-the-agent-command-is-wfa|ADR 0013]]), would have been one package fewer; the operator wanted the
reader outside the engine, which has no use of its own for it.

## What it costs

`readAgent`, `readRouter`, what they return, and the files' fields are published names. awf can add a field
later without breaking a file, as a workflow's own settings are under a key of their own. Beside awf's they
read a little better, and each new field of awf's could have taken a name some workflow had.
