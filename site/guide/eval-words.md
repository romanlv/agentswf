---
title: Eval words
description: "A glossary of the words Evals, Autoresearch and the awf-lab reference use, each in a sentence or two, with a link to where it is explained in full."
---

# Eval words

The [Evals](/guide/evals) and [Autoresearch](/guide/autoresearch) pages use a handful of words
in a precise sense. This page says what each one means in plain terms, and links the page that
explains it in full. **The lab** is `awf-lab`, the command that runs evals. The words for workflows themselves, such as run, agent, turn and stage, are
on [How it works](/guide/how-it-works#the-words).

## The picture in one paragraph

You keep a set of **cases**, inputs whose right answer you know, written down in each case's
**key**. A **trial** runs your workflow on one case with a real agent and keeps a **trial
record** of what happened. **Grading** reads **facts** off that record and checks them against
the key. A case run several times gets one **verdict** from all its trials. To see whether a
change helps, you run two versions side by side, each a **column**, and **`compare`** makes a
**decision**: is one better? **Autoresearch** puts an agent, the **proposer**, in charge of
making changes, and keeps a change only when `compare` decides it is better.

```mermaid
flowchart LR
  A["case:<br/>input + key"] --> B["trial:<br/>your workflow, a real agent"]
  B --> C["trial record"]
  C --> D["facts"]
  D --> E["graders:<br/>pass or fail"]
  E --> F["verdict<br/>for the case"]
  F --> G["compare decides:<br/>is version B better than A?"]
```

## Cases and datasets

**Eval.** Running a workflow, with its real agents, on inputs whose right result you know, and
grading what it did. A [test](/guide/testing) scripts the agent and checks your code; an eval
checks the agent too. [Evals](/guide/evals).

**Case.** One input to the workflow, together with its key. A refund ticket and the order it is
about is one case. [A case](/reference/awf-lab#case-folder).

**Key.** What a good result looks like for one case, in its `key.md`. The agent never sees it.
[`key.md`](/reference/awf-lab#key-md).

**Input.** The files a case gives the trial, in its `input/` folder. A dataset's `shared/` holds
input every case gets, or the part its key names.

**Dataset.** A set of cases that are run and graded the same way: usually one folder with a
`target.ts`, a `grading.ts` and the cases. `--dataset` picks one. [Words](/reference/awf-lab#words).

**Eval folder, data folder.** The folder with `target.ts` and `grading.ts`, and the folder with the
cases. Usually they are one folder; a dataset kept elsewhere, such as private data, names the two
apart. [Files](/reference/awf-lab#files).

**Tags.** Words in a key, `tags: [damage]`, that the report groups cases by and `--tags` picks
them by.

**Target, `target.ts`.** How a case becomes a run of your workflow: which workflow, its
arguments, the fakes it needs, its sandbox and its limits. `defineTarget` makes one. This is the
lab's target, not `awf emit --target`.
[`target.ts`](/reference/awf-lab#target-ts).

**`grading.ts`.** How a trial is graded: which facts to read, which graders to run, and the
dataset's `compare`. [`grading.ts`](/reference/awf-lab#grading-ts).

**Draft.** A key marked `draft: true`, usually one the lab wrote for you. It is never graded
until you check it and remove the mark.

## Running

**Trial.** One run of the workflow on one case. `--trials 3` runs each case three times, because
an agent can answer the same input differently each time. Each trial has a **trial id**, which
`report --case` lists and `label` and `case pin` take.

**Lab run.** One `awf-lab run` command: every trial it ran, with its report. Each trial inside it
is an ordinary `awf run` of your workflow. `report` and `score` take a lab run's id; the JSON
calls it `labRun`, and a trial's id `trialId`.

**Limits.** How long each part of a trial may take, set in the target: `setup`, `workflow` (the
run itself) and `after` (evidence and cleanup), 10, 30 and 10 minutes unless set.
`--limit workflow=1h` changes one for a command.

**Trial record.** What a trial leaves behind for grading: what the workflow and each stage
returned, the calls the fakes took and the requests it made.
[The trial record](/reference/awf-lab#trial-record).

**Fake.** A stand-in for something the workflow calls, such as a shop's API, so a trial moves no
money and sends no email. `trial.mock` fakes a module, `trial.mockFetch` fakes `fetch`. The agent
itself is never faked. [Faking the world](/guide/evals#faking-the-world).

**Stubbed stage.** A stage that returns a value you give instead of running (`stubStages`), so a
trial can skip the steps it isn't testing. `stopAfterStage` ends the run after the stage you are
testing.

**Precondition.** Something `setup` checks with `trial.require` before the workflow runs, such
as a service being up. If it fails, the trial doesn't count against the workflow (it *errors*,
below), since it measured nothing about it. [The trial](/reference/awf-lab#trial).

**Plan.** What `run` and `score` print before they start: what will run, and an estimate from
earlier trials. They ask before going on; `--dry-run` shows the plan and stops.

**Evidence.** What `setup` asks to keep from the trial's folder before it is deleted, such as a
file the agent wrote or whether the tests pass, for graders to read.

**Report.** What `awf-lab run` prints at the end: the cases that didn't pass and why, then the
totals. `awf-lab report` shows it again. [The report](/reference/awf-lab#report).

## Grading

**Facts.** Plain values read off a trial record, such as `action: "refund"` or `amount: 24`.
Graders judge facts, not the raw record.

**`expect`.** The facts a key wants, with exact values or a range: `amount: { max: 3 }`. The
cheapest check, done by code.

**Run facts.** Facts the lab counts for you, whose names start with `_`, such as `_turns` (how
many turns the run took). [Run facts](/reference/awf-lab#run-facts).

**Grader.** Something that gives a trial its own verdict (passed, failed or undecided) or numbers. There are three kinds:

- a **code grader**, a function you write for a rule code can check;
- a **grader workflow**, a workflow whose agents judge what code can't, such as whether a reply
  is polite;
- the lab's **`sentences`** grader, which has several agents vote on each `must` and `must-not`
  sentence in a key.

[Grading](/guide/evals#grading).

**`must`, `must-not`.** Sentences in a key that must or must not hold of the result, such as
"the reply apologises for the chipped lid". Agents judge them, because no exact value would.

**Voters.** The agents the `sentences` grader asks about each sentence. The majority decides;
with no majority the sentence is **unsettled**. A grader workflow decides in its own way.

**Manual grader.** A grader marked `manual: true`: it runs only under `score --grader {name}`,
and never decides a verdict. It is how you try a second judge on trials you already have.

**Graded by numbers.** A trial whose graders give scores instead of pass or fail, such as how
many of the known bugs a review found.

## Results

A trial ends with one **trial outcome**, not to be confused with a turn's outcome on How it
works: the first row below that applies. A case ends with one **verdict** from all its trials.

| Trial outcome | Means |
| --- | --- |
| leaked | the agent could have seen the key, so the trial doesn't count |
| errored | the trial measured nothing about the workflow, such as a missing login or a fake that wasn't set up. Never counted against your workflow |
| stopped | the workflow stopped itself with `wf.stop`; counts as failed |
| failed | a check or grader failed it, or the workflow failed or timed out |
| undecided | a grader couldn't tell. Not `compare`'s undecided, which is about a column |
| passed | every grader with a verdict passed it |
| graded by numbers | the graders gave scores only |
| not graded | no grader applies, or the key is a draft |

| Case verdict | Means |
| --- | --- |
| passed | enough of its trials passed, all of them unless the **pass bar** says fewer, such as `"2/3"` |
| failed | more than half of its trials failed |
| flaky | some passed and some failed, too few either way for passed or failed |
| unclear | anything else, such as a trial that errored |

[Outcomes, verdicts and exit codes](/reference/awf-lab#outcomes).

**Pass bar.** `pass` in a key or `grading.ts`, such as `"2/3"`: how many of a case's trials
must pass for its verdict to be passed. All of them unless set.

**Known failing.** A case you expect to fail for now, marked `known-failing: true`. It doesn't
turn the exit code red, and the report says when it starts passing.

## Reading the report's numbers

```text
rate: 2/3 cases passed, 95% CI 21–94% · mean per case 83%, 95% CI 12–100% · pass^2 2/3 · pass@2 3/3
```

**Cases passed.** How many cases got the verdict passed. Cases are what count, not trials: ten
trials of one case are still one case.

**The interval** (`95% CI 21–94%`). The range the real pass rate probably lies in, given how few
cases there are. With three cases it is wide; more cases narrow it.

**Mean per case.** Each case's share of passing trials, averaged over the cases.

**pass^k.** Cases whose `k` trials all passed: does it get this right every time?

**pass@k.** Cases where at least one of `k` trials passed: can it get this right at all?

**Estimated cost.** What a trial's tokens would cost at list prices. It is for comparing two
versions, not your bill. [Cost](/guide/cost).

## Comparing versions

**Column.** One version of your code under one set of settings, shown as a column of the report.
`--against ../other-checkout` adds a column for another checkout, and `--vary model=a,b` a column
per value. [Comparing two versions](/guide/evals#comparing-two-versions).

**Reference.** The first column: your own checkout, under the first value of each `--vary`.
Every other column is compared with it.

**Parameter.** A setting `target.ts` declares, such as `model`, that `--vary` can change per
column.

**`compare`.** The rule in `grading.ts` that says what "better" means for this dataset, for
example "more cases passed, as long as a trial doesn't cost more than a cent more".
[`compare`](/reference/awf-lab#compare).

**Paired.** Compared case by case: each case's result in one column against the same case in
the other. It tells two versions apart with fewer cases than comparing two totals would.

**Metric.** A number `compare` looks at: `passed`, `cost`, `seconds`, or a number a grader
reports. The **primary** metric decides; a **guard** is one that may not get worse by more than a
margin.

**Win, lose a case.** A column wins a case when it does better there than the reference on the
primary metric, and loses it when it does worse.

**Decision: better, worse, tie, undecided.** What `compare` says of a column, not of a case: a
case gets a verdict, a column a decision. **Better** needs the column to win enough cases, six by
default (`minWon`). **Worse** is said as soon as the column is shown to do worse, from five cases
on. **Tie** means no difference showed. **Undecided** means there isn't enough evidence yet, and is
a common, honest answer.

## Keeping it honest

**The box.** The lab's own [srt](/guide/sandboxes) sandbox, in which each whole trial runs by default. Inside it the
agent can't read keys, other cases or git history, and the network is closed but for what you
open. [Keeping the answer hidden](/guide/evals#keeping-the-answer-hidden).

**`by: "workflow"`.** The other choice: the agents run in the sandboxes your workflow gives
them, and the lab only checks after each trial which network hosts they reached. Meant for agents that touch no
repository.

**Marker.** A few random words the lab writes into each key. If they turn up where the trial
ran, the agent may have read the key, and the trial is leaked.

**Label.** Your mark on a trial, good or needs work. The report then says how often each
judging grader agrees with you. [Is the grader right?](/guide/evals#is-the-grader-right).

**Known good record.** A trial record you vouch for, kept with the case. `case check` grades it
with no agent and without its agent graders, in milliseconds: if it fails, the key or a grader is wrong, not the workflow.
`case pin` makes one from a trial. [Known good records](/reference/awf-lab#known-good).

**Capture.** Making a new case from a trial or a real run (`case capture`), with its key drafted
from what happened.

## Not paying twice

**Version.** A number in the target, such as `1.2.0`, that says when kept trials are out of
date. The lab never looks at your code, so bump the version when a change should run trials
again. Graders carry a version too. [Versions and reuse](/reference/awf-lab#versions).

**Pre-release tag.** A name after the version, such as `1.3.0-shorter-prompt`, for a change on a
branch, so two branches don't share trials.

**Reuse.** Running the same command twice runs nothing new: the lab reuses a kept trial while its
version, settings and case are the same, for up to 14 days. `--fresh` runs every trial again.

**`score`.** Grade the kept trial records again, after you change a key or a grader, without
running any trial.

**Budget.** `--budget {usd}` stops a command from starting more trials once the estimates add up
to it.

**Store.** The folder on your machine where the lab keeps every lab run, trial record, grade and
label. **Records** is an optional copy of what grading needs, kept in your repository so others
can reuse the trials. [What is kept](/reference/awf-lab#store).

## Autoresearch

**Autoresearch, the loop.** An agent improves your workflow for you: it proposes a change, the
lab tests it on your cases, and the change is kept only if `compare` calls it better.
[Autoresearch](/guide/autoresearch).

**Loop entry.** The loop's settings in `evals/awf-lab.config.ts`: which dataset, which brief, and
which files it may edit. [The loop](/reference/awf-lab#loop).

**Proposer.** The agent that reads the results and changes a copy of your code.

**Brief.** A short note for the proposer: what to improve and what you already know about the
problem.

**Try.** One step of the loop: one change, tested against the best version so far.
`--tries` says how many one command makes. A try's `outcome` is kept, discarded, refused or
failed; a try that ran also carries `compare`'s `decision`, which is why it was kept or
discarded. Most tries are discarded, and that is the loop working.

**Hypothesis.** What the proposer says with each change: what it changed, why, and what it
expects to happen.

**The start.** Your code as it was when the loop began. **The best version so far** is the start
plus every change kept since; each try builds on it.

**`edit`.** The files a try may change (`allow`) and may not (`deny`). Code enforces it, and
`evals/` is always off limits, so a try changes the workflow, never how it is measured.

**Scope check.** The check, by code, before a try runs: did it change only allowed files, and
not copy a key into the code, and did it change anything at all? A try that fails it is refused.

**Tuning cases.** The cases the proposer sees results for: every case not held out. Their
results, facts, grades and reasons are its **feedback**.

**Held-out cases** (`holdout: true`). Cases the proposer never sees. A change can learn the
tuning cases instead of the task, the way a student can memorise last year's exam, so the
held-out cases check it once at the end with `loop final`.
[Why some cases are held out](/guide/autoresearch#why-some-cases-are-held-out).

**The spread.** Before the first try, the loop runs your unchanged code twice. A case whose
result differs between the two changes by luck alone, so a try that wins only such cases was
probably lucky. [Measuring the noise first](/guide/autoresearch#measuring-the-noise-first).

**Room.** Whether a change could be kept at all. A change can only win cases your code doesn't
already pass every time, so with too few of those the loop stops before its first try.

**Stall.** Three tries in a row that kept nothing, within one command. The command stops so you
can look at them; run it again and the loop goes on.

**`loop final`.** The last check: the kept code against your original code, on the held-out
cases.

**`loop patch`.** The kept change as a patch to your code, for you to review and apply.

**Allowance.** `--allowance {pct}` pauses the loop once you have used that percentage of your
subscription's current usage limit, 90% unless set.
