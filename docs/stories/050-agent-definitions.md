---
id: "050"
title: "An agent is defined in a file a person can read"
summary: "An agent's .md says which events it acts on and what it is told at each, and a router's says what a decision model makes of an event; agentswf/definitions reads both, awf check finds every wrong name in them without starting a run, and the workflow stays TypeScript."
type: story
status: awaiting-human-review
priority: P1
epic: authoring
discovered_in: "a request from the operator, 2026-12-14, and the experiment that followed, since removed"
depends_on: ["006", "035"]
---

# An agent is defined in a file a person can read

**Where it stands, 2026-12-22.** Built, run on live agents and a live router (Implementation notes), and its names
approved for release by the operator. Numbered 048 until then. Left of task 6: reading a live review against
your own.

## For your review

About 20 minutes. Nothing here starts an agent, but for step 6.

1. **Read one file:** [`reviewer.md`](../../examples/branch-review/reviewer.md). Can you say when it acts, and
   what it is told?
2. **Then its workflow:** [`workflow.ts`](../../examples/branch-review/workflow.ts), 82 lines.
3. **Break it:** misspell an event, a `do` and a `{placeholder}` in it, then run

   ```sh
   bun awf check examples/branch-review/workflow.ts
   ```

   Each should be told at its line, in words you can act on. Undo with your editor.
4. **Read the bigger one,** from [`workflow.ts`](../../examples/qa/workflow.ts): [`examples/qa/`](../../examples/qa/), three agents and a router. Its
   [`tester.md`](../../examples/qa/tester.md) has settings of its own under `fields`, and
   [`message-router.md`](../../examples/qa/message-router.md) asks jev.
5. **Run both on scripted agents,** 2 seconds: `bun test examples/branch-review examples/qa`
6. **Run one live,** on codex: task 6 has the commands. It must come before a release.
7. **If you read the reader itself,** start at [`agent.ts`](../../packages/definitions/src/agent.ts): it reads the
   file, then defines the agent. [`agent-file.ts`](../../packages/definitions/src/agent-file.ts) holds the file
   to the code.
8. **Answer the questions below.**

### Open questions

- [x] **Q1. Do a workflow's own settings go under a key?** Yes: `fields: { account: … }`, changed 2026-12-17 when
  you said to go on with it. awf can add a setting later without breaking a file of yours.
- [x] **Q2. Does a router's file keep `on`?** It says which event the file is for, and is only compared with the
  code. A reviewer would drop it, as it does nothing. **I'd keep it**, so that the file reads on its own.
- [x] **Q3. What is the form of an answer called?** `output`, beside `input`: changed 2026-12-19, as `schema`
  didn't say which way it went. `agent.run` still calls it `schema`.
- [x] **Q4. Your spec asked for one example, and there are two.** `branch-review` is the smallest that shows the
  idea, `qa` is close to your own. **I'd keep both.**
- [x] **Q5. Should `readAgent` take a TypeBox schema without `typed(...)`?** It is the noisiest thing left on the code's
  side: `examples/qa/agents.ts` has ten. `agentswf/testing` already takes both. But the rest of awf needs `typed`,
  and the site teaches one way. **I'd leave it**: it can be added any time without breaking anything.

Q2, Q4 and Q5 settled as recommended, 2026-12-22.

### What I removed

`experiments/md-workflows`, as you said, with both rounds. It was never committed, so a copy is in
`~/Uploads/md-workflows-experiment.tar.gz`; delete it when you like. The rest of `experiments/` is evidence
that `docs/findings/` cites, and I left it.

## Outcome

Someone who has never seen a workflow opens one file per agent and can say what makes that agent act and
what it is told. They change a prompt, or which prompt an event gets, without reading TypeScript. A wrong
name in the file is found by `awf check` in a second, at its line, before any agent starts.

It matters now because a workflow that lives on events is hard to review. The prompt, the events behind
it and the conditions on them are spread over a loop, and, in the operator's words, what is difficult is
"understanding what a specific agent is asked for and what kind of events/triggers it responds to".

## How it works

```text
 agents/tester.md                      qa.ts
 ┌────────────────────────┐            ┌─────────────────────────────────────┐
 │ runtime, skills        │            │ which events it is sent,            │
 │ on: event ─▶ prompt    │◀─ names ──▶│ what comes with each (a schema),    │
 │ ## the prompts         │  must meet │ the form of the answer (a schema)   │
 └───────────┬────────────┘            └──────────────────┬──────────────────┘
             └────────────── agentswf/definitions ────────┘
                              │                  │
                   wf.agents.open({ key, … })   agent.run({ prompt, schema, timeout })
                              └──── the engine, which knows of no file ────┘
```

An agent's file:

```md
---
runtime: codex
fields:
  account: qa@example.com # this workflow's own

on:
  - event: planner.good-plan
    do: test-case
  - event: chat.retest
    do: test-case
    timeout: 30m
---

You test one case in the browser. Fix nothing. Sign in as `{account}`.

## test-case

Test this at {url}: {case.title}
```

And the code it meets:

```ts
import { readAgent } from "agentswf/definitions";

const CASE = typed(Type.Object({ case: TestCase, url: Type.String() }));
const tester = readAgent(new URL("./agents/tester.md", import.meta.url), {
  fields: typed(Type.Object({ account: Type.String() })),
  events: {
    "planner.good-plan": { input: CASE, output: RESULT },
    "chat.retest": { input: CASE, output: RESULT },
  },
});

const agent = await wf.agents.open({ key: "tester", ...tester.open });
const { outcome } = await agent.run(tester.turn("chat.retest", { case: each, url }));
```

**The code decides what can happen, the file what is said when it does.** The code sends an event by name,
with its data. The file decides which prompt answers it. It can't add an event, use data it wasn't given,
or change the form of an answer.

**An event here is a name, not one of awf's.** `planner.good-plan` is the workflow's own code saying why
it asks. So a workflow without `events` uses a file in the same way.

**A router's file** is for an event that code can't place, such as a Slack message. It has a yes-or-no
question for each event it may emit, which a decision model (story 006) answers in one call:

```yaml
on: slack.message
model: jev
confidence: 0.8

emits:
  slack.question: Does the message ask how the testing is going, or what it found?
  slack.request:
    question: Does the message ask for it to be done differently?
    confidence: 0.9 # it changes the run
---

A pull request is being tested. Someone wrote this message in the team's channel:
{text}
```

```ts
const slack = readRouter(new URL("./routers/slack.md", import.meta.url), {
  on: "slack.message",
  input: typed(Type.Object({ text: Type.String() })),
  emits: ["slack.question", "slack.request"],
});
const { events } = await slack.route(wf, { key: "slack", input: { text } });
```

**A wrong name is found without a run.** `awf check qa.ts` loads the workflow, which reads its files and
compares them with the code, and starts nothing:

```text
agents/planner.md:3: unknown field "skils"; did you mean "skills"?
agents/tester.md:11: unknown event "chat.retset"; did you mean "chat.retest"?
agents/tester.md:20: unknown placeholder "case.titel"; did you mean "case.title"?
```

What people will ask first: *is this a workflow in YAML?* No. It has no conditions, no steps and no order.
Those were tried, and turned down: see Context.

## Scope

In scope:

- `packages/definitions`, published as `agentswf/definitions`: `readAgent` and `readRouter`.
- An agent's fields: awf's own by awf's names (`runtime`, `skills`, a turn's `timeout`), and a workflow's own
  settings under `fields`, declared with a schema.
- `awf check {workflow.ts}`, for any workflow, with or without such files.
- Example workflows on it, their tests, and the site's pages.

Out of scope:

- A workflow, or any part of its order or conditions, in Markdown or YAML.
- One entry for several events that must all have happened, `all: [a, b]` in the experiment. The code knows
  when that is so, and can send one event that says it: `review.signed-off`.
- Problems as `--json`. Nobody reads them yet, and the shape would be published.
- A field with behaviour of its own. A workflow's field is a value, and what it means is where the code
  uses it. This waits until a workflow can't be written without one.
- Workflows written top to bottom over stages known by their inputs: [[top-to-bottom-workflows]].
- Talking to a run through a side agent: [[run-chat]].
- `sandbox` and `tools` in a file. Both grant authority, which stays in code until someone needs it here.
- Completion and checking in an editor. The schemas are JSON Schema, so it is possible; whether VS Code
  can do it inside a `.md` isn't looked into.

## Context and evidence

What the operator asked for, and settled, 2026-12-14 to 16:

> I would like to express those workflows in a more human-readable form, `.md` + YAML frontmatter, where
> parts of the agents or workflows are defined in this simplified form, parts of the workflow stay as is in
> code, and the end goal is more manageable and easier to review and understand workflows. The `.md`
> language itself is not fixed. It should be validated/parsed in the supporting code, with the ability to
> extend it for different workflows, if needed.

> You are trying to take the TS code and just convert it into `.md`, and this just makes a complicated
> syntax in `.md`. […] Perhaps it can be modeled around those agents. And the workflow itself can stay TS.

> Jev is just an option for the trigger, like understanding if a Slack message is something that should be
> acted on in this workflow. In most cases triggers are deterministic events.

> What we need for sure is validation/linting without running the workflow, so we know that all props,
> placeholders are validated. […] Standard fields are handled by awf, but new fields is an extension.

- Decided: an agent's file lists all its events, so one file answers "what makes this agent act?".
- Decided: triggers are a list of `event` and `do`, or an inline `prompt`. The operator's suggestion.
- Decided: keys have no spaces, and keep the words awf or the tool behind them already uses, unless that
  conflicts or is really bad. `question` stands in for jev's `instructions`, which read badly here.
- Decided: no if/else in YAML. Files have no tables, as they are read in an editor, not rendered.
- Decided: the name `agentswf/definitions`: what the files hold, not the format they are in.

What the experiment showed:

- Fact: thirteen notations that put the whole workflow in Markdown all ran, and the operator turned the
  direction down. Asking an agent for a note in plain text meant changing the language in at least six.
  The same conclusion as [[landscape]]'s, from our own attempt.
- Fact: two workflows, a code review and a QA agent with five agents between them, run on these files
  through the real engine with scripted agents: 48 checks. Every event, section and placeholder in every
  file was misspelt, one at a time, and each was told at its line.
- Fact: the same file worked on awf's plain API, in a workflow with events and in one without, with the
  answer typed from its schema. A throwaway of 2026-12-16, not kept.
- Fact: asking a decision model to pick one of several events makes them share one probability, so a
  message that is two things is sure of neither. One yes-or-no question per event doesn't, and costs no
  more ([`system-one-models.md`](../findings/system-one-models.md), S3).
- Constraint: `contract` imports nothing and does no I/O, so neither the reader nor `yaml` can go there
  (foundation §6). Each package is justified by something outside it importing it; workflows will.
- Constraint: a workflow in any folder imports the author surface from the engine, installing nothing
  (`AUTHOR_SURFACE`, `packages/engine/src/workflow-loader.ts`). A name there is cheap to add and breaks
  workflows to remove.
- Assumption: the prompts are any good. No real agent has read one of these files, and no real message
  has been through a router. 0.8 and 0.9 are guesses.
- Assumption: the experiment's two workflows are like the operator's real ones, which are not in this
  repository.

## Code map

### `packages/definitions`, new

- Imports `@agentswf/contract`, `typebox` and `yaml`. Reads files; runs nothing.
- `agent.ts`: `readAgent`, and what it gives. `agent-front.ts`: the frontmatter's shape. `agent-file.ts`:
  the file matched to the code, a task for each event. `router.ts`: the same for `readRouter`, in one file.
- `source.ts`: a file read, its problems told at once. `spot.ts`: the YAML, as values that know their line.
  `markdown.ts`: the text, cut into sections. `shape.ts`: what doesn't fit a schema, in words.
- `code.ts`: the code's side. `placeholders.ts`, `names.ts` ("did you mean"), `report.ts` (one file's problems),
  and `problems.ts`, the error and the loader's collector.

### `packages/agentswf` and `packages/engine`

- `packages/agentswf/package.json` `exports`, and a `src/definitions.ts` beside `src/typebox.ts`.
- `packages/engine/src/workflow-loader.ts` — `AUTHOR_SURFACE` serves it; `loadWorkflowFile` is what
  `awf check` calls, and where the problems of several files are gathered.
- `packages/engine/src/commands.ts` — `COMMANDS`, a new entry; `src/help/check.txt`; a `check-command.ts`
  beside the others.
- `packages/engine/src/workflow-runner.ts` — `resolveExecution` says what is wrong with a `runtime`; the
  loader asks the same function, so it moved to `execution.ts`. `skills/sources.ts` does it for a skill.
- Left alone: `workflow-testing/` and `client/`, which never load a file; a bad one throws as it is imported.

### `scripts/check-boundaries.ts` and `AGENTS.md`

- A rule for the package (contract, `typebox`, `yaml`). The `examples/` rules allow `agentswf/workflow` and
  `agentswf/typebox` by name, in three patterns and their tests: all learn `definitions`.

### Checked, and left alone

- `packages/lab/src/format/key.ts` reads frontmatter of its own, strictly and with its own messages. Two
  readers of YAML frontmatter is one too many in time, but the lab imports contract only (boundary 5).
- `packages/harness`, `packages/sandbox` and the run record: an agent from a file is an agent like any
  other, and nothing new is recorded.

## Proposed design

**`packages/definitions`** turns a file and the code's side of it into what awf already takes:

- `readAgent(file, { fields, events })` reads one agent's file, a `URL` beside the workflow. Each event
  has the `input` that comes with it and the `output`, the schema of its answer; absent, the agent answers in text.
  - `.turn(event, input)` is what `agent.run` and `agent.start` take: `prompt`, `schema` and `timeout`.
  - `.open` is what `agents.open` takes beside the key: `runtime`, `instructions` and `skills`.
  - `.fields` are the workflow's own, typed by their schema.
- `readRouter(file, { on, input, emits })` reads one router's. `.route(wf, { key, input })` asks the model
  and gives the `events` it is sure enough of, with the decision's `answers` and `record`.

**Everything is said in the one call**, so the file is complete when it returns, and a wrong one throws
there, wherever it is read: a run, a test, a program. The error lists every problem of the file.

**To tell the problems of every file at once**, the engine's loader imports a workflow inside a
collector. There a wrong file is noted, and what `readAgent` returns throws if it is used. The collector is
`@agentswf/definitions/collect`, and isn't part of the author surface.

Invariants of the format. Each is a silent failure of the experiment's reader, or a way to have one:

- An event is in both the file and the code, once, or the file is refused.
- A section is a `##` heading outside a code block, its title used once, and some event does it. Any
  other heading is text.
- A `{placeholder}` is a field of that event's `input` or one of the file's own, and is always there: one
  that may be absent or null is refused, as the file can't say what to write instead. The code can.
- `\{name}` is the text `{name}`. Anything else that looks like a placeholder and isn't one is refused. Code
  and JSON in braces are text.
- A text that YAML would cut short at a ` #`, or read as something else, is refused.
- A router's text is all that its model is given, filled as a prompt is, so one with no placeholder is refused.
- The introduction is told once, before any event, so it may use only the file's own fields.
- What a placeholder is filled with is never read for placeholders.
- An unknown field is refused. A workflow's own go under `fields`, so awf can add one without breaking anyone.
- A file whose YAML doesn't fit the schema isn't compared with the code.

The engine checks what only it knows, when it loads a workflow: that a `runtime` and a router's `model`
name something the operator has, and a skill a source it takes, by the function that would refuse it as
the agent opens.

**`awf check {workflow.ts}`** loads one file, prints what is wrong, and exits 1 if anything is. Loading runs
the module's own top level, as `awf run` does: a workflow is trusted code. It doesn't run `tsc`, which
holds the code to its own side, and says so in its help. One file, because a module two workflows share is
read once per process, and its problems would be told for the first only.

Alternatives rejected:

- The workflow in Markdown — thirteen ways, above.
- Triggers in TypeScript, written into the file by a command — the file can't be edited to change one, and
  each change is in the diff twice.
- A subpath of `contract` — it would bring a dependency and I/O into the one package that has neither.
- A folder of `engine/src`, as `agentswf/typebox` is — smaller, and the plan's reviewer preferred it. The
  operator wanted the reader outside the engine, which has no use for it but to serve it.
- `.on(events, spec)` for each group of events, the experiment's — nothing marks the last one, so a
  file's problems had no moment to be told at, and a test would have missed them.
- `agentswf/workflow` itself — its exports are the engine's surface, and a workflow without files
  shouldn't load a YAML parser.
- `agentswf/markdown`, `/agents`, `/files`, `/loader` — the format, a clash with `wf.agents`, too vague,
  and the engine has a loader already.
- Plugins that give a new key behaviour — how a file format becomes a language.

## Tasks at a glance

- [x] 1. `packages/definitions` reads and checks an agent's file
- [x] 2. A router's file
- [x] 3. A workflow in any folder imports it, and an example uses it
- [x] 4. `awf check`
- [x] 5. Docs
- [ ] 6. A real agent does its work from a file

## Decisions

The operator asked on 2026-12-16 for the plan to be reviewed, completed and built. These were open, and
were settled by that review; the first four are names that cost something to change once released.

- `readAgent`, `.open`, `.turn(event, input)`, `.fields`. `.turn` because that is awf's word for what it
  gives.
- An event's `input` and `output`: what comes in and what goes back. `.turn` hands `output` to `run` as its
  `schema`.
- `confidence` for a router's bar, the operator's word. jev uses it for a choice or a score, never for a
  yes or no; a router that asks those one day will need another.
- `route` throws what `decide` throws. The experiment gave no events when the model failed, which reads the
  same as a model that was unsure, and a message was lost.
- `session` (`kept`, `fresh`) is gone. On awf's API the code opens an agent, by its key.
- The live run is last, not first: there is no harness where this was built. **The story can't be
  approved, nor the names released, before it.**

## Task execution rule

Process one task at a time. Every task repeats the checklist shown under its details. Do not begin
the next task because the current implementation merely compiles: its design must be recorded, its
diff reviewed by subagents, findings resolved, and focused verification complete.

After all tasks are complete, run story-level verification and request human review of the complete
deliverable.

## Task details

Each task's execution:

- [ ] Plan: inspect the relevant code and tests, settle the module, interface, invariants and focused
  proof, and record material alternatives before coding.
- [ ] Implement: make only this task's coherent change, with focused tests.
- [ ] Review: two read-only subagents review the diff and test output, one for architecture and scope, one
  for correctness and proof.
- [ ] Resolve: fix or explicitly disposition every material finding.
- [ ] Verify: satisfy every `Done when` item before checking the task.

### 1. `packages/definitions` reads and checks an agent's file

Outcome: a file and the code's side of it become what `agents.open` and `agent.run` take, or a list of
problems with their lines.

Done when:

- Each event, section and placeholder of a file, misspelt one at a time, is told at its line.
- Each invariant above has a test.
- `tsc` refuses an event the agent doesn't have and an input the event doesn't, and types an answer by its
  schema.

### 2. A router's file

Outcome: an event becomes the ones a decision model is sure of.

Done when:

- The sure, the unsure, two at once, and a provider that fails are each tested with a scripted decision.

### 3. A workflow in any folder imports it, and an example uses it

Outcome: a folder with nothing installed runs a workflow whose agent is in a `.md`.

Work:

- The package and its export, `AUTHOR_SURFACE`, the loader's collector, the boundary rules, the release
  list, and one workflow in `examples/` with its test.

Done when:

- The example runs to its end on scripted agents, with its files, through the real engine.
- `awf run` loads it from a folder outside the repository with nothing installed, and `awf test` runs its
  test there.
- A misspelt event stops each of them before an agent starts, with its file and line. So does an unknown
  runtime, under `awf run`.
- `yaml` isn't loaded for a workflow that reads no file.

### 4. `awf check`

Outcome: every problem of a workflow and its files, without a run.

Done when:

- It finds what loading refuses today, such as an event name with a colon, in a workflow with no files.
- It opens no agent, asks no model, and writes nothing under `.awf/`.

### 5. Docs

Outcome: someone learns the format from the site.

Work:

- A guide page, the reference for both files and for `awf check`, `AGENTS.md`'s table and boundaries,
  foundation §6, an ADR for the package, `CHANGELOG.md`, `status.md`, the READMEs.
- What surprises: an edited introduction doesn't reach a session already open; `awf test --watch` doesn't
  see a `.md` change; awf-lab reuses trials unless the workflow's version changes.

Done when:

- The site's samples are checked as the others are, and its build passes where it can be run.

### 6. A real agent does its work from a file

Outcome: it is known whether the format holds for a live agent, before its names are released. The
operator's, as it needs their machine and login.

Work: `examples/branch-review` reviews a branch the operator has reviewed already. It posts nowhere: what it
says is read with `awf inbox`. It is told not to edit, and isn't stopped from it, so use a clean checkout.

```sh
bun awf emit --target examples/branch-review/workflow.ts --id try-1 branch.pushed '{"base":"main","head":"{commit}"}'
bun awf inbox try-1               # its findings, once it has them
bun awf emit try-1 author:reply '{"text":"Why is the first one a problem?"}'   # write back
bun awf runs try-1                # what it did, its time and cost
bun awf emit --target examples/branch-review/workflow.ts --id try-1 branch.merged '{"head":"{commit}"}'   # ends it
```

Done when:

- The operator has read the findings against their own, and the run's cost and time are recorded here.
- What the run showed about the format is an Implementation note, and any change to it is made.

## Verification

Automated, 2026-12-19, on the final code, but for the packed packages, which are of 12-18:

- [x] `bun test --timeout 60000`: 3272 pass, 34 skipped, 0 fail. At the usual 5 s a test, up to five of the lab's time out
  on this machine when it is slow. `paired.test.ts` does on a copy without this change too.
- [x] `bun run check`: Biome, `tsc`, boundaries.
- [x] `cd site && bun run build`: every page, link and sample.
- [x] The packages packed, installed in an empty project, and used there: `awf check`, `awf test`, `bun test`, and
  a program that imports a workflow. `agentswf` was its own there, not this repository's.

What shows that a workflow with definitions runs, all with scripted agents through the real engine:

- `examples/qa` and `examples/branch-review`, from the first event to the last, under `bun test`.
- Both, copied to a folder with nothing installed, under `awf check` and `awf test` (`tests/definitions.test.ts`).
- A workflow without events under `awf run`, from such a folder, to its answer.
- `branch-review` sent a real `awf emit`: its detached run loaded the file, and stopped where it needs a login to
  codex, which there is none of here.

A live agent and a live decision model ran on 2026-12-21, and `bun run test:harness` passes: Implementation
notes. Left of task 6: the operator reads a review against their own.

## Review record

**The plan, 2026-12-16**, one read-only subagent:

- Accepted: declare events in one call, and gather problems in the loader; the format's silent failures, now
  invariants; `OutputSchema` for `fields` and `input`; the live run is no gate for code; drop `session`; no
  `--json`; one file per `awf check`; serve `yaml` lazily; say that `all:` is out.
- Not accepted: a folder of the engine instead of a package, and leaving the router out. The operator asked
  for both.

**The code, 2026-12-16**, two read-only subagents:

- Correctness: 15 findings, three of them blocking, each reproduced and now fixed with a test.
  - Braces over several lines passed the check and threw mid-run.
  - TypeBox stops at 8 errors, so a file with more could pass.
  - ` #` in a plain `prompt` is a YAML comment, so `Review #{pr}` was told as `Review`.
- Design: 14 findings. `route` gives more than a list; a router refuses placeholders; shared code has one
  place; the example is smaller. Left for the operator: Q1 and Q2.
- A second look at the fixes found nothing blocking or important. Its six small findings are fixed too: among
  them `{$url}`, a lone `!`, a typo in a nested field, and messages that named the wrong cause.

**What changed after that, and the site's new pages, 2026-12-19**, two read-only subagents:

- Correctness: three findings, each reproduced and fixed.
  - A run could still park while its code posted to a participant: a post now counts as work.
  - The test of the parking fix passed without it. Its tests now work for longer than the wait goes between
    two looks, and all four fail without the fix.
  - In `examples/qa`, a reporter whose turn failed ended the run. The next thing is asked of a new one.
- Design and docs: five small findings, all fixed: a stale error message, a sample that let a setting be
  read by nothing, and three places where a page said too much or too little.
- Found sound: the definitions reader and router, the rename to `output`, and that no run is kept from
  parking.

## Readiness

- [x] Outcome and boundaries are concrete.
- [x] Relevant implementation, callers, and tests are mapped.
- [x] Evidence and research support the proposed design, but for a live agent: task 6.
- [x] Expensive interface, record-format, and stage-gate decisions are settled: Decisions.
- [x] Tasks are ordered, coherent, and independently verifiable.
- [x] Open questions are resolved or explicitly moved out of scope.

## Implementation notes

- 2026-12-18: a router named what its model is given in backticks, as jev's API reference suggests for a field of
  its state. The operator asked if that was needed: it isn't, as jev's own tutorial asks in plain words. The text
  of a router's file is now the state, with the `{placeholders}` an agent's file has, so there is one syntax and
  the file shows all that the model sees. Neither form was measured on the real model.
- 2026-12-19: a key an event doesn't have is refused. `awf run` doesn't run `tsc`, and `tsc` takes it too, so a
  misspelt `output` meant an answer in text without a word.
- 2026-12-21, task 6's live run, codex 0.179.0. `branch-review` took two pushes, a reply and the merge as one run
  of four attempts, in one session, for $0.01: each event told its own section, and each answer fitted its
  `output`. On a push with a planted bug, which fails nine tests, `gpt-6-luna` found nothing in five reviews of
  five, and `gpt-5.6-sol` named it a blocker in two of two, with the old prompt and the new. So what is missed is
  the model's, not the format's, and the example now runs `gpt-5.6-sol`. One change came of it: the agent starts in the workflow's folder, where
  `git diff -- {path}` from the root's names is empty, so `reviewer.md` now says to run git from the root.
- 2026-12-21: `examples/qa`'s router on the live jev: four messages, a question, a retest, both and neither, each
  routed right.
- 2026-12-18: `examples/qa` answered the team only between rounds of testing. It now tests and talks side by side,
  and 9 of its tests are of that: a question while planning and while testing, a message that wakes it once
  parked, a request to test again during a round, one message that is both, one that is neither, a decision
  model that fails, and the pull request closing in the middle.
- Those tests found a fault in the engine, older than this story: a run could park between two stages while
  another part of its code waited, and left the rest undone. 40 stages in a row stopped after 16 and 33 in two
  tries of three. Fixed in `waits.ts` and `stage-ledger.ts`, with
  `workflow-testing/stages-beside-a-wait.test.ts`.
- Known limit of the example: a round someone asked for is lost if the process dies in the middle of it. The first
  round isn't. See [[workflow-state]].
- 2026-12-17: the operator found `readAgent` hard to read. It is now read, checked and defined in that order, over
  plain data, with nothing of the format or its messages changed but Q1. The reader before and after gave
  the same on 32,000 damaged copies of two files, but for a clearer word for an empty value and a few
  problems told that were left out.
- `turn` checks its input against the event's schema at run time too, as `awf run` doesn't run `tsc`.
- The workflow's own optional field may be used in a prompt when the file has it: the file is all there is to
  know of it.
- TypeBox's limit of 8 errors is a setting of the whole process. The reader lifts it for its one call, and puts
  it back.
- Found on the way: `awf run` on a wrong `.ts` file gave no line for a syntax error. Fixed with
  [[049-schedules]], 2026-12-21.

## Human review

- [ ] Every task is complete and story-level verification passes.
- [ ] The outcome, decisions, findings, verification, deviations and risks are presented, and the human's
  approval or requested changes recorded here.
