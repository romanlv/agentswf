---
title: Definitions
description: "agentswf/definitions in full: readAgent and readRouter, every field of an agent's and a router's .md file, and what each mistake is refused for."
outline: [2, 3]
---

# Definitions

`agentswf/definitions` reads the `.md` files agents and routers are defined in.
[Definitions](/guide/definitions) introduces them. Like `agentswf/workflow`, `awf` serves it to a
workflow in any folder.

## readAgent {#read-agent}

```ts
readAgent(file, { events, fields? })
```

- **`file`** is a `URL` beside the workflow: `new URL("./agents/tester.md", import.meta.url)`.
- **`events`** has every event the code sends this agent, by name, each with:
  - **`input`**, the schema of what comes with it, an object. Absent, nothing does.
  - **`schema`**, the schema of the answer, as `agent.run` takes it. Absent, the agent answers in text.
- **`fields`** is the schema, an object, of your own settings: what the file has under `fields`.

Schemas are wrapped in `typed(...)`, and keep to the
[subset an answer may use](/guide/agents).

It returns:

- **`open`**: `runtime`, `instructions` and `skills`, for `wf.agents.open({ key, ...tester.open })`.
  Anything else `open` takes is yours to add.
- **`turn(event, input)`**: `prompt`, `schema` and `timeout`, for `agent.run` or `agent.start`.
- **`fields`**: your own settings, as the file has them.

It throws a `DefinitionError` when the file is wrong or doesn't fit the code. `error.problems` lists
each `{ file, line, problem }`.

### An agent's file {#agent-file}

| Field | |
| --- | --- |
| `runtime` | as [`agents.open` takes it](/reference/workflow-api): `claude`, `{ alias, … }` or `{ harness, model, effort, placement }`. Required |
| `skills` | a list of `{ path }`, beside the file, or `{ repo, skill, ref }` |
| `on` | the events it acts on. Required |
| `on[].event` | its name, as the code has it |
| `on[].do` | the `##` section it is told, by its exact title |
| `on[].prompt` | or the prompt itself |
| `on[].timeout` | the turn's, such as `20m` |
| `fields` | your own settings, as the code's `fields` declares them |

After the frontmatter, the text before the first `##` is the agent's instructions. Each `##` is a section.
Any other heading, and anything in a code block, is text.

Anything else awf knows of an agent or a turn, such as `cwd`, `tools` or `sandbox`, is given in code.

## readRouter {#read-router}

```ts
readRouter(file, { on, input, emits })
```

- **`on`** is the event the router is for, which the file says too.
- **`input`** is the schema, an object, of what comes with the event.
- **`emits`** has every event the code acts on.

It returns **`route(wf, { key, input, timeout? })`**, which asks the model once. `key` and `timeout` are
the decision's, and it rejects as [`wf.decisions.decide`](/guide/decisions) does. It gives:

- **`events`**: those the model is sure enough of, in the file's order.
- **`answers`**: how sure it was of each, `answers["team.question"].yes`.
- **`record`**: the decision's record.

### A router's file {#router-file}

| Field | |
| --- | --- |
| `on` | the event it is for |
| `model` | a decision model's alias: `jev` |
| `confidence` | how sure the model must be, 0 to 1 |
| `emits` | the events, by name: a yes-or-no question about the text, or `{ question, confidence }` to set another bar |

The text after the frontmatter is what the model is given, and all it is given, so it has a `{placeholder}` for
what it should see of `input`. They are filled as in an agent's file, in the questions too.

## What is refused {#refused}

Each at its file and line, all at once:

- an event the code doesn't have, one the file lacks, or one that is there twice
- a `do` with no such section, a section no event does, an empty one, or two with one title
- a `{placeholder}` that isn't a field, that may be absent or null, or that is in two braces
- a router's text with no placeholder, as the model would never see the event
- a prompt or a question that YAML would cut short or misread: one with ` #` in it, or that starts with `{`,
  `[`, `*`, `&` or `!`, and isn't in quotes
- a field nobody declared, or a value its schema refuses
- a `runtime`, `effort`, harness, skill repository or decision model awf doesn't take, when `awf` loads the
  workflow
- a skill's folder with no `SKILL.md`
- a code block that is never closed, which would hide the sections after it
