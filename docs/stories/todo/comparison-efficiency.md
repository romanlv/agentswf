---
title: Make a comparison decide what it can, sooner
type: story
status: todo
discovered_in: "story 011, task 7's live check, 2026-09-30"
priority: P3
epic: loop
depends_on: ["011"]
---

# Make a comparison decide what it can, sooner

A dataset's `compare` can keep a challenger that is no better but cheaper or faster, can stop a try
at its first look unless it is clearly promising, and says before any spend what it can resolve.

Why it matters: story 011's live check compared two review variants over 16 cases × 2 trials,
about 4 hours, and ended `undecided` at its cap with recall −0.01 [−0.08, +0.06]: about equal, and
the comparison had no way to say so early. The first live loop (2026-10-01) hit the same wall: a
try of +0.035 [−0.01, +0.08] ran all 23 tuning cases, about 3 hours, because +0.05 was still in
reach at the look at 16. An autoresearch loop proposes many small changes, most no better, and
each costs the whole dataset.

Built in story 044: cases run at once (`concurrency`); a comparison reuses the reference column's
trials; the futility stop (`minGain`, `packages/lab/src/shared/compare/paired.ts`) stops when the
primary's upper bound is below the smallest gain worth having; and a loop reads the plan's `room()`
before its first try.

## What remains

- **The keep rule for equals.** Settled in 2026-09-30: the same quality, faster and cheaper, is
  better. "The same quality" must be something the dataset can show: the primary no worse than a
  non-inferiority margin it resolves, guards within theirs. Today `better` needs a gain past the
  O'Brien–Fleming bound, `worse` an interval wholly below 0, and `tie` is judged only at the plan's
  end within ±0.05, which at 33 cases × 2 trials equals seldom show; the tie-breakers (cost, time)
  run only after a tie. With `minGain` equal to `equivalence` (both 0.05 by default), a challenger
  within ±0.05 at an early look stops on `minGain` before the tie-breakers run, so "equal but
  cheaper" can't be reached under the default.
- **Screening at the first look.** Stop a try at its first look unless the gain there is at least
  `minGain`: stricter than the futility stop, trading some missed small gains for cost. With 1
  trial a case a gain under ~0.10 can't be shown anyway.
- **Say what a comparison can resolve, before any spend.** From the variance measured on the same
  dataset, how many cases a tie at the comparison's margin needs, and whether `minGain` is
  resolvable at all. At 1 trial a case the variance can't be split, so take it from earlier runs
  at 2 trials and say where it came from. A loop's proposer needs this to size its prediction
  ([[loop-next]]).

## Open questions

- **Q1.** Is "not better, and cheaper or faster" a keep? A loop wants that more than "equal". And
  is cheaper or faster alone enough, as the tie-breakers decide today, or are both needed?
- **Q2.** Does the margin come from the dataset's resolution, or does "no gain of `minGain` or
  more" at the plan's end open the tie-breakers?

Background: Anthropic's posts on evals ([a statistical approach to model
evaluations](https://www.anthropic.com/research/statistical-approach-to-model-evals), [demystifying
evals for AI agents](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)) size
an eval to the effect before running it; a loop's small tweaks are the small-effect regime, where a
futility stop and a screen keep tries cheap.
