---
id: "050"
title: "An agent is defined in a file a person can read"
type: story
status: awaiting-human-review
---

# An agent is defined in a file a person can read

An agent's `.md` says which events it acts on and what it is told at each; a router's says what a
decision model makes of an event; the workflow stays TypeScript. `agentswf/definitions` reads both, and
`awf check` tells every wrong name at its line without starting a run. A workflow that lives on events
spread an agent's prompts over a loop, and the operator could not tell from it what an agent is asked
for, and when.

The decision is [[0017-agents-defined-in-files|ADR 0017]], the format on the site in
[Definitions](../../site/guide/definitions.md) and [its reference](../../site/reference/definitions.md).
The operator approved the names for release on 2026-12-22, and they shipped in 0.5.0.

**Left to judge:** nobody has read a live `examples/branch-review` review against their own of the same
branch. Its [README](../../examples/branch-review/README.md) has the commands. It posts nowhere, and is
told not to edit but not stopped from it, so use a clean checkout.

## Decisions

Settled by the operator:

- **The whole workflow does not go in Markdown.** Thirteen notations for it all ran, and were turned
  down: asking an agent for a note in plain text meant changing the language in at least six.
- **An agent's file lists all its events**, so one file answers "what makes this agent act?". Triggers
  written in TypeScript and copied into the file by a command were rejected: the file couldn't be
  edited to change one, and each change would be in the diff twice.
- **No if/else in YAML, and no tables**: files are read in an editor, not rendered.
- **Keys have no spaces**, and keep the words awf or the tool behind them uses, unless that reads badly.
  `question` stands in for jev's `instructions`.
- **Q1. A workflow's own settings go under `fields`**, so awf can add a setting without breaking a file.
- **Q2. A router's file keeps `on`**, though it is only compared with the code: the file reads on its own.
- **Q3. The form of an answer is `output`**, beside `input`; `schema` didn't say which way it went.
  `agent.run` still calls it `schema`.
- **Q4. Two examples stay**: `branch-review` is the smallest that shows the idea, `qa` is close to the
  operator's own.
- **Q5. `readAgent` takes `typed(...)` schemas only.** Bare TypeBox would be less noisy, but the rest of
  awf needs `typed` and the site teaches one way. It can be added later without breaking anything.

Settled in the plan's review:

- **Everything is said in one call.** The experiment's `.on(events, spec)` for each group of events had no
  last call, so a file's problems had no moment to be told at, and a test missed them.
- **`route` throws what `decide` throws.** Giving no events when the model failed reads the same as a model
  that was unsure, and a message was lost.
- **One yes-or-no question for each event a router may emit.** Picking one of several makes them share one
  probability, so a message that is two things is sure of neither. One question each costs no more
  ([`system-one-models.md`](../findings/system-one-models.md), S3).
- **`confidence`** is the operator's word for a router's bar. jev uses it for a choice or a score, never for
  a yes or no; a router that asks those one day needs another.
- **What `tsc` checks is checked again as the workflow runs**, since `awf run` doesn't run `tsc`: `turn`
  holds its input to the schema, and an event's unknown key is refused. A misspelt `output` had meant an
  answer in text without a word.
- **`awf check` takes one file.** A module two workflows share is read once per process, so its problems
  would be told for the first only.
- **A router's text is all its model is given**, with an agent file's `{placeholders}`, not fields named in
  backticks. Neither form was measured on the real model.

## Measured

- **Codex 0.179.0, 2026-12-21.** `branch-review` took two pushes, a reply and the merge as one run of four
  attempts in one session, at $0.01. Each event told its own section, and each answer fitted its `output`.
- **The model, not the format, misses bugs.** On a push with a planted bug that fails nine tests,
  `gpt-6-luna` found nothing in five reviews of five; `gpt-5.6-sol` named it a blocker in two of two, with the
  old prompt and the new.
- **An agent starts in the workflow's folder**, where `git diff -- {path}` with names from the root is empty,
  so `reviewer.md` says to run git from the root.
- **`examples/qa`'s router on the live jev, 2026-12-21:** four messages, a question, a retest, both and
  neither, each routed right. The bars, 0.8 and 0.9, are guesses.
- **TypeBox stops at 8 errors**, a setting of the whole process. The reader lifts it for its one call and puts
  it back, or a file with more could pass.

## Left out

- **One entry for several events that must all have happened.** The code knows when that is so, and can send
  one event that says it.
- **`sandbox` and `tools` in a file.** Both grant authority, which stays in code until someone needs it here.
- **`awf check --json`.** Nobody reads it yet, and the shape would be published.
- **Plugins, and a field with behaviour of its own**: that is how a file format becomes a language. It waits
  until a workflow can't be written without one.
- **Completion in an editor.** The schemas are JSON Schema, so it is possible; whether VS Code can do it inside
  a `.md` isn't looked into.
- **awf-lab's own frontmatter reader** (`packages/lab/src/format/key.ts`). Two are one too many in time, but the
  lab imports contract only.
- **A known limit of `examples/qa`:** a round someone asked for is lost if the process dies in the middle of it.
  The first round isn't ([[052-workflow-state]]).
- Workflows written top to bottom over stages known by their inputs: [[top-to-bottom-workflows]]. Talking to
  a run through a side agent: [[run-chat]].
