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

`awf-lab`, the lab, runs evals. Each run of the workflow on one case is a **trial**: the lab sets
up the files and fakes the case needs, runs your workflow with an ordinary `awf run`, keeps a
record of what happened and grades it. Agents run on your own harness logins, as they do in any
run. To get `awf-lab`, see
[Install](/reference/awf-lab#install).

## A first eval

The [refund-desk example](https://github.com/romanlv/agentswf/tree/main/examples/refund-desk)
is a workflow with one agent and three stages: `read` fetches a customer's refund ticket and
their order, `decide` has the agent apply the shop's policy (refund, decline or ask), and `act`
pays and replies. Its `decide` dataset checks what the agent decided:

```text
evals/
  decide/                         a dataset: a set of cases run and graded the same way
    target.ts                     how to run the workflow on a case
    grading.ts                    how a trial is graded
    cases/
      day-30/                     a case
        input/ticket.md           the customer's ticket
        input/order.json          what the shop knows about the order
        key.md                    the right answer
```

`bun awf-lab case new decide/day-30` writes this layout: the case's folder and its key, and, the
first time, a stub `target.ts` and `grading.ts` for you to fill in. The new key says `draft: true`,
so nothing grades the case until you have written the key and removed that line.

`evals/` sits at your project's top, or beside each workflow when there are several: the lab uses
the nearest one from where it starts. [Files](/reference/awf-lab#files) has the rules.

The case `day-30` is a broken kettle delivered exactly 30 days ago, the last day the policy
allows. Its key says what a right answer looks like:

<<< @/../examples/refund-desk/evals/decide/cases/day-30/key.md

`expect` lists **facts** and the value each one must have. `marker` is a few random words that
`case new` puts in the key. The lab searches the trial's folders for them before and after the
run: if they turn up, the agent could have read the key, and the trial doesn't count.

`target.ts`, the **target**, connects the case to the workflow:

<<< @/../examples/refund-desk/evals/decide/target.ts

- **`version`** says when the trials the lab keeps go stale; [below](#not-paying-twice).
- **`workflow`** loads the workflow, as it ships.
- **`sandbox: { by: "workflow" }`** runs the agents in the sandboxes the workflow gives them.
  Without it, the lab runs the whole trial in its own sandbox, [the box](#keeping-the-answer-hidden).
- **`setup(trial)`** runs before the workflow. `trial` is this one run of the case:
  `trial.readJson(name)` and `trial.readText(name)` read a file of the case's `input/`, and
  `readCase` is the example's own helper that loads the ticket and the order. `setup` returns how
  to run the workflow. Here it gives the `read` stage its value instead of fetching a real ticket
  (`stubStages`), and stops the run once `decide` has returned (`stopAfterStage`). The agent's
  turn is the only real work left. [All of `trial`](/reference/awf-lab#trial).

A trial ends in a **trial record**: what the workflow and each of its stages returned, the calls
its fakes took and the requests it made. `grading.ts` reads the facts off it:

<<< @/../examples/refund-desk/evals/decide/grading.ts

Run every case twice:

```sh
bun awf-lab run --dataset decide --trials 2
```

Here each trial is one agent turn, a few
seconds long. The report lists the cases that didn't pass, and why:

```text
decide · 3 cases · 2 trials each · run 20261117-142233-a3f9
code: this checkout, branch main, commit 4e1f0a2 · version 1.0.0
params: model=claude-haiku-5-5

flaky
  day-30               1/2   expect: action is "decline", the key wants "refund"

passed 2 · flaky 1
rate: 2/3 cases passed, 95% CI 21–94% · mean per case 83%, 95% CI 12–100% · pass^2 2/3 · pass@2 3/3
trials 6
time per trial, median 5.3s · est. cost per trial, median $0.0020 · all trials $0.01
sandbox: the workflow's own, its agents' reach checked against sandbox.network

exit 3: a case is flaky or unclear
detail: awf-lab report a3f9 --case day-30
```

On the same ticket, one trial refunded and the other declined, so the case is **flaky**: its
trials disagree. The policy said "within 30 days",
which doesn't say whether day 30 counts. A single trial would have shown one answer or the other,
and either would have looked fine. Add more cases the same way, with `case new`.

## What a trial does

```mermaid
flowchart TD
  subgraph setup
    direction LR
    A["a throwaway folder:<br/>the case's input, no key"] --> B["target.ts setup:<br/>files, fakes, argv"]
  end
  subgraph run
    direction LR
    C["awf run<br/>your workflow"] --> D["the trial record"]
  end
  setup --> run
  run --> E["grading.ts:<br/>facts, then graders"]
```

- **The key stays with the lab.** It is never copied into the trial's folder.
- **Each trial starts clean**, in folders that are deleted afterwards. The record is kept, so
  grading can run again on it later without running the trial.
- **The agent is real, and the world around it is up to you.** The model is what a case
  measures, so it is never faked. Anything else the workflow reaches can be.

## Faking the world

`refunds`, refund-desk's second dataset, runs the whole workflow: it fetches the ticket, decides,
pays the refund and replies. Its `target.ts` fakes the helpdesk and the shop, so no money moves and
no reply is sent:

<<< @/../examples/refund-desk/evals/refunds/target.ts#fakes

- **`trial.mockFetch`** answers the workflow's `fetch` calls by method and URL. The trial record
  keeps each request.
- **`trial.mock`** replaces every function a module exports for this trial, as `jest.mock` does,
  and the trial record keeps each call under the name you give it, here `shop`. Unlike jest, a call
  to a function you didn't fake errors the trial instead of returning `undefined`, so nothing real
  slips through and nothing runs on a made-up value.

| The call is made by | Fake it with |
| --- | --- |
| the workflow's own code | `trial.mock` or `trial.mockFetch` |
| a [tool](/guide/tools) the workflow gives an agent | the same: tools run in the workflow's process |
| a command the workflow starts, such as `git push` | wrap the command in a module of your own, and mock that |
| an agent's own shell commands | can't be faked: `sandbox.network` limits where they may go |

So whatever a case needs to fake has to sit behind `fetch` or in a module of its own. That's why
refund-desk keeps the helpdesk and the shop in their own files.

Fakes are code you write and keep. A dataset like `decide`, which gives one stage its value and
stops after the stage it checks, needs none, so put most cases in a dataset like that.

## Evaluating one phase

A case can run one phase of a longer workflow, as `decide` does. In `setup`:

- **`stubStages`** gives each stage before the phase its value, so it doesn't run.
- **`stopAfterStage`** ends the run once the phase's last stage returns.
- **`trial.mockFetch`** and **`trial.mock`** fake what the phase's stages call, as they do
  anywhere in the workflow.

A workflow started by an [event](/guide/events) is run on a case by the event that starts it,
[below](#a-workflow-an-event-starts); a case covers its phases up to its first wait for another
event.

## A workflow an event starts

A workflow with [`events`](/guide/events) takes no `argv`: `setup` returns the event that starts
its run, as `awf emit` would send it. This one runs the `ci-fix` workflow from the events guide
on a failed CI job, and stops after its first fix:

<<< @/../examples/site/guide/evals/ci-fix/target.ts#setup

The lab checks the event against the workflow's `events` and `starts` and the event's schema.
The workflow gets it as `wf.started` and from its first wait, and `wf.runId` is the `runId` the
case gives, so a workflow that reads its subject from its run id reads the case's.

The trial is still an ordinary `awf run`, which no other event reaches and which never parks. A
wait for the next event is never answered, so a case covers the phase before the workflow's first
such wait, and `stopAfterStage` ends the run there. A case that runs on into one errors at once,
as the dataset's, rather than waiting out its limit, and so does a workflow whose agent has
`keepAlive`.
[What works in such a trial](/reference/awf-lab#event).

## Grading

`grading.ts` turns each trial record into facts, then grades them in three ways, cheapest first:

1. **`expect`**: facts with exact values, as above. A number can be given a range instead,
   `{ max: 3 }`.
2. **Your graders**: a rule that holds for every case, written once and listed in `grading.ts`'s
   `graders`. A **code grader** is a function: refund-desk's checks that a refund's reply names
   the amount paid. A **grader workflow** is a workflow, for what code can't decide: refund-desk's
   has three agents vote on whether the reply is polite.
3. **`must` and `must-not`**: sentences in one case's key, such as `the reply apologises for the
   chipped lid`. The lab's `sentences` grader, listed in `graders` with the harness and model to
   judge with, has three agents vote on each sentence, and the majority decides.

A trial passes when every grader that applies passes it. Graders run in the order listed, and
once one fails the trial the ones after it aren't run, so list the cheap ones first. A grader can
also report numbers instead of passing or failing, such as how many of the expected findings a
review found. [How to write each kind](/reference/awf-lab#graders).

## Several trials, one verdict

With `--trials {n}`, each case gets a **verdict** from its trials:

| Verdict | When |
| --- | --- |
| passed | every trial passed, or as many as `pass` asks, set in `grading.ts` or the case's key, such as `"2/3"` |
| failed | more than half of the trials failed |
| flaky | some trials passed and some failed, too few either way for the two above |
| unclear | anything else, such as a trial that errored |

A trial **errors** when it measures nothing about the workflow: `setup` threw, a function with
no fake was called, the agent's login was missing. An errored trial is never counted as a failure
of your workflow, and the report says whose it was.

The exit code makes this scriptable: 0 when every case passed, 1 when one failed, 3 for a flaky
or unclear case. [All the codes](/reference/awf-lab#exit-codes).

## Comparing two versions

Run the same cases on two versions side by side. Each version is a **column** of the report:

```sh
git worktree add ../desk-new-prompt                             # bun install there, change the prompt, bump the target's version
bun awf-lab run --dataset tricky --against ../desk-new-prompt  # your checkout, and that one
bun awf-lab run --dataset tricky --vary model=claude-haiku-5-5,claude-sonnet-5-6   # a column per value
```

`--against` runs another checkout of the project, whose `target.ts` must carry a different
`version`. `--vary` hands each value to `target.ts` as a parameter, `trial.params.model`, and
`target.ts` decides what it changes. Your checkout, under the first value, is the **reference**
that every other column is compared with.

Agents vary, so a column that passed one more case may not be better. What counts as better is
yours to say, in the dataset's `grading.ts`. This is the one in `tricky`, refund-desk's dataset of
twelve hard tickets:

<<< @/../examples/refund-desk/evals/tricky/grading.ts

Its `compare` reads: more cases passed, compared case by case, as long as the cost of a trial
doesn't go up by more than a cent. The report then compares each column with the reference.
`compare`'s **decision** is about a column, not a case:

- **better**, once the column has won at least six cases and the difference is large enough to
  show; **worse**, as soon as a loss shows, from five cases on;
- **tie**, when no difference showed by the end;
- **undecided**, when there isn't enough evidence yet. The reason says roughly how many more cases
  would settle it.

Undecided is a common answer, and an honest one. Evidence is counted in cases, not trials: ten
trials of one case are still one case. To decide sooner, add cases where the two versions might
differ. [Every option](/reference/awf-lab#compare).

## Not paying twice

- **Reuse.** The lab keeps every trial and reuses it while its `version`, the parameters, the
  sandbox and limits, and the case's input stay the same. It never looks at your code, so bump
  the target's `version` when a change should run the trials again: the minor, `1.0.0` to
  `1.1.0`, or a tag on a branch, `1.1.0-shorter-prompt`. Repeating a command costs nothing;
  `--fresh` runs every trial again.
- **Grading again.** Editing a key, `facts` or a grader changes no trial, so nothing runs again:
  `bun awf-lab score` grades the kept records with whatever changed. Each grader carries a
  version too: bump its minor when you change what it judges, so `score` grades with it again.
- **Asking first.** `run` and `score` print a plan with an estimate from earlier trials, and ask
  before they start. `--budget {usd}` stops starting trials once the estimates reach it.

[What is reused, and when](/reference/awf-lab#versions).

## Keeping the answer hidden

An agent that can read your repository could read a key. By default the lab runs each whole
trial inside one [srt](/guide/sandboxes) sandbox, called **the box**, where no key and no git
history can be read, and the network is closed but for what `sandbox.network` opens. Keep it for
any workflow whose agents work in your repository. Agents that read beyond it, such as a sibling
checkout, get those folders from `sandbox.read`, hidden in the same way.
`sandbox: { by: "workflow" }`, as refund-desk's `decide` sets, is for a workflow whose agents
touch no repository: the lab then only checks after each trial where they went.
[What the box reaches](/reference/awf-lab#the-box).

## Is the grader right?

A grade is only useful while it agrees with you. Mark trials yourself, and the report says how
often the lab agrees:

```sh
bun awf-lab report --case day-30                    # each trial, with its id
bun awf-lab label {trial id} --good
bun awf-lab label {trial id} --needs-work "declined a ticket that was in time"
```

The report marks the `sentences` grader "not checked against a person" until you have labelled
[enough](/reference/awf-lab#labels) of the trials it graded.

## More cases

- **From a trial**: `bun awf-lab case capture {trial id} --good` makes a new case from a trial's
  input, with `expect` drafted from its facts. Check the key, then delete its `draft: true`: a
  draft is never graded.
- **From a real run**: give `case capture` an `awf run` id, and the dataset's `capture.ts` turns
  that run's input into cases.
- **Checking a case**: `bun awf-lab case pin {trial id}` keeps a trial you judged right as the
  case's **known good record**, `key/good/record.json`. `bun awf-lab case check` then grades
  every case's known good record with no agent and no `setup`, in milliseconds. If one fails, the
  key or a grader is wrong, not the workflow. [How](/reference/awf-lab#known-good).

## Cases about one subject

Several cases often share their input: one merge request reviewed at each of its rounds, one
customer's history. Put what they share in the dataset's `shared/`, a folder per subject, keep the
case names flat, and have each case's key name its subject's folder:

```text
evals/review/
  shared/
    2803/                 everything the cases of merge request 2803 read
    2817/
  cases/
    2803-p9/
      input/input.json    what this case alone is given
      key.md              shared: [2803/]
    2817-p2/
```

```yaml
---
marker: lantern-copper-walrus
shared: [2803/]
---
```

The trial's case folder, `trial.dir`, then holds `2803/` with the case's own `input/` over it,
and the box shows the trial nothing else of `shared/`. A change to a file under `shared/2803/`
makes the kept trials of that subject's cases stale, as a change to their own input does. A key without `shared` gets
all of `shared/`, and `[]` none of it. [`shared`](/reference/awf-lab#key-md) takes a file or a
folder.

### A repository as input

A workflow that works in a git repository can't clone your checkout in the box, which hides its
`.git`. Give the subject a thin [bundle](https://git-scm.com/docs/git-bundle) instead: the
commits from where its branches meet, up to the base and each round's head. A bundle that starts
part-way has prerequisites, and `git clone` refuses it, so you make it from a copy marked shallow
at that commit, and the workflow fetches it into a repository marked the same way.

Make it once per subject, in your repository:

```sh
cut=$(git merge-base --octopus "$base" "$round1" "$round2")
tmp=$(mktemp -d)
git clone -q --bare --shared . "$tmp/repo.git"
git -C "$tmp/repo.git" update-ref refs/heads/base "$base"
git -C "$tmp/repo.git" update-ref refs/heads/round-1 "$round1"
git -C "$tmp/repo.git" update-ref refs/heads/round-2 "$round2"
echo "$cut" > "$tmp/repo.git/shallow"
git -C "$tmp/repo.git" bundle create "$PWD/evals/review/shared/2803/repo.bundle" base round-1 round-2
echo "$cut" > evals/review/shared/2803/shallow
rm -rf "$tmp"
```

The workflow, or `setup`, clones it under `trial.scratch`:

```sh
git init -q repo
cp {case folder}/2803/shallow repo/.git/shallow
git -C repo fetch -q {case folder}/2803/repo.bundle 'refs/heads/*:refs/heads/*'
git -C repo checkout -q round-2
```

`git diff base...HEAD` finds its merge-base there, and `git show base:{path}` reads the base's
files, with no other repository. The bundle holds the tree at that merge-base and the commits
after it, not the repository's history.

## The catches

- **`target.ts` loads the workflow only through `workflow: () => import(…)`.** A module imported
  at the top of `target.ts` loads before the fakes are in place, and they don't apply to it.
- **An agent's own commands can't be faked.** If a case needs to control a service, give it to
  the agent as a [tool](/guide/tools), not as a CLI.
- **The lab trusts your version.** A change to the workflow without a bump reuses trials made
  before it, but for a trial whose workflow threw, which always runs again. When in doubt,
  `--fresh`.
- **The model behind a name changes.** A provider can update the model a name such as
  `claude-sonnet-5-6` points to, so a kept trial is reused for 14 days only. `reuse.days` in
  `evals/awf-lab.config.ts` changes that.
- **Records hold real inputs and results.** Keep a dataset of private data in a private
  repository, and name it in `evals/awf-lab.local.json`, which git ignores.
  [The files](/reference/awf-lab#files).

## Read more

- [awf-lab reference](/reference/awf-lab): every command, file and rule.
- [Autoresearch](/guide/autoresearch): let an agent improve the workflow against these cases.
- [Glossary](/guide/glossary): each word these pages use, in a sentence or two, and what other tools call it.
- [refund-desk](https://github.com/romanlv/agentswf/tree/main/examples/refund-desk): three
  datasets, a code grader and a grader workflow.
