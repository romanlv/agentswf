---
title: Glossary
description: "Every word the Evals, Autoresearch and awf-lab pages use, in a sentence or two, with what other eval tools call it and a link to where it is explained in full."
---

# Glossary

The words [Evals](/guide/evals), [Autoresearch](/guide/autoresearch) and the
[awf-lab reference](/reference/awf-lab) use, each in a sentence or two. *Elsewhere* names what
other eval tools and papers call the same thing. **The lab** is `awf-lab`, the command that runs
evals. Run, agent, turn and stage are on [How it works](/guide/how-it-works#the-words).

## In one paragraph

A **case** is an input whose right answer you know, written in its **key**. A **trial** runs your
workflow on one case with a real agent and leaves a **trial record**. **Grading** reads **facts**
off the record and checks them against the key. A case run several times gets one **verdict**
from all its trials. To test a change, you run two versions as two **columns**, and `compare`
makes a **decision**: is one better? **Autoresearch** lets an agent make the changes and keeps
one only when `compare` says it is better.

```mermaid
flowchart TD
  subgraph run
    direction LR
    A["case:<br/>input + key"] --> B["trial:<br/>your workflow, a real agent"] --> C["trial record"]
  end
  subgraph grade
    direction LR
    D["facts"] --> E["graders:<br/>pass or fail"] --> F["verdict<br/>for the case"]
  end
  run --> grade
  grade --> G["compare decides:<br/>is version B better than A?"]
```

## Cases and datasets

**Eval.** Running your workflow with real agents on inputs whose right result you know, and
grading what it did. A [test](/guide/testing) scripts the agent and checks your code; an eval
checks the agent too. [Evals](/guide/evals).

**Case.** One input together with its key, such as a refund ticket and the order it is about.
*Elsewhere:* example, sample, test case. [A case](/reference/awf-lab#case-folder).

**Key.** What a good result looks like for one case, in `key.md`. The agent never sees it.
*Elsewhere:* expected output, ground truth, reference answer. [`key.md`](/reference/awf-lab#key-md).

**Input.** The files a case gives the trial, in its `input/` folder. A dataset's `shared/` holds
input every case gets, or the part a key names.

**Dataset.** Cases that are run and graded the same way: usually one folder with `target.ts`,
`grading.ts` and the cases. `--dataset` picks one. *Elsewhere:* eval set, suite, benchmark.
[Words](/reference/awf-lab#words).

**Eval folder, data folder.** The folder with `target.ts` and `grading.ts`, and the folder with
the cases. Usually one folder; they are apart when the data is kept elsewhere, such as private
data. [Files](/reference/awf-lab#files).

**Tags.** Words in a key, `tags: [damage]`. The report groups cases by them and `--tags` picks
them.

**Target, `target.ts`.** How a case becomes a run of your workflow: which workflow, its
arguments, its fakes, its sandbox and its limits, made with `defineTarget`. Not
`awf emit --target`. *Elsewhere:* task, solver, the system under test.
[`target.ts`](/reference/awf-lab#target-ts).

**`grading.ts`.** Which facts to read, which graders to run, and the dataset's `compare`.
[`grading.ts`](/reference/awf-lab#grading-ts).

**Draft.** A key marked `draft: true`, usually one the lab wrote. It isn't graded until you check
it and remove the mark.

## Running

**Trial.** One run of the workflow on one case. An agent can answer the same input differently
each time, so `--trials 3` runs each case three times. `report --case` lists each trial's
**trial id**, which `label` and `case pin` take. *Elsewhere:* attempt, epoch, rollout, sample.

**Lab run.** One `awf-lab run` command: every trial it ran, and its report. Each trial is an
ordinary `awf run` of your workflow. `report` and `score` take a lab run's id; the JSON calls it
`labRun`, and a trial's id `trialId`. *Elsewhere:* experiment, eval run.

**Limits.** How long each part of a trial may take, set in the target: `setup` (10 minutes),
`workflow`, the run itself (30) and `after`, evidence and cleanup (10). `--limit workflow=1h`
changes one for a command.

**Trial record.** What a trial leaves for grading: what the workflow and each stage returned,
the calls the fakes took and the requests it made. *Elsewhere:* transcript, trace, log.
[The trial record](/reference/awf-lab#trial-record).

**Fake.** A stand-in for something the workflow calls, such as a shop's API, so a trial moves no
money and sends no email. `trial.mock` fakes a module, `trial.mockFetch` fakes `fetch`. The agent
is never faked. *Elsewhere:* mock, stub. [Faking the world](/guide/evals#faking-the-world).

**Stubbed stage.** A stage that returns a value you give instead of running (`stubStages`), so a
trial skips the steps it isn't testing. `stopAfterStage` ends the run after the stage under test.

**Precondition.** Something `setup` checks with `trial.require` before the workflow runs, such as
a service being up. If it fails, the trial *errors* and doesn't count against the workflow.
[The trial](/reference/awf-lab#trial).

**Evidence.** What `setup` asks to keep from the trial's folder before it is deleted, such as a
file the agent wrote, for graders to read.

**Plan.** What `run` and `score` print before they start: what will run, and an estimate from
earlier trials. They ask before going on; `--dry-run` stops after the plan.

**Report.** What `awf-lab run` prints at the end: the cases that didn't pass and why, then the
totals. `awf-lab report` shows it again. [The report](/reference/awf-lab#report).

## Grading

**Facts.** Plain values read off a trial record, such as `action: "refund"` or `amount: 24`.
Graders judge facts, not the raw record.

**`expect`.** The facts a key wants, exact or as a range: `amount: { max: 3 }`. The cheapest
check, done by code. *Elsewhere:* assertions.

**Run facts.** Facts the lab counts for you, named with a leading `_`, such as `_turns`.
[Run facts](/reference/awf-lab#run-facts).

**Grader.** Something that gives a trial its own verdict (passed, failed or undecided) or
numbers. *Elsewhere:* scorer, evaluator, judge. Three kinds:

- a **code grader**, a function you write, for a rule code can check;
- a **grader workflow**, whose agents judge what code can't, such as whether a reply is polite;
- the lab's **`sentences`** grader, where several agents vote on each `must` and `must-not`
  sentence in a key.

[Grading](/guide/evals#grading).

**`must`, `must-not`.** Sentences in a key that must or must not hold, such as "the reply
apologises for the chipped lid". Agents judge them, because no exact value would do.
*Elsewhere:* rubric, criteria.

**Voters.** The agents the `sentences` grader asks about each sentence. The majority decides;
with no majority the sentence is **unsettled**. *Elsewhere:* LLM-as-judge, a jury or panel of
judges.

**Manual grader.** A grader marked `manual: true`. It runs only under `score --grader {name}` and
never decides a verdict: a way to try a second judge on trials you already have.

**Graded by numbers.** A trial whose graders give scores instead of pass or fail, such as how
many of the known bugs a review found.

## Results

A trial ends with one **trial outcome**, the first row that applies. It is not a turn's outcome
on How it works.

| Trial outcome | Means |
| --- | --- |
| leaked | the agent could have seen the key; the trial doesn't count |
| errored | it measured nothing about the workflow, such as a missing login or a fake not set up; never counted against it |
| stopped | the workflow stopped itself with `wf.stop`; counts as failed |
| failed | a check or grader failed it, or the workflow failed or timed out |
| undecided | a grader couldn't tell (not `compare`'s undecided, which is about a column) |
| passed | every grader with a verdict passed it |
| graded by numbers | the graders gave scores only |
| not graded | no grader applies, or the key is a draft |

A case gets one **verdict** from all its trials:

| Case verdict | Means |
| --- | --- |
| passed | enough trials passed: all of them, unless the pass bar says fewer |
| failed | more than half failed |
| flaky | some passed and some failed, too few either way |
| unclear | anything else, such as a trial that errored |

[Outcomes, verdicts and exit codes](/reference/awf-lab#outcomes).

**Pass bar.** `pass` in a key or `grading.ts`, such as `"2/3"`: how many trials must pass for the
case to pass. All of them unless set. *Elsewhere:* threshold.

**Known failing.** A case marked `known-failing: true`, expected to fail for now. It doesn't turn
the exit code red, and the report says when it starts passing. *Elsewhere:* expected failure,
xfail.

## Reading the report's numbers

```text
rate: 2/3 cases passed, 95% CI 21–94% · mean per case 83%, 95% CI 12–100% · pass^2 2/3 · pass@2 3/3
```

**Cases passed.** Cases with the verdict passed. Cases count, not trials: ten trials of one case
are still one case. *Elsewhere:* pass rate, accuracy.

**The interval** (`95% CI 21–94%`). The range the real pass rate probably lies in, given how few
cases there are. More cases narrow it. *Elsewhere:* confidence interval, error bars.

**Mean per case.** Each case's share of passing trials, averaged over the cases.

**pass^k.** Cases whose `k` trials all passed: does it get this right every time?

**pass@k.** Cases where at least one of `k` trials passed: can it get this right at all?

**Estimated cost.** What a trial's tokens would cost at list prices, for comparing two versions,
not your bill. [Cost](/guide/cost).

## Comparing versions

**Column.** One version of your code under one set of settings, a column of the report.
`--against ../other-checkout` adds another checkout, `--vary model=a,b` a column per value.
*Elsewhere:* variant, arm. [Comparing two versions](/guide/evals#comparing-two-versions).

**Reference.** The first column: your own checkout, with the first value of each `--vary`. Every
other column is compared with it. *Elsewhere:* baseline, control.

**Parameter.** A setting `target.ts` declares, such as `model`, that `--vary` can change per
column.

**`compare`.** The rule in `grading.ts` for what "better" means here, such as "more cases
passed, as long as a trial doesn't cost more than a cent more".
[`compare`](/reference/awf-lab#compare).

**Paired.** Compared case by case: each case in one column against the same case in the other.
It tells two versions apart with fewer cases than comparing totals. *Elsewhere:* paired test,
A/B test on the same examples.

**Metric.** A number `compare` looks at: `passed`, `cost`, `seconds`, or one a grader reports.
The **primary** metric decides; a **guard** may not get worse by more than a margin.
*Elsewhere:* guardrail metric.

**Win, lose a case.** A column wins a case when it does better there than the reference on the
primary metric, and loses it when it does worse.

**Decision.** What `compare` says of a column: a case gets a verdict, a column a decision.
**Better** needs the column to win enough cases, six by default (`minWon`). **Worse** is said as
soon as the column is shown to be worse, from five cases on. **Tie**: no difference showed.
**Undecided**: not enough evidence yet, a common and honest answer. *Elsewhere:* a significance
test's result.

## Keeping it honest

**The box.** The lab's own [srt](/guide/sandboxes) sandbox, which each whole trial runs in by
default. Inside it the agent can't read keys, other cases or git history, and the network is
closed except what you open. [Keeping the answer hidden](/guide/evals#keeping-the-answer-hidden).

**`by: "workflow"`.** The agents run in the sandboxes your workflow gives them, and the lab only
checks afterwards which network hosts they reached. For agents that touch no repository.

**Marker.** A few random words the lab writes into each key. If they turn up where the trial ran,
the agent may have read the key, and the trial is leaked. *Elsewhere:* canary string; leaking is
contamination.

**Label.** Your mark on a trial, good or needs work. The report then says how often each judging
grader agrees with you. *Elsewhere:* human label, annotation.
[Is the grader right?](/guide/evals#is-the-grader-right).

**Known good record.** A trial record you vouch for, kept with the case. `case check` grades it
in milliseconds, with no agent and no agent graders: if it fails, the key or a grader is wrong,
not the workflow. `case pin` makes one from a trial. *Elsewhere:* golden file, snapshot.
[Known good records](/reference/awf-lab#known-good).

**Capture.** Making a new case from a trial or a real run (`case capture`), with its key drafted
from what happened.

## Not paying twice

**Version.** A number in the target, such as `1.2.0`, that says when kept trials are out of date.
The lab never reads your code, so bump it when a change should run trials again. Graders have one
too. [Versions and reuse](/reference/awf-lab#versions).

**Pre-release tag.** A name after the version, such as `1.3.0-shorter-prompt`, so two branches
don't share trials.

**Reuse.** The same command twice runs nothing new: a kept trial is reused while its version,
settings and case are the same, for up to 14 days. `--fresh` runs every trial again.
*Elsewhere:* caching.

**`score`.** Grade the kept trial records again after you change a key or a grader, without
running a trial. *Elsewhere:* rescoring.

**Budget.** `--budget {usd}` stops a command from starting more trials once the estimates add up
to it.

**Store.** The folder on your machine where the lab keeps every lab run, trial record, grade and
label. **Records** is an optional copy of what grading needs, kept in your repository so others
can reuse the trials. [What is kept](/reference/awf-lab#store).

## Autoresearch

**Autoresearch, the loop.** An agent improves your workflow: it proposes a change, the lab tests
it on your cases, and the change is kept only if `compare` calls it better. *Elsewhere:*
hill-climbing, automated prompt optimisation. [Autoresearch](/guide/autoresearch).

**Loop entry.** The loop's settings in `evals/awf-lab.config.ts`: which dataset, which brief and
which files it may edit. [The loop](/reference/awf-lab#loop).

**Proposer.** The agent that reads the results and changes a copy of your code. *Elsewhere:*
optimiser.

**Brief.** A short note for the proposer: what to improve and what you already know.

**Try.** One step of the loop: one change, tested against the best version so far. `--tries`
says how many one command makes. Its `outcome` is kept, discarded, refused or failed; a try that
ran also has `compare`'s `decision`, the reason it was kept or discarded. Most are discarded,
and that is the loop working. *Elsewhere:* iteration, candidate.

**Hypothesis.** What the proposer says with each change: what it changed, why, and what it
expects.

**The start, the best version so far.** Your code when the loop began, and the start plus every
change kept since. Each try builds on the best version so far. *Elsewhere:* the incumbent or
champion.

**`edit`.** The files a try may change (`allow`) and may not (`deny`). Code enforces it, and
`evals/` is always off limits, so a try changes the workflow, never how it is measured.

**Scope check.** Code checks a try before it runs: only allowed files changed, no key copied into
the code, and something changed at all. A try that fails it is refused.

**Tuning cases.** The cases whose results the proposer sees: every case not held out. Their
results, facts, grades and reasons are its **feedback**. *Elsewhere:* training set, dev set.

**Held-out cases** (`holdout: true`). Cases the proposer never sees. A change can learn the
tuning cases instead of the task, the way a student memorises last year's exam, so `loop final`
checks the held-out cases once at the end. *Elsewhere:* test set; learning the tuning cases is
overfitting. [Why some cases are held out](/guide/autoresearch#why-some-cases-are-held-out).

**The spread.** Before the first try, the loop runs your unchanged code twice. A case whose
result differs between the two changes by luck alone, so a try that wins only such cases was
probably lucky. *Elsewhere:* noise floor, run-to-run variance.
[Measuring the noise first](/guide/autoresearch#measuring-the-noise-first).

**Room.** Whether a change could be kept at all. A change can only win cases your code doesn't
already pass every time; with too few of those the loop stops before its first try.
*Elsewhere:* headroom.

**Stall.** Three tries in a row that kept nothing, within one command. The command stops so you
can look; run it again and the loop goes on.

**`loop final`.** The last check: the kept code against your original code, on the held-out
cases.

**`loop patch`.** The kept change as a patch, for you to review and apply.

**Allowance.** `--allowance {pct}` pauses the loop once you have used that share of your
subscription's current usage limit, 90% unless set.
