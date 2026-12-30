---
id: "006"
title: Ask a decision model a typed question from a workflow
type: story
status: done
---

# Ask a decision model a typed question from a workflow

`wf.decisions.decide` asks a System One model (Jev, through OpenRouter) closed questions about one
state and returns a probability for every allowed answer, recorded and costed apart from agents. How
to use it is in the [Decisions guide](../../site/guide/decisions.md); what the model does, S1 to
S10, is in the [findings](../findings/system-one-models.md); the API is in the
[research](../research/system-one-models.md). `examples/triage` is its consumer. Approved
2026-09-26.

## Decisions

- **A decision is not an agent.** It has no session, turn, result slot, nudge or pane: it is one
  stateless request. Behind `agents.open`, the operation record would carry fields that mean nothing
  for it. As a plain fetch helper, its cost would be missing from the run's, which is what variants
  are compared on, and every caller would handle the key.
- **One call is one state and many questions.** The provider bills the state once per request (S3),
  so a method per question (`decisions.choice(state, …)`) would pay for it each time.
- **A provider must return a distribution.** The top pick is a convenience (S6). A model that only
  picks needs a provider that builds a distribution, from logprobs or sampling, or it doesn't
  qualify. An answer missing an option, a level or a question is a failure, never a partial result.
- **Probabilities pass through as given**, not renormalised. A distribution whose sum is further
  from 1 than rounding allows is refused (0.02, or 0.005 per value past four). Jev's `confidence` is
  dropped: it can't be rebuilt from the probabilities and isn't needed (S10).
- **A fitted threshold binds to a snapshot and a questions digest.** The record keeps both, and the
  full request and answers, so thresholds can be fitted again offline. An answered call whose
  artifact can't be written is therefore recorded `failed`. The digest counts option order, which
  breaks ties.
- **`yes-no`, not Jev's `noul`**, and each type has its own field where Jev overloads `criteria`.
  The provider translates, so the author surface stays vendor-neutral.
- **Builders `choice`, `score` and `yesNo`** are the documented way to write a question. A bare
  object literal built outside the call loses its literal `type`, and nothing checks for an empty
  option map.
- **A reused decision is a plain function that returns the call.** A declaration kind, as in BAML or
  DSPy, waits until two workflows need something a function can't give.
- **`decide` rejects on failure**, unlike `agents.run`: a decision failing is exceptional, an agent
  not answering is normal. If workflows start catching `timed-out` to branch on it, an outcome union
  is the change to make.
- **Limits stay the provider's.** 255 options, 10 levels and about 32k tokens are Jev's, and it
  rejects past them with a clear 400 (S2). A constant in the contract would be wrong for the next
  model.
- **Decisions have figures of their own in the accounting.** Folded into the agents' counts, a
  decision model with no rate would lower the estimate with no gap showing. Unknown token usage
  stays unknown, never zero.
- **`OPENROUTER_API_KEY` is withheld from every agent but doesn't refuse the run**, unlike a
  harness's metered key; otherwise a harness that reads provider keys, such as pi, could bill
  against it. A key that isn't one printable token is refused, and the key is redacted from errors:
  one holding a line break was once quoted back by the transport's error and written into the run's
  records.

## Measured

- Live, 2026-09-26: `bun run eval decisions` routed four tickets through `examples/triage` as
  expected, for $0.00007.
- Chat completions can't drive Jev: it refuses the endpoint (S1).

## Left out

- **Matching review findings to an answer key** moved to [story 011](011-compare-variants.md) and
  left this repository with the review tools; how well it did is in [story
  008](008-review-scorer.md).
- Whether a cheap LLM matches as well as Jev is unmeasured. Sending the private fixtures to a second
  provider was not approved.
- Severity grading: Jev is poor without cut points fitted per snapshot, and it doesn't read the code
  (S6, S7).
- Agents can't ask decisions through `wfa`; only workflow code calls `decide`. The TypeSafe native
  API and an LLM-backed provider fit the seam, and neither has a consumer.
