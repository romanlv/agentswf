---
id: "002"
title: Know what each run cost and how long it took
type: story
status: done
---

# Know what each run cost and how long it took

The engine records times, tokens and a list-price estimate for every agent in a run, with no workflow
code, so variants can be compared on price as well as quality. The story also added per-agent
placement, multi-turn headless sessions and the result prompt. How the figures read is in
[`foundation.md`](../foundation.md) §8 and the site's [cost guide](../../site/guide/cost.md). Approved
2026-09-24.

## Decisions

**What is recorded**

- **An estimate at list price, not only a charge.** A subscription charges nothing per run, and raw
  token counts do not compare: a cached input token costs about a tenth of an uncached one. The
  estimate is one number for every model, and a plan's allowance is drawn down roughly in proportion
  to list price.
- **Records hold what was observed; prices are applied when the run is summed.** A price stored on each
  record would fix one table for good. A run can be priced again with another.
- **Unknown is never zero.** An agent whose sessions were not found has no `spend`. One that was never
  asked anything has `spend: []`. A summary says how many agents are known, priced and billed.
- **A model is priced only as itself**: its id, with a release date or a context tag. A prefix match
  priced `gpt-5.5-pro` six times too low. Anything else is listed as unpriced.
- **Tokens are kept per model, and per subagent or not.** One total cannot be priced when an agent's
  subagents use another model.
- **The summary comes from `runWorkflow`**, not the CLI, so a program that calls the engine gets it.
- **Rate-limit percentages are not attributed to a run**: the whole account shares them.

**How it is read**

- **Once, after the host has closed, from the harness's own session files.** Reading as each operation
  settles loses the last request (experiments 4 and 14) and everything a timed-out agent spent. A
  pane's screen is lossy.
- **Every session an agent had is read**, found by the id its shell reports on each `wfa` call. Codex
  sessions cannot be found by directory and time, since a run's agents share one directory.
- **A session id comes from the agent, so it is not trusted.** It is matched against file names inside
  the harness's own directory, never used as a path. A pi reference may be a path, only inside pi's
  directory.
- **Codex is re-read while a turn is open**, every second, until the turn closes, nothing has changed
  for 10 s, or 20 s have passed. The other readers never report an open turn: every awf-launched
  claude session ends on its result call, so an "open" claude turn would cost the full wait each run.
- **An operation owns what was logged from its delivery to the next one's.** `settledAt` cannot close
  the window, as codex logs its last request after the answer is taken.
- **Billing is read from the login**, not the transcript, which does not say.

**Placement and follow-ups**

- **An agent's placement is part of its identity.** The engine is not told by a run-wide flag; an
  `awf run --headless` was built and replaced. A headless claude once needed `metered: true`, as
  `claude -p` was read as billed per token. A 2026-11-24 measurement showed it draws on the plan, and
  the flag is gone ([findings](../findings/README.md)).
- **An answered headless turn is left to finish, for at most 30 s.** Its closing message leaves a whole
  session to resume; killing it cuts the conversation after the answering tool call. An agent that
  keeps working after its answer would otherwise keep spending and changing files.
- **At the run's end the engine waits up to 10 s for such turns**, because a request killed in flight
  is never logged.
- **A pi session id that awf chose counts only if the turn ran.** Resuming one that a failed turn never
  created silently starts a new session without the agent's instructions.

**The result prompt**

- **A quoted heredoc, not indented, carrying the schema itself.** A quoted argument broke on shell
  quoting. An indented `WF_JSON` does not close a heredoc in sh, bash or zsh, so the value runs to the
  end of input and the rejection blames the value. Simple schemas are now taught as flags
  ([story 035](035-workflow-tools.md)).
- **A harness's own output schema is not used** (the owner's decision, 2026-09-24): `wfa result` is good
  enough. Measured on headless codex, 10 two-turn trials an arm: native `--output-schema` answers were
  valid 40/40, with one request a turn. `wf result` was as valid but one command broke on quoting; with
  the heredoc prompt 20/20 were valid first time. Turn 1 cost $0.0144 with the heredoc, $0.0192 with
  the quoted argument and $0.0125–0.0143 native. Strict mode refuses optional properties and open
  objects.

## Measured

2026-09-23, on codex CLI 0.156.1 and Claude Code 2.1.280 unless a line says otherwise.

- **Experiment 1.** Herdr's `agent_session` was null for codex after start, one turn and two turns. It
  cannot be relied on.
- **Experiments 2 and 3.** The agent's shell names its session: `CODEX_SESSION_ID` and
  `CODEX_THREAD_ID`, `CLAUDE_CODE_SESSION_ID`, `PI_SESSION_ID`. For pi, Herdr gives the session file's
  path.
- **Experiment 4.** Codex writes a turn's last `token_count` before Herdr reports the pane idle, but
  after the agent submitted: that last request was 18,980 of the turn's 37,921 tokens.
- **Experiment 7.** A Claude transcript says `service_tier: standard` whether or not the account is on a
  subscription.
- **Experiment 8.** `codex exec` saves its session files unless run with `--ephemeral`.
- **Experiment 9.** A failed pi request is logged with `stopReason: "error"` and zero usage. Claude logs
  an API error as `<synthetic>`.
- **Experiment 10.** pi's own `cost` is a list-price estimate even on a subscription, not a charge.
- **Experiment 11.** `/clear` in claude starts a new session, with a transcript of its own.
- **Experiment 12.** A codex subagent writes its own rollout, naming its root in `session_id` and its
  parent in `parent_thread_id`.
- **Experiment 14.** A released codex turn keeps going: its last request landed 1.6 s after
  `runWorkflow` had returned, 19,503 of the turn's 112,490 tokens.
- **Token classes differ.** OpenAI's `input_tokens` includes the cached part, and its `output_tokens`
  the reasoning. Claude's and pi's input excludes the cached part.
- **Claude logs a request once per content block**, the earlier rows partial. A forked subagent copies
  its parent's requests, partial or zeroed, so across files only a larger output replaces a row.
  Reading only the session file misses its subagents: a third or more of a delegating agent's tokens.
- **Codex totals must not be differenced.** A rollout carried over from a compacted thread opens on the
  old thread's total: one was counted as a single request of 54M tokens. Compaction requests have no
  `token_count` row, only a `token_usage_record` (CLI 0.155 on). Of 328 rollouts with both, `token_count`
  alone agreed on 315; the other 13 differed by compaction requests.
- **The readers were checked by an agent that never saw them.** It recomputed 21 agents' tokens from the
  raw files: every class matched, and every estimate to the last digit.
- A headless codex process exits about 2 s after it logs `task_complete`, which a follow-up waits for.

## Left out

- A turn stopped by the 30 s grace, or by a follow-up that has waited half its own time, can lose the
  request in flight.
- A codex agent that timed out mid-turn may spend on after its tab closes; only what it wrote within the
  20 s is counted.
- An agent its host cannot run is refused when it opens, after its siblings may have spent.
- Archived codex sessions are not searched.
- fish has no heredocs; the prompt is untested there.
- Spend limits: [`live-spend-limits`](todo/live-spend-limits.md).
