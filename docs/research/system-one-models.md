# System One models: what TypeSafe's Jev is and how it is called

Checked 2026-09-26 against primary sources only: docs.typesafe.ai, typesafe.ai, OpenRouter's docs,
OpenRouter's model pages and public models API, and the `typesafe-ai` GitHub org. The shapes below are
copied from documentation; live calls since then confirmed them, and
[`findings/system-one-models.md`](../findings/system-one-models.md) has what they measured.

## Answer

A System One model takes a `state` (text or JSON) plus a map of named, typed questions, and returns one
typed answer per question with probabilities, never text. Jev 1.13 is the only one. There are three
question types: Choice (one of up to 255 named options), Score (an ordered scale of up to 10 levels)
and Noul (yes/no). Choice and Score return the full distribution plus a derived `confidence`; Noul
returns only P(yes). The same JSON shape is served natively at `POST https://api.typesafe.ai/v1/systemone`
and on OpenRouter at `POST /api/alpha/decisions` and `POST /api/v1/systemone`. OpenRouter adds `id`,
`provider` and `usage.cost`. It costs $0.042 per million input tokens, and output is free. Calibration is
the stated training objective (RLCD), but no calibration measurement is published. `typesafe/jev-router`
is not a decision model: it is an OpenRouter chat-completions router that uses Jev to pick the model.

## 1. What a System One model is

- **Models.** Jev 1.13 (`jev-1.13.0`) is the only one listed. The aliases `jev-latest` and `jev-preview`
  both point to it ([Models](https://docs.typesafe.ai/models)). On OpenRouter it is `typesafe/jev-1.13`
  and `~typesafe/jev-latest` ([Jev hub](https://openrouter.ai/docs/guides/community/jev)), and the
  response names a dated snapshot, `typesafe/jev-1.13-20260917`.
- **No fine-tuning.** All accounts share the same weights ([Models](https://docs.typesafe.ai/models)).
- **`typesafe/jev-router` is something else:** a chat-completions router that uses Jev to pick a model
  ([model page](https://openrouter.ai/typesafe/jev-router)).

## 2. API shape

### Endpoints and auth

| Surface | Endpoint | Auth | Model IDs |
| --- | --- | --- | --- |
| TypeSafe native | `POST https://api.typesafe.ai/v1/systemone` | `Authorization: Bearer $TYPESAFE_API_KEY` (key from console.typesafe.ai) | `jev-latest`, `jev-preview`, `jev-1.13.0` |
| TypeSafe native | `GET https://api.typesafe.ai/v1/models` | same | returns `{models:[{name,description,release_date}]}` |
| OpenRouter Decisions | `POST https://openrouter.ai/api/alpha/decisions` | `Authorization: Bearer $OPENROUTER_API_KEY` | `typesafe/jev-1.13`, `~typesafe/jev-latest` |
| OpenRouter System One | `POST https://openrouter.ai/api/v1/systemone` | same | also takes the bare IDs `jev-1.13` and `jev-latest` and maps them to `typesafe/…` |

Sources: [API reference](https://docs.typesafe.ai/api), [Models](https://docs.typesafe.ai/models),
[Quickstart](https://docs.typesafe.ai/introduction/quickstart),
[Decisions reference](https://openrouter.ai/docs/api/api-reference/alphadecisions/submit-a-decisions-request),
[System One reference](https://openrouter.ai/docs/api/api-reference/systemone/submit-a-system-one-request),
[OpenRouter TypeSafe SDK guide](https://openrouter.ai/docs/guides/community/typesafe-sdk). Both OpenRouter
endpoints use the same `DecisionsRequest` and `DecisionsResponse` schemas (the two references). On OpenRouter,
`GET /api/v1/models` returns OpenRouter's shape, "so the SDK rejects it" (SDK guide).
`typesafe/jev-1.13` is not listed in OpenRouter's public `/api/v1/models` but has an endpoints record
([endpoints API](https://openrouter.ai/api/v1/models/typesafe/jev-1.13/endpoints)), and its model page
returned 404 to our fetcher.

### Request

```
{
  model:     string                                   // required
  state:     string | object | array                  // required; OpenRouter SDK types also allow null
  questions: { [id: string]: Question }               // required, non-empty; id is NOT sent to the model
  // OpenRouter only: provider (routing prefs), session_id (≤256, never sent to provider), trace, user (≤256)
}
Question =
  | { type: "noul",   instructions: Text, criteria?: { true: Text, false: Text } }
  | { type: "choice", instructions: Text, criteria: { [option: string]: Text | null } }  // ≤255 options
  | { type: "score",  instructions: Text, criteria: Text[] }                              // ordered, low→high; 2–10 levels
Text = string | object | array
```

- `instructions` and every criterion accept structured JSON: "Put the question in one field and the data in
  the others, and refer to the data fields by name in backticks, the same way you point a question at a nested
  `state` value" ([API reference](https://docs.typesafe.ai/api), [Advanced: structure](https://docs.typesafe.ai/primitives/advanced)).
- Per-option descriptions are the Choice `criteria` values (`null` = none). The Score rubric is the ordered
  `criteria` array ([API reference](https://docs.typesafe.ai/api)).
- The docs disagree on details. TypeSafe says Noul `criteria` is optional with optional `true` and `false` keys,
  but OpenRouter's schema requires both keys once `criteria` is present. TypeSafe says a Score "should have at
  least two levels; the API accepts up to 10", while OpenRouter's schema says `minItems: 1` with no maximum. The
  255-option cap is TypeSafe's ([Choice](https://docs.typesafe.ai/primitives/choice)) and is absent from
  OpenRouter's schema. Live, OpenRouter enforces both 255 options and 10 levels, and accepts one of
  either (findings S2). The JS SDK types `instructions` as optional ([ChoiceQuestion](https://docs.typesafe.ai/sdk/javascript/api/interfaces/ChoiceQuestion)),
  while the HTTP reference marks it required.
- **Output types.** Only the three above exist. There are no numeric or free-value outputs, no nested or
  structured output types, and no multi-label Choice. For multi-label, the recommended practice is "one Noul
  per tag" ([OpenRouter classification cookbook](https://openrouter.ai/docs/cookbook/evaluate-and-optimize/jev-classification)).
  For extraction, turn the candidate values into a Choice ([jaggedness](https://docs.typesafe.ai/model-jaggedness/jev-1.13)).
- **Multiple questions per call** are supported and encouraged. They are "evaluated in parallel and in isolation
  against the same state" ([Introduction](https://docs.typesafe.ai/introduction)). A cap on the number of questions
  is not documented, beyond the token budget.

### Response

```
{
  model:   string                     // versioned id that answered, e.g. "jev-1.13.0" / "typesafe/jev-1.13-20260917"
  answers: { [id: string]: Answer }   // same keys as questions
  usage:   { input_tokens: int, output_tokens: int, cost?: number /* USD, OpenRouter only */ }
  id?:       string                   // OpenRouter only, "gen-dec-…"
  provider?: string                   // OpenRouter only, "TypeSafe"
}
Answer =
  | { type: "noul",   noul: number }                                   // P(yes), 0–1; no confidence
  | { type: "choice", choice: string, probabilities: {[option]: number}, confidence: number }
  | { type: "score",  score: number, legend: {"0": Text, …}, probabilities: {"0": number, …}, confidence: number }
```

- Choice `choice` is "the highest-probability option". `probabilities` covers "every option … floats that sum to 1".
  Score `score` is "the probability-weighted answer across the levels; can land between levels", indexed from 0
  ([API reference](https://docs.typesafe.ai/api)). OpenRouter's schema marks only `type` plus
  `choice`/`score`/`noul` as required, so `probabilities` and `confidence` are optional there
  ([Decisions reference](https://openrouter.ai/docs/api/api-reference/alphadecisions/submit-a-decisions-request)).
- Two calls can differ slightly ([tutorial](https://openrouter.ai/docs/guides/community/jev-tutorial)), and
  no seed or temperature control is documented.

**Errors.** Native: 401, 422 (validation), 429, 529 (overloaded) ([API reference](https://docs.typesafe.ai/api)).
OpenRouter: 400, 401, 402, 403, 404, 413, 429, 500, 502, 503, 524, 529, as `{error:{code,message}}`
([Decisions reference](https://openrouter.ai/docs/api/api-reference/alphadecisions/submit-a-decisions-request)).

## 3. Limits

- **Context.** Native: "64k tokens per request; 32k tokens for `state` plus the longest question"
  ([Models](https://docs.typesafe.ai/models)). OpenRouter: "32,000 tokens. That's the `state` you send plus the
  questions" ([Jev hub](https://openrouter.ai/docs/guides/community/jev)). The endpoint record says
  `context_length: 32000` ([endpoints API](https://openrouter.ai/api/v1/models/typesafe/jev-1.13/endpoints)).
  **The two sources disagree**, and OpenRouter's figure is the more conservative. Through OpenRouter a
  30,273-token state answered and a 40k one was refused (findings S2).
- **Input.** Text only: "String, JSON object, or array of text values. No image, audio, or video input." English
  is the primary language ([Models](https://docs.typesafe.ai/models)). Accuracy falls as irrelevant state grows
  ("Jev suffers from context rot") ([jaggedness](https://docs.typesafe.ai/model-jaggedness/jev-1.13)).
- **Rate limits.** Native: 250,000 tokens/s and 1,200 requests/min. These are "adjusting dynamically … can change
  without notice" ([Models](https://docs.typesafe.ai/models)). OpenRouter-specific limits for Jev are not
  documented.
- **Batching** is many questions in one request. Whether OpenRouter's Batch API takes decisions, and
  streaming on either endpoint, are not documented.

## 4. Pricing, usage, latency

- $0.042 per Mtok input, and output is free ([Models](https://docs.typesafe.ai/models)).
- OpenRouter returns `usage.cost` in USD ([Jev hub](https://openrouter.ai/docs/guides/community/jev)); the
  native API returns tokens only ([API reference](https://docs.typesafe.ai/api)).
- The vendor claims 70–500 ms end to end
  ([launch blog](https://typesafe.ai/blog/introducing-system-one-models-and-jev)). Findings S4 has what we
  measured.

## 5. Calibration

- **What `confidence` is.** It is "a statistic computed from the probability distribution", not a separate
  estimate: it is 1.0 when all the mass sits on one option and falls as the mass spreads. The exact formula is
  not documented. The docs' demo approximates it for three options as `(3 × max − 1) / 2`, which generalises to
  `(n·max − 1)/(n − 1)` ([Confidence](https://docs.typesafe.ai/confidence)). Noul has no confidence.
- **No measurement is published.** The docs, the blog and [evals.typesafe.ai](https://evals.typesafe.ai/)
  give no calibration metric. The evals page scores against labels made by other LLMs, with no sample
  sizes.
- **Vendor-stated caveats.** Separate questions are not mutually consistent: two Nouls asking a question and its
  negation summed to 1.19, and a Noul gave 0.22 where the Choice form of the same question gave P(yes) = 0.01.
  "Don't carry a threshold tuned on a Noul over to a Choice". Score is "weak in numerical calibration". Jev is weak
  at counting, dates, indirection and adversarial state ([jaggedness](https://docs.typesafe.ai/model-jaggedness/jev-1.13)).
  Because aliases move, "if you have tuned confidence thresholds against a specific version, pin that version's ID"
  ([Models](https://docs.typesafe.ai/models)).

## 6. Data handling

- **TypeSafe.** "Jev is not trained on customer requests or responses". ZDR is available for enterprise customers
  ([Models](https://docs.typesafe.ai/models), [Legal](https://docs.typesafe.ai/legal)). Retention periods are in
  the [DPA](https://typesafe.ai/legal/data-processing), which we did not read.
- **Via OpenRouter.** The provider data policy for the TypeSafe endpoint is `training: false,
  trainingOpenRouter: false, retainsPrompts: false, canPublish: false` (embedded in the model page payload for
  [typesafe/jev-1.13](https://openrouter.ai/typesafe/jev-1.13); that page renders 404 to fetchers).
  `session_id` is "never sent to the provider"
  ([Decisions reference](https://openrouter.ai/docs/api/api-reference/alphadecisions/submit-a-decisions-request)).

## 7. SDKs and compatibility

- `@typesafe-ai/sdk` (Node ≥ 20) and `typesafe-sdk` (Python ≥ 3.10) retry 429 and 529 with backoff, and
  can point at OpenRouter with `baseURL: "https://openrouter.ai/api"`
  ([SDK guide](https://openrouter.ai/docs/guides/community/typesafe-sdk)). awf calls the HTTP API
  directly.
- OpenAI-compatible clients can't call Jev ([Jev hub](https://openrouter.ai/docs/guides/community/jev)).
- [system-one-adapter-python](https://github.com/typesafe-ai/system-one-adapter-python) is TypeSafe's own
  adapter that serves the same three question types over OpenAI, Anthropic and Gemini models.

## 8. Comparable APIs

- **Cohere Classify** (`POST /v1/classify`): at most 96 inputs, labels from examples or a fine-tune rather
  than a rubric, a confidence per label, and a multi-label mode
  ([reference](https://docs.cohere.com/reference/classify)).
- **OpenAI logprobs:** at most 20 alternatives per token position
  ([openai-openapi](https://github.com/openai/openai-openapi)). With an enum schema that gives a truncated,
  uncalibrated distribution, and multi-token labels need extra work.
- **Plain structured outputs** give a closed set, and any probability is self-reported.
- Anthropic, Gemini and others were not surveyed.

## Implications for a provider-neutral typed-decision abstraction

awf's shape is `wf.decisions.decide`: one state, many questions, three types, and a distribution with every
answer ([story 006](../stories/006-typed-decisions.md)). Where another provider would differ:

1. **The distribution.** Jev returns a full one, logprobs a truncated one, structured outputs none. One
   trained for calibration, one read from logprobs and one self-reported are not the same "confidence".
2. **Confidence.** Jev's is a vendor statistic over the distribution, yes/no has none, and Cohere's is per
   label.
3. **Multi-label.** Cohere has it; Jev needs one yes/no per label, whose sum is unconstrained.
4. **Caps.** Jev takes 255 options and 10 levels, logprobs 20 alternatives, Cohere 96 inputs.
5. **Many questions over one state.** Jev answers them in isolation for almost nothing extra. An LLM needs
   a call each, or one call whose answers can influence each other.
6. **Pinning.** Aliases move, and thresholds hold only for the version they were fitted on, so the resolved
   `model` belongs in the record.
7. **Cost.** OpenRouter reports it; elsewhere it has to be computed from tokens.
8. **Not offered by any decision provider:** free-form values, numeric extraction, nested results.
