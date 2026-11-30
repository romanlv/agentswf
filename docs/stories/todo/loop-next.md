---
title: The loop's next version, from its first live run
type: story
status: todo
priority: P3
epic: loop
discovered_in: "story 013, task 6, the first live loop, 2026-10-01"
depends_on: ["013", comparison-efficiency]
---

# The loop's next version, from its first live run

What the first live loop showed is still missing from `awf-lab loop`: a proposer held to its
evidence and to what a try can resolve, a loop checked before it spends and run unattended, and
what story 013 deferred.

Why it matters: the first live loop (2026-10-01; [story 013](../013-autoresearch-loop.md), "The
first live loop") worked end to end, but one try took about 3 hours, proposed a generic idea, and
was discarded. Since then, a try's spend survives a cut (`tryLedger`,
`packages/lab/src/lab/loop.ts`), the proposer's effort can be named, the OpenRouter scorer check
went with the review kind, and the program and variant steps are the data repository's work.

## What remains

1. **The proposer cites the feedback it used**: which cases' text, and what pattern across them.
   A hypothesis that cites nothing is refused, like a scope breach. `HypothesisSchema`
   (`packages/lab/src/format/loop.ts`) has no such field, so this is a record change.
2. **The prediction is held to the resolution**: a predicted gain below what the try can resolve
   is refused before it spends (needs [[comparison-efficiency]]'s resolution).
3. **Check harness logins before the first trial**, so a loop fails before it spends, not after.
4. **Running a loop unattended**: say in the docs how to run one detached and resume it by the same
   command, and keep the machine awake for it ([[run-through-sleep]]).
5. **A way for the proposer to say "this needs a code change"**, when the gain it sees is out of a
   variant's reach.
6. **Triage before proposing.** Across three rounds on a workflow that builds through a browser
   (2026-11-20), nine of ten misses were not the workflow's: three the case's, five the harness's,
   one the site's. A proposer that sees only "failed" spends tries on what no workflow change
   fixes. Sort each failure as case, environment, harness or workflow, and send only the
   workflow's to the proposer; the rest go to a findings log. The stall round below is the same
   sort, done late.
7. **Cases on shared live state.** Records an earlier trial left made a correct answer fail, and an
   outage turned half a round into errors. A round could check that the environment answers
   before each trial, and pause rather than burn its cases.
8. **Say what a try costs, and how to cut it**, where the docs describe a loop. A try runs every
   tuning case in two columns; cases that stop early (`stopAfterStage`) or start late
   (`stubStages`) are what make a loop on a long workflow affordable. Measured on 39 lab runs of
   whole builds, 10 h in all: the agents' thinking about 3.7 h, their tool calls 3.8 h (2.2 h of it
   the browser, 8 s a call), and the workflow's own checks between turns about 2 h. Fewer check
   rounds help as much as a faster site would.

## Deferred from story 013

- `list loops`, and `show` of a loop's tree.
- The allowed proposer models live in the CLI, not in the loop's records.
- The stall round: after two or three tries without `better`, sort the tuning failures by root
  cause; suspect cases go to an audit, not to the proposer.
- Acceptance that tightens over rounds; a Pareto front of parents; a model × effort staircase per
  stage.
- A thin agent skill that drives `run` and `report`.
- Still true: one hypothesis per try, kept or reverted whole; the proposer never copies case
  content into a variant; the headline is the kept variant confirmed on fresh trials, not the score
  of the round that selected it ([`autoresearch-practices`](../../research/autoresearch-practices.md)).
