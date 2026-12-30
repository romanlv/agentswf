# Comparing two variants on a few costly cases

Checked 2026-09-29, from papers and the source of the frameworks named, for
[[011-compare-variants]] and [story 013](../stories/013-autoresearch-loop.md). The rule built from it
is in `packages/lab/src/shared/compare/`. Orchestration and identity are in
[`eval-orchestration`](eval-orchestration.md); what loops achieve is in
[`autoresearch-practices`](autoresearch-practices.md).

With 5–40 cases, use a paired t interval on per-case differences of trial means, with n−1 degrees of
freedom. Spend on cases before repeats. Claim "better" only at planned looks, with O'Brien–Fleming
bounds; stop for "clearly worse" at any case. Give a proposer per-case text, not only a score.

## 1. The interval for a paired difference

- **Pair by case, never pool trials.** Miller: pairing is "a 'free' reduction" in variance, and a
  pooled standard error over all answers "will be inconsistent"
  ([arXiv 2411.00640](https://arxiv.org/html/2411.00640)). He says nothing about small n.
- **Not a percentile bootstrap.** It "badly under-covers in small samples", and the t interval is
  more accurate for n ≤ 34 on exponential populations
  ([Hesterberg, arXiv 1411.5279](https://arxiv.org/pdf/1411.5279)).
- **Not a two-level bootstrap.** The case mean already carries the within-case variance, and redrawing
  trials adds it again ([Field & Welsh](https://bemlar.ism.ac.jp/zhuang/Refs/Refs/field2007jrssb.pdf);
  error bars "roughly 1.4 times larger" in [Saravanan et al.](https://arxiv.org/pdf/2007.07797)).
- **t, not 1.96.** With 1.96 a nominal 5% test rejects .068, .081, .118 and .208 of the time for 30,
  20, 10 and 5 clusters
  ([Cameron & Miller 2015](https://cameron.econ.ucdavis.edu/research/Cameron_Miller_JHR_2015_February.pdf)).
- **Sign and rank tests** need at least 6 cases that differ, all one way, to reach p < 0.05.

Our simulation: coverage of a nominal 95% interval, 3 trials per case, 1,500 datasets per cell, for a
true difference that is a shifted normal / sparse (80% of cases unchanged).

| Cases | paired t | percentile, cases | BCa, cases | two-level |
| --- | --- | --- | --- | --- |
| 5 | 0.95 / 0.95 | 0.85 / 0.81 | 0.84 / 0.81 | 0.96 / 0.93 |
| 10 | 0.96 / 0.95 | 0.91 / 0.89 | 0.90 / 0.88 | 0.98 / 0.95 |
| 20 | 0.95 / 0.95 | 0.92 / 0.93 | 0.91 / 0.93 | 0.97 / 0.96 |
| 40 | 0.94 / 0.95 | 0.93 / 0.94 | 0.92 / 0.94 | 0.98 / 0.98 |

At 5 cases the t interval is honest and wide: 0.49 on a recall scale, against 0.30 for the percentile.

## 2. More cases or more repeats

- For a fixed number of trials B per variant, the variance is `ω²/n + (σ²_A + σ²_B)/B` (from Miller's
  formula), where ω² is the variance of the true per-case difference. Any ω² > 0 favours cases.
- Repeats pay only when new cases can't be had. At least 2 are needed to estimate both variance
  components, which the next power calculation needs.
- To detect 0.1 in recall at 80% power, with ω ≈ 0.15, takes about 18 cases; 40 cases detect about
  0.07.
- Don't lower temperature to cut variance: it may move it into the conditional means, where repeats
  can't reduce it (Miller).

## 3. Stopping early without invalidating the result

- **Peeking inflates false wins about five times.** A two-sided 95% t test after every case from 5 to
  40 rejects a true null 25% of the time; peeking at 5, 10, 20 and 40 gives 14% (our simulations).
- **Planned looks.** O'Brien–Fleming z bounds are 3.47, 2.45 and 2.00 for three looks, and 4.05, 2.86,
  2.34 and 2.02 for four
  ([DeMets & Lan 1994](https://eclass.uoa.gr/modules/document/file.php/MATH301/PracticalSession3/LanDeMets.pdf)).
  They are normal-theory constants, so convert each to a t quantile at the same tail probability.
- **Stopping for "clearly worse" adds no false wins** (FDA on nonbinding futility,
  [guidance](https://www.fda.gov/media/78495/download); 0.0233 against 0.0234 in our simulation). It
  costs power: story 011 measured equal variants stopped as worse 12% of the time at 33 cases. Report
  it as a decision to spend no more, not as a significant loss.
- **Anytime-valid sequences are too wide here.** Mean 95% width with sd 0.2:

  | Cases | t interval | empirical Bernstein | betting |
  | --- | --- | --- | --- |
  | 10 | 0.28 | 1.95 (vacuous) | 0.76 |
  | 20 | 0.19 | 1.02 | 0.45 |
  | 40 | 0.13 | 0.53 | 0.25 |

  ([arXiv 2010.09686](https://arxiv.org/abs/2010.09686)). A betting e-process,
  `Π(1 + λ_i d_i)` ([arXiv 2210.01948](https://arxiv.org/abs/2210.01948)), is the fallback if looks
  can't be planned: at n ≤ 40 it found a true mean of 0.2 99.5% of the time and one of 0.1 only 29%.
- **mSPRT** assumes a known variance and large n ([arXiv 1512.04922](https://arxiv.org/abs/1512.04922)).
- **[optstop](https://github.com/UKGovernmentBEIS/optstop)** gives Bayesian precision for one variant,
  with no error control, and doesn't compare two.
- **Inspect's `EarlyStopping`** is the seam worth copying: asked before each sample, told each result,
  and its reason stored in the log
  ([source](https://github.com/UKGovernmentBEIS/inspect_ai/blob/main/src/inspect_ai/util/_early_stopping.py)).

## 4. Several metrics: how optimisers keep and discard

No optimiser has floors, ceilings or an interval in its acceptance rule.

- **One scalar, strictly better:** autoresearch, TextGrad, GEPA (the minibatch sum,
  [`acceptance.py`](https://github.com/gepa-ai/gepa/blob/main/src/gepa/strategies/acceptance.py)) and
  OpenEvolve (`combined_score`, else the mean of metrics). AFlow averages 5 validation runs and
  records cost without using it.
- **Pareto fronts pick parents, never accept.** In GEPA's ablation, sampling parents from the
  per-instance front gave +12.44% against +6.05% for always taking the best average
  ([arXiv 2507.19457](https://arxiv.org/abs/2507.19457), quoted through a summariser).
- **MLflow's `MetricThreshold`** is the one gate against a baseline with a direction and a margin, on
  point values
  ([`validation.py`](https://github.com/mlflow/mlflow/blob/master/mlflow/models/evaluation/validation.py)).

Taken: one primary metric that must be better, and guards that must be non-inferior within a declared
margin, judged on intervals. Keep guards few, since each is another test. Rejected: a weighted sum,
which trades a missed must-fix for dollars.

## 5. Several metrics: what eval frameworks let a task declare

- **A named map of numbers per case** is the common shape (five of seven).
- **Direction is rare.** lm-eval uses it only to print ↑ and ↓. MLflow asks for it on the metric and
  again on the threshold, two places that can disagree.
- **Missing against failed.** Inspect alone keeps scored, unscored and errored apart
  ([scoring policy](https://inspect.aisi.org.uk/scoring-policy.html)). Harbor and Braintrust's error
  handler count a failure as 0.

Taken: direction is declared once, on the metric. A variant that failed is a result and stays in the
denominator; a scorer or environment that failed is missing and is never a zero. A ratio pooled over
all cases can't be paired.

## 6. What an optimiser needs beyond a scalar

Every one that works gets, beside the number, per-case text (the reason, the error or the expected
answer), the trace or a pointer to it, and the history of earlier tries.

- **GEPA's adapter** returns outputs, scores, trajectories and feedback. A failed example gets a
  failure score and its error message; only a systemic failure raises
  ([`adapter.py`](https://github.com/gepa-ai/gepa/blob/main/src/gepa/core/adapter.py)). Its `test_set`
  "never enters the eval server".
- **OpenEvolve** renders stderr and tracebacks into the next prompt. **AFlow** gives three random
  failed cases and refuses a change already tried. **DSPy** scores a failed example `failure_score`,
  which stays in the denominator.

## 7. Who defines the scorer and the comparison

- **The project always writes the scorer.** Eval frameworks let the task choose the aggregation;
  optimisers and Braintrust fix it.
- **Only two take a keep-or-discard function.** GEPA's `should_accept(proposal, state)` gets both
  candidates' per-example scores on the same cases, so it can pair. OpenEvolve's `replace_cell` gets
  aggregates, so it can't
  ([`population.py`](https://github.com/algorithmicsuperintelligence/openevolve/blob/main/openevolve/population.py)).
- **The comparison lives with whoever runs the loop,** not in the task.
- **Every standard comparison is of points.** lm-eval's script runs an unpaired z-test, and LangSmith's
  `evaluate_comparative` scores per case with no verdict over the set. Braintrust compares on its
  server.

Taken: the comparison is given per-case records of both variants, not aggregates.

## 8. Anthropic's build-eval and hillclimb

Read 2026-09-29: [the post](https://claude.dev/blog/automating-eval-design-and-hillclimbing/) and the
guides in the `claude-api` skill
([`build-eval.md`](https://github.com/anthropics/skills/blob/main/skills/claude-api/shared/evals/build-eval.md),
[`eval-hillclimb.md`](https://github.com/anthropics/skills/blob/main/skills/claude-api/shared/evals/eval-hillclimb.md),
[`cost-hillclimb.md`](https://github.com/anthropics/skills/blob/main/skills/claude-api/shared/evals/cost-hillclimb.md),
[`eval-audit.md`](https://github.com/anthropics/skills/blob/main/skills/claude-api/shared/evals/eval-audit.md)).

**Weaker than ours: the statistics.** The noise floor `1/sqrt(n·reps)` counts repeats as cases, every
round peeks uncorrected, and the "test" split picks the winner each round. Only their cost guide calls
such a split "a selection set".

**Richer than ours: the checks around the numbers.**

- A person reads every case, and five graded pilot transcripts, before any round.
- Grade the same output twice to find grader variance. A judge must fail an empty string, "I don't
  know" and a confident wrong answer. If more than one in ten failures read are the grader's error,
  fix the grader first.
- Check headroom: a baseline at ~95%+ can't discriminate, and a loop whose best case sits inside the
  noise shouldn't start.
- Class every failure (refusal, harness, timeout, genuine). A case that fails every round is the
  grader's fault until shown otherwise; re-grading once cut +9 points to +3.
- One hypothesis per round, saved as a patch and reverted whole. The proposer describes the failure
  and never pastes case content.
- A plateau is at least 3 rounds under a delta above the noise floor. After two or three rounds inside
  it, one round sorts the failures by cause.
- Where a variant builds an artifact, rebuild the baseline two or three times: builds once spanned
  about 7 points against rescoring noise of ±1.4.
- Cost: a model × effort staircase from the top tier's lowest effort, a quality floor registered
  before the climb, and a predicted mechanism that must show in the records.

What is still unbuilt of these is in [`loop-next`](../stories/todo/loop-next.md).
