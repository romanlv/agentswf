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

- **A dataset with a `compare`** in its `grading.ts`. That rule is the only judge of a change:
  see [Comparing two versions](/guide/evals#comparing-two-versions).
- **Held-out cases**, each with `holdout: true` in its key. The proposer never sees them
  ([why](#why-some-cases-are-held-out)).
- **[The box](/guide/evals#keeping-the-answer-hidden)**, the lab's own sandbox, which a
  `target.ts` uses unless it says `by: "workflow"`. The proposer and every trial run inside it.
- **Room to improve.** A change wins a case when it does better there than the best version so
  far, so it can only win cases the workflow gets wrong now. By default, `compare` calls a change
  better only after it wins at least six cases. If the workflow already passes 9 cases of 10,
  there aren't enough left to win, and no change can be kept.
- **A brief**: a short note for the proposer, saying what to improve and what is known about the
  problem.
- **A loop entry** in `evals/awf-lab.config.ts`, naming the dataset, the brief, and the files a
  try may edit.

refund-desk's `tricky` dataset has all of these: twelve hard tickets, two of them held out, and
this brief:

<<< @/../examples/refund-desk/evals/tricky/brief.md

Its loop, `desk`, is an entry of the project's config:

<<< @/../examples/refund-desk/evals/awf-lab.config.ts

`edit` is checked by code: a try may change a file only if `allow` matches it and `deny` doesn't.
The proposer is shown both lists. `evals/`, installs and files git ignores are always out of
reach, so a try changes the workflow, never how it is measured.

Start the loop with a budget of $5 and up to ten tries:

```sh
bun awf-lab loop run desk --budget 5 --tries 10
```

`--tries` is how many tries this command makes; without it, you get one. Running
`bun awf-lab loop run desk --budget 5` again later goes on from where it stopped.
`bun awf-lab config --loop desk` shows everything the loop resolves to.

## One try

```mermaid
flowchart TD
  A["run the best version so far<br/>on the tuning cases"] --> B["the proposer reads the results<br/>and changes a copy of the code"]
  B --> C{"scope check:<br/>only files edit allows,<br/>no key copied in"}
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
2. **The proposal.** The proposer gets your brief, each tuning trial's facts, grades and
   reasons, and every earlier try with its outcome (kept, discarded, refused or failed) and
   `compare`'s decision. It changes a copy of your code and states one hypothesis: what it
   changed, why, and what it predicts.
3. **The scope check.** Before anything runs, code checks the change. A try is refused if it
   changed a file `edit` doesn't allow, anything under `evals/` or in `node_modules`, or a file git
   ignores; if it copied a key's marker or text into the code; or if it changed nothing.
4. **The test.** The copy and the best version run side by side, case by case, until `compare`
   can decide. If the copy is better it becomes the new best. Anything else, undecided included,
   is discarded.

Each try starts from the best version so far, so kept changes add up.

## Why some cases are held out

A change can learn the tuning cases instead of the task, the way a student can memorise last
year's exam. The proposer sees only the tuning cases. When the loop is done, check the kept code
once on the cases it never saw, then take the change:

```sh
bun awf-lab loop final desk --budget 2       # the kept code against your original code, on the held-out cases
bun awf-lab loop patch desk > desk.patch     # the kept code, as a patch to your original code
git apply desk.patch
```

`loop final` is a comparison like any other, on far fewer cases, so it often ends undecided. With
only a few held-out cases, read their trials in its report instead: they should pass about as
often as the tuning cases do. If they pass much less often, the change learned the tuning cases.
Review the patch as you would any change.

## Measuring the noise first

Before the first try, the loop runs your unchanged code twice on the tuning cases. A case whose
result differs between two runs of the same code changes by luck alone. The proposer is told
which cases those are, and each try's reason says how many of the cases it won or lost were
among them. A try whose wins are all on such cases was probably lucky, not better.
`spread: false` in the loop's entry skips this run.

The same run tells whether a try could be kept at all. A try is better only once it wins enough
cases, six with `better.paired` unless `minWon` says, and it can win only a case your code
doesn't already pass every time. When too few are left, the loop stops here, before any try,
and says how many it has and needs: the dataset needs more cases the workflow fails.

## When it stops

- **The budget.** `--budget {usd}` is required on `loop run` and `loop final`. It caps that
  command: the command adds up the estimates of every trial, grade and proposal it starts, and
  starts nothing past it. The loop keeps no budget of its own; `report --loop desk` gives its
  total so far.
- **Three tries in a row that kept nothing**, within one command. The command stops so you can
  look at them. Run it again and the loop goes on.
- **The count**, once the command has made its `--tries` tries.
- **A [precondition](/reference/awf-lab#trial) that fails** in two cases in a row, such as a
  service the cases need being down. Once it holds again, run the loop again.

`--allowance {pct}` pauses the loop while your harness plan's current usage window is that full,
90% unless set; `--allowance off` never pauses.

## What to expect

Most tries are discarded, and that is the loop working. A change is kept only when the difference
shows across cases, and agents vary from run to run. What helps a loop keep something:

- **More cases that the workflow sometimes fails.** Cases it always passes can't tell two
  versions apart.
- **A brief that names the problem.** "The agent under-counts when a customer reports a whole
  set broken" gives the proposer more to work with than "improve the prompt".
- **A `compare` that measures what you care about.** The loop optimises exactly that rule, and
  nothing else.

## The catches

- **The proposer reads the tuning keys**, through the grades it is shown. That is how it learns.
  The held-out cases are what keep it honest, so don't tune on them by hand either.
- **A loop is fixed by its entry.** A resume refuses an entry that changed since it started, a
  changed `grading.ts` or set of held-out cases, and a tuning case gone, because its tries would no
  longer be judged alike.
  `loop run desk --new` starts a new loop from the entry as it is now, and keeps the old one's
  record.
- **The code is a copy.** The loop works on its own copy of your repository, as it was when the
  loop started. Changes you make to your checkout afterwards don't reach it.

## Read more

- [Evals](/guide/evals): cases, graders and `compare`, which the loop is built on.
- [awf-lab reference: the loop](/reference/awf-lab#loop): its entry, its commands and the files
  it keeps.
- [Glossary](/guide/glossary): each word these pages use, in a sentence or two, and what other tools call it.
