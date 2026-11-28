---
title: Autoresearch
description: "Letting an agent improve a workflow: it proposes a change, the lab tests the change on your cases against the best version so far, and keeps it only when it is shown better."
---

# Autoresearch

Improving a workflow by hand is a loop: read the failures, change a prompt, run the cases again,
keep the change if it helped. `awf-lab loop` runs that loop for you. An agent, the **proposer**,
reads how the workflow did on your [eval](/guide/evals) cases and changes a copy of your code.
The lab runs the copy against the best version so far and keeps the change only when the
dataset's `compare` says it is better. You get the result back as a patch to review.

## What it needs

- **A dataset with a `compare`** in its `graders.ts`. That rule is the only judge of a change:
  see [Comparing two versions](/guide/evals#comparing-two-versions).
- **Held-out cases**, listed as `holdout` in `dataset.json`. The proposer never sees them
  ([why](#why-some-cases-are-held-out)).
- **[The box](/guide/evals#keeping-the-answer-hidden)**, `"sandbox": { "lab": "srt" }`. The
  proposer and every trial run inside it.
- **Room to improve.** A change wins a case when it does better there than the best version so
  far, so it can only win cases the workflow gets wrong now. By default, `compare` calls a change
  better only after it wins at least six cases. If the workflow already passes 9 cases of 10,
  there aren't enough left to win, and no change can be kept.
- **A program**: a short brief for the proposer, saying what to improve and what it may change.

refund-desk's `tricky` dataset has all of these: twelve hard tickets, two of them held out, and
this program:

<<< @/../examples/refund-desk/evals/tricky/program.md

Start a loop with a name, the program, a budget of $5, and up to ten tries:

```sh
bunx awf-lab loop desk --dataset tricky --program evals/tricky/program.md --budget 5 --rounds 10
```

`--rounds` is how many tries this command makes; without it, you get one. Running
`bunx awf-lab loop desk` again later goes on from where it stopped.

## One try

```mermaid
flowchart TD
  A["run the best version so far<br/>on the tuning cases"] --> B["the proposer reads the results<br/>and changes a copy of the code"]
  B --> C{"scope check:<br/>nothing under evals/,<br/>no key copied in"}
  C -- refused --> A
  C -- ok --> D["run the copy and the best version<br/>side by side, case by case"]
  D --> E{"compare"}
  E -- better --> F["the copy is the new best"]
  E -- "tie, worse, undecided" --> G["discarded"]
  F --> A
  G --> A
```

1. **The feedback.** The best version so far runs on the **tuning cases**, every case but the
   held-out ones. Trials it already ran are reused, so this usually costs nothing.
2. **The proposal.** The proposer gets your program, each tuning trial's facts, grades and
   reasons, and every earlier try with what was decided about it. It changes a copy of your code
   and states one hypothesis: what it changed, why, and what it predicts.
3. **The scope check.** Before anything runs, code checks the change. A try is refused if it
   changed `evals/` or `node_modules`, copied a key's marker or text into the code, wrote a file
   git ignores, or changed nothing.
   What the program says the proposer may change is a request to it, and isn't checked.
4. **The test.** The copy and the best version run side by side, case by case, until `compare`
   can decide. If the copy is better it becomes the new best. Anything else, undecided included,
   is discarded.

Each try starts from the best version so far, so kept changes add up.

## Why some cases are held out

A change can learn the tuning cases instead of the task, the way a student can memorise last
year's exam. The proposer sees only the tuning cases. When the loop is done, check the kept code
once on the cases it never saw, then take the change:

```sh
bunx awf-lab loop desk --final --budget 2     # the kept code against your original code, on the held-out cases
bunx awf-lab loop desk --patch > desk.patch   # the kept code, as a patch to your original code
git apply desk.patch
```

`--final` is a comparison like any other, on far fewer cases, so it often ends undecided. With
only a few held-out cases, read their trials in its report instead: they should pass about as
often as the tuning cases do. If they pass much less often, the change learned the tuning cases.
Review the patch as you would any change.

## Measuring the noise first

Before the first try, the loop runs your unchanged code twice on the tuning cases. A case whose
result differs between two runs of the same code changes by luck alone. The proposer is told
which cases those are, and each try's verdict says how many of the cases it won or lost were
among them. A try whose wins are all on such cases was probably lucky, not better. `--no-spread`
skips this run.

The same run tells whether a try could be kept at all. A try is better only once it wins enough
cases, six with `better.paired` unless `minWon` says, and it can win only a case your code
doesn't already pass every time. When too few are left, the loop stops here, before any try,
and says how many it has and needs: the dataset needs more cases the workflow fails.

## When it stops

- **The budget.** `--budget {usd}` is required. The loop adds up the estimates of every trial and
  every proposal, and starts nothing past it.
- **Three tries in a row that kept nothing**, within one command. The command stops so you can
  look at them. Run it again and the loop goes on.
- **The rounds**, when `--rounds` tries are done.
- **A [precondition](/reference/awf-lab#env-ts) that fails** in two cases in a row, such as a
  service the cases need being down. Once it holds again, run the loop again.

A resume keeps the loop's starting settings, and a new `--budget` replaces its cap.
`--allowance {pct}` pauses the loop while your harness plan's current usage window is that full,
90% unless set; `--allowance off` never pauses.

## What to expect

Most tries are discarded, and that is the loop working. A change is kept only when the difference
shows across cases, and agents vary from run to run. What helps a loop keep something:

- **More cases that the workflow sometimes fails.** Cases it always passes can't tell two
  versions apart.
- **A program that names the problem.** "The agent under-counts when a customer reports a whole
  set broken" gives the proposer more to work with than "improve the prompt".
- **A `compare` that measures what you care about.** The loop optimises exactly that rule, and
  nothing else.

## The catches

- **The proposer reads the tuning keys**, through the grades it is shown. That is how it learns.
  The held-out cases are what keep it honest, so don't tune on them by hand either.
- **A loop's dataset is fixed.** After a change to the holdout or `graders.ts`, or with a tuning
  case removed, the loop refuses to resume, because its tries would no longer be judged alike.
  Start a new loop.
- **The code is a copy.** The loop works on its own copy of your repository, as it was when the
  loop started. Changes you make to your checkout afterwards don't reach it.

## Read more

- [Evals](/guide/evals): cases, graders and `compare`, which the loop is built on.
- [awf-lab reference: the loop](/reference/awf-lab#loop): its flags and the files it keeps.
