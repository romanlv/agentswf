# Findings

What the experiments settled, and what is still live. The plan they feed is
[`../foundation.md`](../foundation.md).

The long per-experiment reports were removed on 2026-09-17. They narrated `poc1` code — `cli.ts`,
`result-layer.ts`, `trial.ts`, `runner.ts`, `backends/` — that the Stage 0 move deleted or archived,
and one of them (`e2-design.md`) had been refuted by its own sibling without either saying so. The
prose is in git (`git show ee0df49:docs/findings/`). The numbers are not in git alone: every figure
below is re-derivable from committed raw data, except where marked.

| | question | verdict |
|---|---|---|
| E1 | can each harness be driven as a pane and headless? | **yes, 48/48** |
| E2 | how often does a terminal agent hand a value back? | **480/480 — 4 needed a nudge** |
| E3 | what does a call cost? | **pane per call; pooling buys time, not tokens** |
| E4 | how many agents at once? | **not run** — see [`../../experiments/e4-concurrency/`](../../experiments/e4-concurrency/) |
| E5 | does the schema error get it to self-correct? | **yes, 240/240 — and it should not have to** |
| E6 | does the journal replay? | **yes, and it is not enough** |
| E7 | does forking a prepared agent save anything? | **correctness yes, tokens almost never** — superseded by F1–F9 |
| X1–X18 | what can srt and docker hold? | **both hold the seam; docker's door is a relay** — see [`sandbox-providers.md`](sandbox-providers.md) |
| S1–S10 | what does a System One model (Jev) do on awf's questions? | **matches findings well; grades severity only after re-thresholding** — see [`system-one-models.md`](system-one-models.md) |
| K1–K12 | can each harness be held to the skills a workflow names? | **yes, each by its own route; codex only through its home** — see [`agent-skills.md`](agent-skills.md) |
| C1–C10 | does each harness compact natively, with a workflow's focus? | **claude, codex and pi do, each its own way, and fork the result; cursor only in its TUI** — see [`native-compaction.md`](native-compaction.md) |
| M1–M6 | how does each harness take an effort and a model, at launch, on resume and in a pane? | **every headless resume honours both; claude and pi switch in a pane by a typed command, codex by its picker; claude's typed switch and cursor's `--model` save to the operator's config** — see [`agent-effort.md`](agent-effort.md) |
| F1–F11 | does a forked session read its parent's prompt cache? | **claude in every placement; pi, codex and cursor when the fork keeps its parent's cache key** — see [`fork-cache.md`](fork-cache.md) |
| P1–P6 | do agents operate the messaging protocol, before it is built? | **waiting and replying, 40/40 each; a request held into a run stalls sol until its check-in; forged operator text obeyed 1/60** — see [`messaging-protocol.md`](messaging-protocol.md) |
| CS1–CS9 | can a claude agent message other claudes around awf? | **outside a sandbox, any claude sharing `~/.claude`; in one, none. Withholding the variables does nothing; `refuse` stops receiving only** — see [`claude-session-messaging.md`](claude-session-messaging.md) |
| R1–R8 | do agents use `--await-reply` on the built engine (M2)? | **yes, 80/80 on claude headless and in a pane, codex and pi, and 20/20 on agy headless; cursor 11/20, its turns timing out; "add `--await-reply`" put the flag after the peer 60/60 until the prompt showed it** — see [`messaging-m2.md`](messaging-m2.md) |
| A1–A21 | what does agy, Google's Antigravity CLI, take to run as a harness? | **headless by stream-json on stdin; it resumes, forks by ACP, compacts with a focus everywhere, and logs each request; it runs in a sandbox from a copy of its login file, with local ports open, and only a tool list turns its search off; no skills; a fork misses its parent's cache** — see [`antigravity-harness.md`](antigravity-harness.md) |
| H1–H3 | does a headless session resume after hours, and at what cost? | **claude and codex resume after 2 h and remember the investigation; claude rewrites its context to the cache, codex showed no cold cost** — see [`resume-after-hours.md`](resume-after-hours.md) |

E1's removed report read 24/24; that counted one prompt-size arm of the 48 rows in
`e1/results/e1.jsonl`. [`../foundation.md`](../foundation.md) §2 carries the corrected number.

## Carried in foundation.md

These conclusions changed the design and are stated where the design is. They are not repeated here:
delivery is feasible and needs a nudge policy; a subscription pane is charged to nobody on the
measured account; cost is a domain, not a metric; branching a session
re-pays the context and continuing it keeps the cache; schema constraints belong in the prompt; a
tool call returning success is not evidence the model received anything. See §2, §4, §6, §7 and §8.

## Recorded only here

Each of these survived the reports because nothing else in the repository holds it.

**Send the schema, not a rendering of it.** `describe()` renders the shape and drops `minimum`,
`maximum`, `minItems`, `minLength` and `additionalProperties` — every constraint the validator
enforces. First-attempt validity was 0/160 without the schema in the prompt and 80/80 with it. E5
offered two fixes, widening `describe()` or appending the schema. The second was taken on
2026-09-24: the operation prompt carries the schema itself, and the value goes in a quoted heredoc
rather than a quoted argument, which broke once on shell quoting. That prompt gave 20/20 valid
first answers and no broken commands on headless codex (story 002, human review).

**Keep the per-field error text anyway.** It costs 2.00 attempts against 2.90–4.95 for a bare
refusal, worst case 11. It also steers the *value*, not only its shape: corrected values pin to the
boundary the message names. A rejection is not a neutral event when the value matters.

**Nothing bounds the attempt count.** E5 measured the loop and says nothing about where a cap
belongs. A deadline is a different axis.

**What the journal cannot replay** — the detail behind §10's "after deciding effect boundaries".
All six replay properties hold, and the key covers only what goes into the prompt. So: a step whose
real input is the working tree replays a stale answer silently; a resume re-runs every side effect
the script itself performs; an agent's side effects do not replay with its value at all; a clock,
counter or random value in a prompt caches nothing and nothing currently looks at the 0% hit rate;
an unstable fan-out admission order replays none of itself, which chained keys and a global slot
pool make the default shape rather than an edge case; and harness version, unpinned model, tool
config and pane environment are not in the key. The cheap repair is a caller-computed digest of
out-of-band inputs in the fingerprint, which turns a silent wrong replay into a correct miss.
Resume's honest scope is read-only fan-outs over inputs pinned in the prompt.

**Fork's real capability is not whether it can.** Every harness that forks does it natively and
inherits context correctly, so "can it fork" is the uninteresting question. The economics split by
**(harness, backend)**: a warm headless claude fork costs about what a resume costs; codex gets 33%
of its input cached where a resume gets 96%; pi pays about 7x a resume; cursor has no fork (all
since superseded, below). In a
pane it inverts — six pane forks scored zero cache hits, so fourteen forks write the prefix fourteen
times where fourteen cold agents write it once, about 11x. A boolean fork capability cannot tell a
cheap fork from an expensive one, and §6 has since removed `pane | headless` — the axis the
economics split on — from every surface. Settle that before fork is ever exposed.

Re-measured 2026-10-01 ([`fork-cache.md`](fork-cache.md)), the split is by provider, not by
placement. Claude now resends a recorded system prompt, so its forks read the parent's cache in a
pane, headless and across the two. A provider that routes its cache by session misses unless the
fork keeps the parent's key, which pi, codex and cursor each can (F6, F10, F11).

**E7 is prose-only.** It was ad-hoc CLI probing, never committed: no scripts, no
`experiments/_archive/e7/`, no raw rows. Its numbers cannot be re-derived from this repository —
only re-measured. Everything above about fork rests on that.

**Operational traps, each of which cost a run.** A herdr server started from inside a Claude Code
session propagates `CLAUDE_*` into every pane, which turns off transcript saving; those agents record
no usage at all, and it silently zeroed part of E1's cost data. `agent_pane_busy` hit 10 of 24 fresh
pane starts, so the retry in `packages/harness/src/adapters/herdr.ts` is mandatory, not defensive.
`agent prompt --wait` on a slash command stalls for a fixed 5000ms window on claude, pi and cursor,
and submitting without `--wait` corrupts the next prompt 4 times in 4. A `/clear` reset is not
acknowledged and failed silently 2 times in 16 — nothing in the returned value would reveal the
cross-contamination.

**Pane scraping is unreliable, not impossible.** A short value on the live screen read back 80 times
out of 80; output that scrolled off the alternate screen is gone. `packages/harness/src/types.ts`
carries the hedge.

**A later experiment corrected an earlier one.** E3 found `e2/pane-cost.ts` double-counting claude
pane tokens — one API response is written to the log as several rows sharing a `message.id`. E2's
delivery conclusion is unaffected; its pane cache figures are inflated.

**A later measurement corrected E3's billing.** E3 read `claude -p` as billed metered on a
subscription login, untried against a bill. On 2026-11-24, `claude -p` on haiku with a claude.ai Max
login and no API key printed `apiKeySource: "none"` at init and a `rate_limit_event` on the plan's
`seven_day` window with `isUsingOverage: false` and overage refused as `out_of_credits`, and the call
answered: it could only have drawn on the plan. Anthropic's
[FAQ](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans)
says the same. awf dropped `meteredHeadless` and `metered: true` with it.

## What E4 should watch

E4 is the one remaining measurement that changes the engine rather than confirming it. Run it on
**codex**, which bills a pane and a headless call the same way, so the concurrency numbers come back
without a billing asymmetry mixed in; then repeat the pane arm on claude to find the rate-limit
ceiling. Two things the other experiments could not see because they ran one call at a time: whether
`agent_pane_busy` gets worse under load, and whether the nudge still lands. E3 lost 4 calls in 80
because it sends none; E2 missed 4 in 480 and the nudge recovered all of them.

## Trust

Numbers are from committed raw data, not from a summary:
[`e1`](../../experiments/_archive/e1/results/), [`e2`](../../experiments/_archive/e2/results/),
[`e3`](../../experiments/_archive/e3/results/), [`e5`](../../experiments/_archive/e5/results/).
E6's evidence is its two test files in the archive; it ran offline and produced no rows. E7 produced
nothing — see above.

E2's 100% is only meaningful because its negative control fails: pointing the run id at a decoy
produced 8 of 8 lost while the agents still settled `done`. Check the instrument before believing the
reading.
