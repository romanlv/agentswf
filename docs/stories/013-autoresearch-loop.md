---
id: "013"
title: Let an agent propose review workflows and keep the better ones
summary: "`awf-lab loop` has an agent write one changed workflow per try from the tuning cases' feedback, compares it with the best so far, keeps it only when better, and checks the winner once on cases held out before the first proposal."
type: story
status: in-progress
depends_on: ["011"]
---

# Let an agent propose review workflows and keep the better ones

A proposer agent reads what the current best workflow got wrong on the tuning cases, writes one
change with one hypothesis, and the lab keeps it only on [story 011](011-compare-variants.md)'s
`better`. No person is in the loop ([ADR 0002](../adr/0002-autoresearch-lives-here.md)).

**Where it stands.** All six tasks are built and one live loop has run (2026-10-01). What that loop
showed is missing is in [`loop-next`](todo/loop-next.md), which is the work left. The story has not
been presented for approval.

**What was replaced.** This story built the loop for reviews only. [Story
044](044-cases-for-a-workflow.md) rebuilt it for any dataset with a `compare`, and the review
version is gone. How the loop works now: [Autoresearch](../../site/guide/autoresearch.md) and the
[reference](../../site/reference/awf-lab.md#loop). The changes from this story:

| Here | Now |
| --- | --- |
| the holdout listed by id in `awf-lab.json` | `holdout: true` in a case's `key.md` |
| a trial whole in a docker container, its network open | the lab's srt box, its network closed unless listed |
| a candidate is one `workflow.ts` | a copy of the code; the loop's `edit` globs say what a try may change |
| `program.md` | the loop's `brief` |
| `loop {name}`, `loop --final` | `loop run`, `loop final`, `loop patch` |

## Decisions

- **Generated code runs where the key is not** (task 2). A sandbox around the agents leaves the
  workflow's own code on the host, where it could read the key.
- **The holdout is fixed before the first proposal** and refused everywhere but the final check. The
  proposer never sees those cases. The first split was 23 tuning and 10 held out; at 10 × 2 trials
  the final check resolves about 0.2, so it catches a collapse, not a small overfit (accepted by the
  user, 2026-09-30).
- **The proposer writes workflow code**, not only prompts (the user, 2026-09-30). Rejected: a prompt
  file and arguments only, which is safer and simpler, and is one scope setting away if code proves
  unsafe; a Claude Code session following a skill, where the cap and the scope would be convention.
- **The candidate is never imported on the host**, and a try's code can't hold key text: about 40
  characters of a tuning key's text refuse it.
- **An unpriced run counts as the mean of its kind, never as zero.** A free-looking proposer would
  hide from the cap.
- **A resume refuses a changed definition.** A try cut short and redone once reused its name, so its
  earlier code's trials could count for new code.
- **A lost login or a slow shutdown says nothing about the workflow**, so such a trial must not
  count as one that found nothing: it would bias every comparison.
- **Each harness's login is checked when its first agent opens**, not at start, so a codex-only run
  in a box needs no claude login handed to generated code.

## Measured

Costs are list price.

- **E-a**, a trial whole in the docker image (2026-09-30): it worked with bun, git and codex inside,
  about 1.5 s to start and 3 s to restore. A checkout mounted whole exposes its `.env`, so mount the
  packages. A reused home kept an earlier session, so each trial needs a fresh one.
- **The reviewed project's own review skill** (2026-10-01), first 8 tuning cases: three agents with
  one lens each (`air-lenses`) reached weighted recall 0.41 against 0.20 for one agent with the
  project's `air-code-review` skill (`air-skill`), +0.24 [+0.09, +0.40], won 7 and lost none, at 2.8
  times the cost. The skill alone matched a bare agent.

### The first live loop

Task 6, 2026-10-01, every agent on codex `gpt-6.1-sol`, 23 tuning cases, 1 trial a case, a $25 cap.
The start was one agent (`air-single`), since a gain of about +0.24 was known to exist and the try
tested whether the loop finds one.

- **Result:** the start had weighted recall 0.25 at $0.28 a review. Try 1 added a second turn
  tracing each change to its callers, tests and dependencies (predicted +0.12): +0.035 [−0.01,
  +0.08], won 6, tied 16, lost 1, +$0.29 a review, 2.2 times the time. Undecided at the end of the
  plan, so discarded.
- **Cost:** about $29 against the $25 cap, about 3 hours for the try. The overrun came from a resume
  that didn't know what was spent before the cut.
- **A try is too dear to reject.** The look at 16 cases didn't stop it, since +0.05 was still in
  reach.
- **The proposer is the cheapest step and thought least**: one minute, 50 reasoning tokens, $0.05.
- **With 1 trial a case the resolution is unknown**, so the proposer had no target size.
- **A fresh home drops the operator's harness config.** codex ran `gpt-6.1-sol` at its default
  effort, `low`, and found nothing on 3 of 8 cases. [Story 020](020-agent-effort.md) made effort a
  setting.
- **codex 0.157.1 refuses `gpt-6.1-sol` on a ChatGPT login**; 0.159.3 takes it.

## Left out

Everything still wanted is in [`loop-next`](todo/loop-next.md) and
[`comparison-efficiency`](todo/comparison-efficiency.md). Growing the dataset to about 40 tuning and
20 held-out cases is the data repository's.
