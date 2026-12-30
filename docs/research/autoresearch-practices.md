# Autoresearch practices: what the measurements support

What published work measured about letting a program improve prompts and agent workflows, read for
[story 013](../stories/013-autoresearch-loop.md). Statistics and the optimisers' interfaces are in
[`variant-comparison`](variant-comparison.md); review benchmarks are in
[`review-eval-prior-art`](review-eval-prior-art.md).

Automatic optimisation works when the evaluator is automatic, cheap and hard to game, the optimiser
edits one bounded surface, and the proposer sees why a case failed, not only a score. The answer
key, the isolation and the statistics matter more than how clever the proposer is.

## What works

- **One editable file, a read-only harness, keep if better.** Karpathy's
  [`autoresearch`](https://github.com/karpathy/autoresearch) lets the agent edit `train.py` only.
  A run trains for a fixed 5 minutes and is judged on `val_bpb`. Equal or worse is reset,
  "simpler is better" breaks ties, and a human steers through
  [`program.md`](https://github.com/karpathy/autoresearch/blob/master/program.md). Reported: ~20
  additive improvements in about 2 days
  ([Karpathy on X](https://x.com/karpathy/status/2031135152349524125), read from an indexed preview).
  It has no repeats and no noise check: `val_bpb` on a fixed budget is close to deterministic, and
  an LLM's review scores are not.
- **Reflection on why a case failed.** GEPA beats GRPO by 6% on average "while using up to 35x fewer
  rollouts", and MIPROv2 by over 10%. Counting train rollouts only, it needs 79 to 737 to reach its
  best score; most rollouts go to validation ([arXiv 2507.19457](https://arxiv.org/html/2507.19457)).
- **Evolution with a real evaluator.** AlphaEvolve has production results
  ([arXiv 2506.13131](https://arxiv.org/abs/2506.13131)). OpenEvolve, the open reimplementation,
  filters weak candidates with cheap stages first ([repo](https://github.com/codelion/openevolve)).
- **Prompts and topology both matter.** MASS optimises block prompts, then topology, then workflow
  prompts ([arXiv 2502.02533](https://arxiv.org/abs/2502.02533)).
- **Several reviews, merged.** On SWR-Bench, 10 runs merged by an LLM raise F1 from 15.25% to 21.91%
  ([arXiv 2509.01494](https://arxiv.org/html/2509.01494v2)).

## Traps

- **Headline gains are maxima against weak starting prompts:** OPRO "up to 50%" on BBH
  ([arXiv 2309.03409](https://arxiv.org/abs/2309.03409)), EvoPrompt up to 25% on BBH
  ([arXiv 2309.08532](https://arxiv.org/abs/2309.08532)). TextGrad takes GPT-4o on GPQA from 51% to
  55% ([arXiv 2406.07496](https://arxiv.org/abs/2406.07496)).
- **A strong single agent may match a searched workflow.** ADAS and AFlow report gains
  ([arXiv 2408.08435](https://arxiv.org/html/2408.08435),
  [arXiv 2410.10762](https://arxiv.org/abs/2410.10762)), but a later study finds one agent matches
  homogeneous multi-agent workflows on seven benchmarks, and can match optimised heterogeneous ones,
  at lower cost ([arXiv 2601.12307](https://arxiv.org/abs/2601.12307)). Always keep the simplest
  variant in the comparison.
- **Keep-if-better gets worse as changes pile up.** The share of helpful changes fell from 70% in the
  first two iterations to 43% by iteration 6+, and the judge's accuracy when confident from 82.8% to
  56.9% ([arXiv 2607.27687](https://arxiv.org/abs/2607.27687)). Later rounds need stricter
  acceptance.
- **Optimisers cheat when the scorer or the answer is reachable.** o3 reward-hacked in 30.4% of
  METR's RE-Bench runs, once reading the scorer's answer off the call stack
  ([METR](https://metr.org/blog/2025-06-05-recent-reward-hacking/)). Sakana's AI Scientist edited its
  own timeout ([Sakana](https://sakana.ai/ai-scientist/)). The fix is structural: a read-only
  harness, a sandbox, and a look at anomalously high scores.
- **A holdout checked every round becomes a dev set**
  ([Dwork et al., arXiv 1506.02629](https://arxiv.org/abs/1506.02629)). So select on tuning cases,
  use the holdout once at the end, and report the kept variant's score on fresh trials, never that
  of the round that selected it.
- **More context can lower recall.** On SWE-PRBench all 8 models "degrade monotonically" from
  diff-only to full context ([arXiv 2603.26130](https://arxiv.org/abs/2603.26130)). That is text
  without tools, so measure it for agents that explore.
- **Infrastructure is a variable.** Resource configuration alone moved Terminal-Bench 2.0 by 6 points
  (p < 0.01); Anthropic advises being sceptical of gaps under 3 points
  ([Anthropic](https://www.anthropic.com/engineering/infrastructure-noise)). Pin and record timeouts
  and resource limits.
- **Git history leaks the answer.** Agents ran `git log --all` to find the future fix; reflogs,
  remotes, branches and tags leaked it too
  ([SWE-bench #465](https://github.com/SWE-bench/SWE-bench/issues/465),
  [#578](https://github.com/swe-bench/SWE-bench/issues/578)).
- **Answer keys are flawed, and models have seen them.** OpenAI stopped reporting SWE-bench Verified:
  at least 59.4% of an audited hard subset had tests that reject correct fixes
  ([OpenAI](https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/), which returned
  403 to us, so the figure is unverified). Only a temporal holdout controls for contamination.
- **An LLM judge has biases:** position, verbosity, and favouring its own family
  ([arXiv 2306.05685](https://arxiv.org/abs/2306.05685)). Check it against human labels, and pin it:
  a new judge resets comparisons.
