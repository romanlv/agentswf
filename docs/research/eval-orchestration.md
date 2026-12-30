# Eval frameworks: orchestration, records, words and command lines

What Inspect AI, Braintrust, LangSmith, promptfoo, OpenAI Evals, Harbor and SWE-bench do that bears on
`awf-lab`, with the config and command-line choices of Playwright, Vitest, DVC and Turborepo. Checked
2026-09-26 to 2026-09-28, docs and source on main branches, for
[story 008](../stories/008-review-scorer.md) and [story 011](../stories/011-compare-variants.md).
Statistics are in [`variant-comparison`](variant-comparison.md).

Everyone separates stored output from scoring, because re-scoring without re-running is what people
use most. Nobody identifies a variant by a content hash of everything it runs, and nobody ships a
paired comparison with an interval. So awf built the machinery and borrowed the designs.

## 1. Run, then judge

- **Harbor** is the closest. The verifier can run in a fresh environment with only declared artifacts
  copied in ([separate verifier](https://harborframework.com/docs/core-concepts/tasks/separate-verifier)).
  `regrade` copies a trial's recorded outputs into a new trial and runs a new verifier, only if
  everything that verifier declares was recorded
  ([regrade](https://harborframework.com/docs/core-concepts/jobs/regrade)).
- **Inspect** scores in one process; `--no-score` then `inspect score {log}` splits it, writing a new
  `-scored` file by default ([eval logs](https://inspect.aisi.org.uk/eval-logs.html)). A re-score
  starts no sandbox (inferred from
  [`score.py`](https://github.com/UKGovernmentBEIS/inspect_ai/blob/main/src/inspect_ai/_eval/score.py)).
- **SWE-bench** applies each patch in a fresh container and skips instances whose report exists
  ([`run_evaluation.py`](https://github.com/SWE-bench/SWE-bench/blob/main/swebench/harness/run_evaluation.py)).
- **LangSmith** has `evaluate_existing`; **Braintrust** re-scores in its UI; **promptfoo** needs
  `--model-outputs` or its cache; **OpenAI Evals** can't re-score.

Taken: a judge run is separate from the variant's; raw output is kept and scores are never edited in
place.

## 2. Identity and reuse

- **Inspect** hashes the task's name, arguments, model and limits, not its code. An edited prompt
  changes nothing unless the author bumps `version`
  ([`evalset.py`](https://github.com/UKGovernmentBEIS/inspect_ai/blob/main/src/inspect_ai/_eval/evalset.py)).
  The hashing scheme has its own version number, which is worth copying.
- **Harbor** locks the digest of the task, prompts, skills, agent config and environment. `--diff
  {job}` labels each trial `reuse`, `regrade` or `rerun` before anything is spent
  ([`job_diff.py`](https://github.com/laude-institute/harbor/blob/main/src/harbor/job_diff.py)). A
  failed source trial is always rerun.
- **Weave** is the only one that versions on code
  ([models](https://docs.wandb.ai/weave/guides/core-types/models)). The rest use a free name or a
  random id.

Taken: digests decide, not names or hand-bumped versions, and a dry run says why each trial would run.

## 3. Repeats and comparison

- Only Inspect reports spread: clustered standard errors and t, bootstrap or Wilson intervals, per
  run and unpaired ([metrics](https://inspect.aisi.org.uk/metrics.html)).
- Braintrust matches cases by `input` and counts `improvements` and `regressions`, with no interval
  ([compare experiments](https://www.braintrust.dev/docs/evaluate/compare-experiments)).
- LangSmith and OpenAI Evals' `battle` ask a judge which output is better. Rejected: with a key every
  finding already has an absolute label, and a preference judge adds its own bias.

## 4. LLM judges

- **A panel's judge that can't answer withholds its vote** in Inspect, so a thin panel leaves the
  sample unscored ([model graded](https://inspect.aisi.org.uk/model-graded.html#multiple-models)).
- **A judge's failure is not the variant's.** Inspect tells `grader_failed` from
  `invalid_response_format` ([scoring policy](https://inspect.aisi.org.uk/scoring-policy.html)).
- **Cheap first.** Inspect's `cascade` stops at the first scorer that settles the sample
  ([`_cascade.py`](https://github.com/UKGovernmentBEIS/inspect_ai/blob/main/src/inspect_ai/scorer/_cascade.py)).
- **Seeing the environment is opt-in** where it exists: Inspect's `sandbox()`, Harbor's Rewardkit
  agent judges, promptfoo's `agent-rubric`, which starts in an empty read-only directory
  ([agent rubric](https://www.promptfoo.dev/docs/configuration/expected-outputs/model-graded/agent-rubric/)).
  In our pilot sonnet made no tool calls in 12 of 13 judge calls unless told to open the code, and
  one judge agreed with itself at only κ 0.59.
- **No model-call cache.** Theirs key on the exact prompt. A judge that opens files has no stable
  key, and a cached variant makes repeats identical.

## 5. Cost, time and keeping the answer away

- Judge spend is kept apart by tags or roles in Braintrust, Inspect, promptfoo and LangSmith. Harbor
  loses it: `VerifierResult` holds only rewards.
- Harbor's `tests/` enters only when the verifier starts. SWE-bench keeps test data out of the image,
  since it "would be visible to anything with a shell in it", and sorts environment failures
  afterwards without changing the denominator
  ([`infra_failure.py`](https://github.com/SWE-bench/SWE-bench/blob/main/swebench/harness/infra_failure.py)).

## Build or borrow?

Decided: build. What a host framework lacked:

| Framework | Why not |
| --- | --- |
| Inspect AI (MIT, Python) | Spend counts only its own providers' calls; identity ignores our code; one value per sample; a re-score has no sandbox |
| Harbor (Apache-2.0, Python) | Every trial needs one of its environments, doubling awf's sandboxing; rewards are bare numbers; telemetry is on by default until `HARBOR_TELEMETRY` is off |
| promptfoo (MIT, Node) | One output per test, re-judged through a cache; a large npm dependency; telemetry on by default |
| Braintrust, LangSmith | Experiments and comparisons live in a hosted service, and our cases are private |
| OpenAI Evals | Dormant |

If a viewer is ever worth it, export records one way into Inspect's log format and use `inspect view`
locally; never as the store.

## Words

Tools agree on dataset, scorer, score, metric and experiment, and disagree on the rest:

| Concept | Inspect AI | Braintrust | LangSmith | promptfoo | Harbor |
| --- | --- | --- | --- | --- | --- |
| one case | sample | record, "test case" | example | test case | task |
| the known answer | target | expected | reference outputs | assertion values | tests |
| what is evaluated | solver | task | target | provider × prompt | agent |
| repeats | epochs | trials | repetitions | `--repeat` | attempts |
| what grades it | scorer | scorer | evaluator | assertion | verifier |

- "Target" is the known answer in Inspect and the system under test in LangSmith. "Expected" suggests
  an exact output. "Sample" also means one draw of several. Hence case, key and trial.
- "Fixture" is setup code to anyone from pytest or Playwright, so it was dropped.
- `oracle` and `nop` are Harbor's built-in agents
  ([run a job](https://docs.harborframework.com/core-concepts/jobs/run-a-job)).

## Config and command line

- **A config that holds code is TypeScript** (Playwright, Vitest). **One that holds data and points at
  code is YAML or JSON with a schema** (DVC, promptfoo, Harbor, Turborepo). `awf-lab` has one of
  each: `awf-lab.config.ts`, and `awf-lab.local.json` for one machine's settings. Support one format
  per file; promptfoo accepts nine extensions.
- **Finding it.** Test and eval tools look only in the current directory; git and DVC walk up.
- **Files are found by glob** (Vitest `projects`, Playwright `testMatch`), not listed.
- **Rejected: an env variable per setting** (Inspect's `INSPECT_EVAL_{FLAG}`) **and a generic
  override** like DVC's `-S`. DVC writes the override into `params.yaml`, so it becomes part of the
  experiment; ours would be a variant with no file.
- **Re-scoring is its own verb** (`inspect score`, `harbor job regrade`), and selecting by an earlier
  result takes one predicate flag; promptfoo spends twelve `--filter-*` flags.
- **Re-running a command finishes what is missing**
  ([eval sets](https://inspect.aisi.org.uk/eval-sets.html)).
- **An empty selection is an error** (Playwright). promptfoo exits 100 when tests fail.
- **A dry run prints hashes and reasons** (Turborepo's `--dry=json`, Harbor's `--diff`): a cache miss
  that can't be explained can't be trusted.
- **Programs get JSON and its schema** (`inspect log schema`, `harbor job schema`), and a viewer has no
  state the command line can't reach.
- **Git-style dispatch** (`awf lab` running `awf-lab` from `PATH`, as git, cargo and kubectl do) was
  left out: it publishes a plugin protocol to save two keystrokes. Add it when a second `awf-{x}`
  exists.
