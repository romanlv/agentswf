---
title: Evals
description: "Checking what real agents do: run a workflow on cases whose right answer you know, grade every result, and compare two versions to see which one is better."
---

# Evals

A [test](/guide/testing) replaces each agent with a script, so it checks your code and never the
agent. An eval runs the real agent. A prompt that reads clearly to you can mean something else to
a model, and one good run says little about the next ten. So you write **cases**, inputs whose
right result you know, and run the workflow on each of them, several times. When you change a
prompt, a model or the code, you run the cases again and compare.

`awf-lab` runs evals. For each case it sets up the files and fakes the case needs, runs your
workflow with an ordinary `awf run`, reads off what happened and grades it. Agents run on your
own harness logins, as they do in any run. To get `awf-lab`, see
[Install](/reference/awf-lab#install).

## A first eval

The [refund-desk example](https://github.com/romanlv/agentswf/tree/main/examples/refund-desk)
is a workflow with one agent and three stages: `read` fetches a customer's refund ticket and
their order, `decide` has the agent apply the shop's policy (refund, decline or ask), and `act`
pays and replies. Its `decide` dataset checks the decision:

```text
evals/
  awf-lab.json                    marks the folder as the lab's
  decide/                         a dataset: a set of cases run the same way
    dataset.json                  settings for every case
    env.ts                        how to run the workflow on a case
    cases/
      day-30/                     a case
        files/ticket.md           the customer's ticket
        files/order.json          what the shop knows about the order
        key.md                    the right answer
```

`bunx awf-lab case new decide/day-30` writes this layout: the case's folder and its key, and, the
first time, `awf-lab.json`, `dataset.json` and a stub `env.ts` for you to fill in. The
`dataset.json` here is short:

<<< @/../examples/refund-desk/evals/decide/dataset.json

`"sandbox": "workflow"` runs the agents in whatever sandbox the workflow gives them.
`agentReach` lists what the agents may reach besides their model, here nothing; a trial whose
agents reached further errors. [Every field](/reference/awf-lab#dataset-json).

The case `day-30` is a broken kettle delivered exactly 30 days ago, the last day the policy
allows. Its key says what a right decision looks like:

<<< @/../examples/refund-desk/evals/decide/cases/day-30/key.md

`expect` lists **facts** and the value each one must have. `marker` is a few random words that
`case new` puts in the key. The lab searches the trial's folders for them before and after the
run: if they turn up, the agent could have read the key, and the trial doesn't count.

`env.ts` connects the case to the workflow:

<<< @/../examples/refund-desk/evals/decide/env.ts

- **`workflow`** loads the workflow, as it ships.
- **`setup(trial)`** runs before the workflow. `trial` is this one run of the case: `trial.readJson(name)` and
  `trial.readText(name)` read a file from the case's folder, and `readCase` is the example's own helper that loads the ticket
  and the order. `setup` returns how to run the workflow. Here it gives
  the `read` stage its value instead of fetching a real ticket, and stops the run once `decide`
  has returned (`until`). The agent's turn is the only real work left.
  [All of `trial`](/reference/awf-lab#env-ts).
- **`observe`** reads the facts off what happened. The key's `expect` checks them.

Run every case twice:

```sh
bunx awf-lab run --dataset decide --trials 2
```

A **trial** is one run of the workflow on one case. Here each trial is one agent turn, a few
seconds long. The report lists the cases that didn't pass, and why:

```text
flaky
  day-30               1/2   expect: action is "decline", the key wants "refund"

passed 2 · flaky 1
trials 6
time per trial, median 5.3s · est. cost per trial, median $0.0020 · all trials $0.01

exit 3: a case is flaky or unclear
```

On the same ticket, one trial refunded and the other declined, so the case is **flaky**: its
trials disagree. The policy said "within 30 days",
which doesn't say whether day 30 counts. A single run would have shown one answer or the other,
and either would have looked fine. Add more cases the same way, with `case new`.

## What a trial does

```mermaid
flowchart LR
  A["a throwaway folder:<br/>the case without its key"] --> B["env.ts setup:<br/>files, fakes, argv"]
  B --> C["awf run<br/>your workflow"]
  C --> D["observe:<br/>the facts"]
  D --> E["graders:<br/>passed or failed"]
```

- **The key stays with the lab.** It is never copied into the trial's folder.
- **Each trial starts clean**, in folders that are deleted afterwards.
- **The agent is real, and the world around it is up to you.** The model is what a case
  measures, so it is never faked. Anything else the workflow reaches can be.

## Faking the world

`refunds`, refund-desk's second dataset, runs the whole workflow: it fetches the ticket, decides,
pays the refund and replies. Its `env.ts` fakes the helpdesk and the shop, so no money moves and
no reply is sent:

<<< @/../examples/refund-desk/evals/refunds/env.ts#fakes

- **`trial.mockFetch`** answers the workflow's `fetch` calls by method and URL, and records them in
  `trial.mockFetch.requests`.
- **`trial.mock`** replaces every function a module exports for this trial, as `jest.mock` does, and
  records each call. Unlike jest, a call to a function you didn't fake errors the trial instead
  of returning `undefined`, so nothing real slips through and nothing runs on a made-up value.

| The call is made by | Fake it with |
| --- | --- |
| the workflow's own code | `trial.mock` or `trial.mockFetch` |
| a [tool](/guide/tools) the workflow gives an agent | the same: tools run in the workflow's process |
| a command the workflow starts, such as `git push` | wrap the command in a module of your own, and mock that |
| an agent's own shell commands | can't be faked: `agentReach` limits where they may go |

So whatever a case needs to fake has to sit behind `fetch` or in a module of its own. That's why
refund-desk keeps the helpdesk and the shop in their own files.

Fakes are code you write and keep. A dataset like `decide`, which gives one stage its value and
stops after the stage it checks, needs none, so put most cases in a dataset like that.

## Grading

A trial is graded in three ways, cheapest first:

1. **`expect`**: facts with exact values, as above. A number can be given a range instead,
   `{ max: 3 }`.
2. **Your graders**: a rule that holds for every case, written once. A **code grader** is a
   function in the dataset's `graders.ts`. refund-desk's checks that a refund's reply names the
   amount paid. A **grader workflow** is a workflow in `graders/`, for what code can't decide.
   refund-desk's has three agents vote on whether the reply is polite.
3. **`must` and `must-not`**: sentences in one case's key, such as `the reply apologises for the
   chipped lid`. The lab's judge has three agents vote on each sentence, and the majority decides.
   Name the judge's harness and model as `judgeAgent` in `awf-lab.json`.

A trial passes when every grader that applies passes it. Once one fails it, the costlier graders
after it aren't run. A grader can also report numbers instead of passing or failing, such as how
many of the expected findings a review found. [How to write each kind](/reference/awf-lab#graders).

## Several trials, one verdict

With `--trials {n}`, each case gets a **verdict** from its trials:

| Verdict | When |
| --- | --- |
| passed | every trial passed, or as many as `pass` asks, set in `dataset.json` or the case's key, such as `"2/3"` |
| failed | more than half of the trials failed |
| flaky | some trials passed and some failed, too few either way for the two above |
| unclear | anything else, such as a trial that errored |

A trial **errors** when it measures nothing about the workflow: `env.ts` threw, a function with
no fake was called, the agent's login was missing. An errored trial is never counted as a failure
of your workflow, and the report says whose it was.

The exit code makes this scriptable: 0 when every case passed, 1 when one failed, 3 for a flaky
or unclear case. [All the codes](/reference/awf-lab#exit-codes).

## Comparing two versions

Run the same cases on two versions side by side. Each version is a **column** of the report:

```sh
git worktree add ../desk-new-prompt                             # bun install there, and change the prompt
bunx awf-lab run --dataset tricky --against ../desk-new-prompt  # your checkout, and that one
bunx awf-lab run --dataset tricky --vary model=claude-haiku-5-5,claude-sonnet-5-5   # a column per value
```

`--against` runs another checkout of the project. `--vary` hands each value to `env.ts` as a
parameter, `trial.params.model`, and `env.ts` decides what it changes. Your checkout, under the first
value, is the **reference** that every other column is compared with.

Agents vary, so a column that passed one more case may not be better. What counts as better is
yours to say, in the dataset's `graders.ts`. This is the one in `tricky`, refund-desk's dataset of
twelve hard tickets:

<<< @/../examples/refund-desk/evals/tricky/graders.ts

This one reads: more cases passed, compared case by case, as long as the cost of a trial doesn't
go up by more than a cent. The report then compares each column with the reference. This is a
verdict on a column, not on a case:

- **better**, once the column has won at least six cases and the difference is large enough to
  show; **worse**, as soon as a loss shows, from five cases on;
- **tie**, when no difference showed by the end;
- **undecided**, when there isn't enough evidence yet. The reason says roughly how many more cases
  would settle it.

Undecided is a common answer, and an honest one. Evidence is counted in cases, not trials: ten
trials of one case are still one case. To decide sooner, add cases where the two versions might
differ. [Every option](/reference/awf-lab#compare).

## Not paying twice

- **Reuse.** The lab keeps every trial and reuses it until the code, the case, the parameters, or
  a `dataset.json` setting that shapes a trial (such as its sandbox or timeout) changes. Repeating
  a command costs nothing; `--fresh` runs every trial again.
- **Grading again.** Editing a key or a grader changes no trial, so nothing runs again:
  `bunx awf-lab score` grades the kept trials with whatever changed. A code grader or grader
  workflow declares a version. When you change what it judges, bump the minor, `1.0.0` to
  `1.1.0`, so `score` grades with it again.
- **Asking first.** `run` and `score` print a plan with an estimate from earlier trials, and ask
  before they start. `--budget {usd}` stops starting trials once the estimates reach it.

## Keeping the answer hidden

An agent that can read your repository could read a key. Set `"sandbox": { "lab": "srt" }` in
`dataset.json`, and the lab runs each whole trial inside one [srt](/guide/sandboxes) sandbox,
called **the box**, where no key and no git history can be read. Use it whenever the workflow's
agents work in your repository. [What the box reaches](/reference/awf-lab#the-box).

## Is the grader right?

A grade is only useful while it agrees with you. Mark trials yourself, and the report says how
often the lab agrees:

```sh
bunx awf-lab report --case day-30                    # each trial, with its id
bunx awf-lab label {trial id} --good
bunx awf-lab label {trial id} --needs-work "declined a ticket that was in time"
```

The report marks the judge "not checked against a person" until you have labelled
[enough](/reference/awf-lab#labels) of the trials it graded.

## More cases

- **From a trial**: `bunx awf-lab capture {trial id} --good` makes a new case from a trial's
  input, with `expect` drafted from its facts. Check the key, then delete its `draft: true`: a
  draft is never graded.
- **From a real run**: give `capture` an `awf run` id, and the dataset's `capture.ts` turns that
  run's input into cases.
- **Checking a case**: to check the case itself, keep a right answer in a `key/answer/` folder
  beside `key.md`, and have `setup` return an `answer` function that turns those files into the
  workflow's result. `bunx awf-lab run --answer` grades that answer with no agents. If it fails,
  the key or a grader is wrong, not the workflow. [How](/reference/awf-lab#known-answer).

## The catches

- **`env.ts` loads the workflow only through `workflow: () => import(…)`.** A module imported
  at the top of `env.ts` loads before the fakes are in place, and they don't apply to it.
- **An agent's own commands can't be faked.** If a case needs to control a service, give it to
  the agent as a [tool](/guide/tools), not as a CLI.
- **The model behind a name changes.** A provider can update the model a name such as
  `claude-sonnet-5-5` points to, so a kept trial is reused for 14 days only. `reuseDays` in
  `dataset.json` changes that.
- **Records hold real inputs and results.** Keep a dataset of private data in a private
  repository.

## Read more

- [awf-lab reference](/reference/awf-lab): every command, file and rule.
- [Autoresearch](/guide/autoresearch): let an agent improve the workflow against these cases.
- [refund-desk](https://github.com/romanlv/agentswf/tree/main/examples/refund-desk): three
  datasets, a code grader and a grader workflow.
