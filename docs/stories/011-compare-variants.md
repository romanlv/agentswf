---
id: "011"
title: Say whether a workflow variant beats the incumbent, and how sure that is
type: story
status: done
---

# Say whether a workflow variant beats the incumbent, and how sure that is

"Is this better than what we have?" gets a verdict with its uncertainty: better, worse, tie or
undecided, whether to stop, and why. The rule is a paired t comparison with planned looks, built for
5 to 40 costly cases, and a project can bring its own. Approved 2026-09-30. The statistics are
argued in [`variant-comparison`](../research/variant-comparison.md).

**What holds now.** The rule is `better.paired`, over `packages/lab/src/shared/compare/paired.ts`,
and a dataset names it as `compare` in `grading.ts`
([reference](../../site/reference/awf-lab.md#compare)). [Story 044](044-cases-for-a-workflow.md)
replaced the rest: comparison files and `@agentswf/lab/compare`, `run --baseline`, `awf-lab check`
and the built-in review scorer `match-first` are gone from the lab.

## Decisions

- **The project owns the graders and the comparison; the lab owns the running.** The comparison sees
  each case's numbers for both sides, never a finding or a label, so one rule serves any workflow.
  It gets cases and not aggregates, or it couldn't pair them.
- **A paired t interval on per-case differences of trial means.** A bootstrap undercovers at these
  sizes, anytime-valid confidence sequences are 2 to 7 times wider at n ≤ 40, and checking every
  case with a fixed interval gives 25% false wins.
- **"Better" only at a planned look, past an O'Brien–Fleming bound; "worse" as soon as it shows.**
- **Never a weighted sum**: it trades a missed must-fix for dollars. Guards must hold within a
  margin, and tie-breakers decide only when the primary is shown equivalent, each by more than its
  own margin. Without a margin, two copies of the baseline called one `worse` on cost; without the
  equivalence, a cheaper variant up to 0.25 lower on recall would be `better`.
- **A case counts only once all its trials are run and graded**, so a look is never taken twice at
  one count.
- **The review's rule:** weighted recall primary; guards wrong claims and precision, 0.05 each;
  tie-breakers cost ($0.05 a case), then time (30 s a case), with recall shown within ±0.05; looks
  at 8 and 16 cases and the end; `minGain` 0.05. At 33 cases × 2 trials a gain must be about +0.06
  to 0.08 for its interval to clear 0, so stopping for less loses no verdict the dataset could give.
  Lower it as cases grow. These are the review's values; the lab's rule sets none of them by
  default.
- **`minGain` is checked at looks only**, so peeking doesn't stop a real gain.
- **A sure decision model settles `noise` on its own; `wrong` still needs a code read.** Whether a
  finding is vague is in its text; a claim is shown false only in the code. How often it is wrong on
  noise is to be measured, in the data repository.

## Measured

- **Experiment 1**, trial-to-trial variance (2026-09-29): one codex baseline run as three identical
  variants on 12 cases, 36 trials. Weighted recall has sd 0.19 between cases and 0.13 between trials
  of one case. To see +0.10 takes 34–55 cases at one trial a case, 21–42 at two, 17–38 at three. 33
  cases × 2 trials resolve about 0.08 to 0.12, and 8 cases only 0.19 to 0.27. Precision sits at its
  ceiling, so it serves as a guard, not a primary.
- **Resolution needs the t test**, not z: with z, power at 8 cases was 67%, not 80%.
- **Task 7, the live check** (2026-09-30): the baseline against itself plus a public review skill,
  16 cases × 2 trials, about 4 hours, $27.40 at list price. Undecided: recall −0.0095 [−0.077,
  +0.058], won 3, tied 6, lost 7; precision 0.94 → 0.98; +36 s a case. Nothing stopped it, which is
  why `minGain` exists; with it the run stops at 8 cases.
- **Task 8, the simulation** (33 cases at experiment 1's variance, 2,000 runs each):

  | True gain | Without `minGain` | With `minGain` 0.05 |
  | --- | --- | --- |
  | none, 2 trials a case | 31 cases on average; better 2.4%, worse 11%, tie 18% | 26 cases; 29% stopped early; better 2.1%, worse 6%, tie 10% |
  | +0.10 | better 99% | better 99%; 0.1% stopped early |

- With `minGain`, 35% of variants truly 0.10 worse stop `undecided` before they show `worse`. They
  are discarded either way.

## Left out

- The keep rule for equals: the same quality, faster and cheaper, is better. With `minGain` equal to
  `equivalence`, an equal challenger stops before cost and time decide. In
  [`comparison-efficiency`](todo/comparison-efficiency.md), with saying what a comparison can
  resolve before any spend.
- With no todo: a betting e-process for when looks can't be planned; marking verdicts under 10 cases
  indicative; flagging a trial whose profile differs from the baseline's.
