---
title: Definitions
description: "An agent in a .md file a person can read: which events it acts on, what it is told at each, and how awf check finds a wrong name in it without a run."
---

# Definitions

A workflow that lives on events is hard to read: an agent's prompts, and what makes it act, are spread
over a loop. `agentswf/definitions` puts both in one Markdown file per agent. The workflow stays
TypeScript.

Here is a reviewer, [`examples/branch-review/reviewer.md`](https://github.com/romanlv/agentswf/blob/main/examples/branch-review/reviewer.md):

<<< @/../examples/branch-review/reviewer.md

Read the `on` list and you know when it acts. `do` names the `##` section it is told then.

The code says what can happen, and what comes with it:

<<< @/../examples/branch-review/workflow.ts#reviewer

`reviewer.open` is what `agents.open` takes, and `reviewer.turn(event, input)` what `agent.run` and
`agent.start` take:

<<< @/../examples/branch-review/workflow.ts#run

The input and the answer are typed by the event's schemas, as they are when you write the call yourself.

## Who decides what

| The file | The code |
| --- | --- |
| which prompt answers an event | which events there are, and when one is sent |
| what the prompt says, with `{placeholders}` | what a placeholder can be: the event's `input` |
| the agent's runtime, skills and timeouts | the form of the answer: the event's `schema` |
| the values of your own settings, under `fields` | which settings there are: `fields` |

The file has no conditions, steps or order. Those are the workflow's.

**An event here is a name your code gives to a reason to ask.** It needn't be one the workflow declares
in [`events`](/guide/events): `plan.rejected` may be your own check of an answer. So a workflow without
events uses a file the same way.

## Check it without a run {#check}

```sh
awf check workflow.ts
```

It loads the workflow, which reads its files, and prints every wrong name at its line. No agent starts.

```text
planner.md:5: unknown event "pr.raedy"; did you mean "pr.ready"?
tester.md:25: unknown placeholder "case.titel"; did you mean "case.title"?; for the text itself write \{case.titel}
```

`awf run` refuses the same mistakes. Your tests do too, but for a runtime, skill or decision model awf
doesn't have, which they find when they reach that agent. `awf check` doesn't check types: `tsc` does.

## Placeholders

- **`{case.title}`** is a field of the event's `input`, or one of your own settings. A list is filled in as
  lines, an object as JSON.
- **It always has a value.** One that may be absent or null in the `input` is refused, as the file can't say what to
  write instead. Your code can: `notes: notes ?? "none"`.
- **`\{name}`** is the text `{name}`. JSON and most code in braces, `{ "a": 1 }`, is text as
  it is; what could be a name, such as `${HOME}`, needs the backslash: `$\{HOME}`.
- **In the frontmatter, put a `prompt` with a `#` in it in quotes**, or in a block after `|`. YAML takes
  ` #` for a comment. A `##` section needs neither.
- **What is filled in is never read for placeholders**, so a comment with braces in it is safe to pass.
- **The text before the first `##`** is the agent's instructions, told once, before any event. It can
  use your own settings only.

## Settings of your own {#fields}

What your workflow needs to know about an agent, and awf doesn't, goes under `fields`. Here is
`tester.md`, of the QA example:

<<< @/../examples/qa/tester.md

The code says which there are, and of what type:

<<< @/../examples/qa/agents.ts#tester

Its prompts can then say `{account}`, and the code reads `tester.fields.concurrency`, a number. awf does
nothing with them: what a setting means is where you use it.

## An event code can't place {#routers}

"Is this message a question about the tests?" is for a [decision model](/guide/decisions), and it can be
in a file too:

<<< @/../examples/qa/message-router.md

The text at the bottom is what the model is given, filled in as a prompt is. Each event under `emits` is a
yes-or-no question about it, all asked in one call:

<<< @/../examples/qa/agents.ts#message

`message.route(wf, { key, input })` gives as `events` those the model is at least `confidence` sure of, so a
message can be both, or neither. It rejects when the model fails.

Use it only where code can't tell. A `@mention` or a label is an `if`.

## A run you can talk to {#talk}

The QA example puts it together. Its testing and its talk with the team go on side by side, so "how is it
going?" is answered while the testers work, with how far they are. When both are idle, the run parks, and
the next message wakes it:

<<< @/../examples/qa/workflow.ts

What the team writes reaches it as `awf emit qa/212 team:reply '{"author":"sam","text":"how is it going?"}'`,
from a terminal or a [chat app](/guide/people#connecting-a-chat-app), and `awf inbox qa/212` shows what it
says.

## Catches

- **An edit reaches the next attempt, not the session.** A run that is live keeps the file it read. A
  parked run reads it again when it wakes, but an agent that reopens its session keeps the instructions it
  was given at first; new prompts do reach it.
- **`awf test --watch` doesn't see a `.md` change.** Save a `.ts` file, or run it again.
- **A wrong file stops a waiting run.** Its next attempt fails as it would on a syntax error, so run
  `awf check` before you save over a file that runs depend on.
- **`awf-lab` reuses trials** until the workflow's `meta.version` changes, whatever its files say.

Every field is in the [reference](/reference/definitions). The whole
[QA example](https://github.com/romanlv/agentswf/tree/main/examples/qa) has three agents and a router.
