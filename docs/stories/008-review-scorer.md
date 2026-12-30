---
id: "008"
title: Score a review variant against a case's answer key
type: story
status: done
---

# Score a review variant against a case's answer key

`awf-lab` ran a review variant on each case of a dataset, had a scorer workflow label its findings
against the key, and reported recall, precision, wrong claims, noise, cost and time from stored
records. The story also added the outcome `timed-out`, so a run that its own deadline ended counts
apart from a crash. Approved 2026-09-29.

**Replaced.** [Story 044](044-cases-for-a-workflow.md) retired the review kind: variants are
parameters of a `target.ts`, a scorer is a dataset's grader, and the commands and files are the
[awf-lab reference](../../site/reference/awf-lab.md)'s. The panel, match first and the review
metrics left `packages/lab`; the match grader is the data repository's. What survives here is the
vocabulary's reasoning, the decisions the lab still follows, and what was measured about scoring
reviews.

## Labels

| Label | Meaning |
| --- | --- |
| `hit` | gives a key issue's mechanism; each issue is hit once |
| `duplicate` | the same as an earlier finding |
| `new` | real, not in the key |
| `wrong` | a concrete claim the code refutes, including the right symptom with a false cause |
| `noise` | no concrete claim: vague, taste, praise, a question |
| `unsettled` | the key excluded it as unconfirmed, or the voters split and the tiebreak did not settle it |

`new`, `wrong` and `noise` had to cite the code the scorer read. A true finding the key lacks is
`new`, never `wrong`. Weighted recall is hits over issues, weighted 3, 2, 1 for must, should and
could. A trial that failed or timed out counted as finding nothing. Three controls checked a scorer:
`oracle` returned the key's own issues (must score 1.00), `nop` nothing (0.00), and `comments` the
review comments the key cites.

## Terms and where things are

The rule for words: where eval tools agree, use theirs; where they disagree, the plainest; a word of
our own only for something that is ours ([survey](../research/eval-orchestration.md)). The words in
use now are in the [reference](../../site/reference/awf-lab.md#words): story 044 calls a variant a
**column** and a scorer a **grader**. Words considered and refused:

- **sample** (Inspect, Ragas): also means one draw among several, awkward beside trials and subsets;
- **example** (LangSmith, DSPy): `examples/` holds workflows, and prompts hold few-shot examples;
- **target** for what is graded against: in LangSmith it is the system under test, which is what the
  lab's `target.ts` now means;
- **expected** as the name of the key: it reads as an exact output;
- **epochs**: a training word;
- **experiment** as a stored object: a report over records is the comparison.

## The command line, revised

The commands are gone; the rules they followed still hold
([survey](../research/eval-orchestration.md)): few verbs and one selection, the same flags on every
command; everything has an address, printed where it is shown and accepted back; re-running does
only what is missing, and `--dry-run` says what that is; results on stdout, progress on stderr,
`--json` with a published schema; the records are the interface, so a viewer holds nothing the
command line can't reach. Refused: an environment twin for every flag, a family of filter flags, a
server behind a viewer.

## Decisions

- **`awf run` per workflow, not `runWorkflow` in-process.** The run record stays the only interface,
  and every run gets an operator's runtime, sandboxes and accounting.
- **No eval framework hosts this** ([orchestration](../research/eval-orchestration.md)): none counts
  awf's spend, the hosted ones keep private data, and Inspect is a Python process beside Bun.
- **Identity is a declared semver, never a content hash** (the operator, 2026-09-29). The hash moved
  when a dataset folder did and orphaned two controls' scores, while it missed an engine change, a
  prompt read at run time and a model alias. A patch keeps results. Also refused: a list of old
  hashes a file vouches for, and an unchecked counter, which can't say how big a change was.
- **Timed out means the run's own deadline.** A stage deadline the workflow let escape is `failed`,
  and cancellation wins over both.
- **A scorer spans two model families where it can**, since models favour their own output.
- **Costs are list-price estimates, not bills.** Headless claude was labelled metered by a harness
  rule, and its printed cost was once reported as spend.

## Measured

Five cases of the first dataset, 2026-09-27.

### The first experiment

One trial each, scored by the panel (codex `gpt-6-sol` and claude `claude-sonnet-5`, `gpt-6-luna` on
splits). The catalogue is a 21-agent review; the single agents ran on claude.

| | catalogue-review | one-agent-bare | one-agent-skill |
| --- | --- | --- | --- |
| must-fix | 3/5 | 2/5 | 1/5 |
| should-fix | 5/9 | 0/9 | 0/9 |
| could-fix | 2/10 | 2/10 | 1/10 |
| weighted recall | 0.49 | 0.19 | 0.09 |
| precision | 0.93 | 1.00 | 1.00 |
| trial time, list price | 1h 18m, $13.38 | 36m, $5.79 | 21m, $4.92 |
| voters' κ, mean per case | 0.76 | 0.75 | 1.00 |

The catalogue won every case it finished; its trial on the other timed out at 50 minutes. Five cases
can't rank the two single agents.

### The scorers against each other

63 cited comments, 42 oracle findings, 54 fresh findings:

| Scorer | Comments right | Oracle right | κ with the panel | Failed | List price per score | Time per score |
| --- | --- | --- | --- | --- | --- | --- |
| panel | 87% | 100% | 0.89 with itself | 2 of 24 | $0.81 | 308s |
| cheap panel (luna, haiku) | — | — | — | 14 of 14 | $0.26 | 169s |
| one agent, one finding per turn (sol) | 87% | 100% | 0.87 | 1 of 20 | $0.39 | 442s |
| Jev first, then one agent (sol) | 89% | 100% | 0.86 | 0 of 22 | $0.10 | 109s |
| match first: Jev, then sol in codex and terra in pi, in srt | 86–90% | 100% | 0.84–0.87 | 0 of 22 | $0.15 | 60–64s |

- Two runs of one scorer differ by up to 4 points on the comments and 0.05 κ, so accuracy can't rank
  them. Time and price do.
- Haiku can't vote: it wrote the result command out as text on every case.
- A pilot's voters agreed on key comments (κ 0.97) but not on fresh findings (κ 0.21, 0.57 once told
  to read the code). Sonnet read no code in 12 of 13 calls unless told to.

### Match first

Jev matches each finding, text against text, to the key; a match at p 0.9 or above is settled, and
voters with the code label the rest.

- It settled 48–52% of the comments (97% right), all 42 oracle findings (100%) and 42% of the fresh
  ones (96–100%). Two runs picked the same top answer for 157 and 158 of 159.
- The cut: 0.95 settles fewer, all right; 0.85 and below drop to 92%, then 87%, on fresh findings.
- Asking whether a finding gives the cause and not only the symptom caught nothing and dropped 3 of
  42 oracle hits.
- **Jev picks among what it is offered.** With a finding's own issue held out of the key, it matched
  the next nearest at p 0.97. Held-out findings were recognised as real in 13 to 15 of 17: a floor
  to watch, not a rate.
- Replies in a merge request ("Fixed in {sha}") are most of sol's misses on the comments; reviewers
  don't write those.

### Time

- The panel on five cases at once took 14m 49s against 24m one at a time; match first took 5m 04s. A
  phase lasts as long as its slowest score. The second voter, sonnet, set the panel's pace: up to 14
  minutes and 3.3M tokens, mostly cached re-reads, where sol took about 5 minutes and 0.5M.
- 4 of 5 scoring timeouts ran beside a large trial or another scorer, so trials and scores were run
  as separate phases.
- Re-scoring only chosen findings cost about what whole trials would: a voter's cost is reading the
  change, key and code. It buys labels held fixed, not money.
- A run can end minutes after its deadline because the Mac slept
  ([`run-through-sleep`](todo/run-through-sleep.md)).
- Agents ran at an effort nobody chose, from the launching session's `CLAUDE_EFFORT` or the
  harness's own config, until [story 020](020-agent-effort.md).
- **Agents ran unsandboxed**, so a variant could have read the keys. A scan of all 298 transcripts
  of the first experiment found none that did. [Story 010](010-eval-isolation.md) closed it.
- **Two sonnet timeouts showed no tokens read.** The cause is unmeasured; the inherited `CLAUDE_*`
  environment is one suspect, withheld from every agent since 2026-10-02.

## Left out

- Whether a `new` finding the key never had is real: only the small held-out test above checks it.
- Five cited comments were labelled the same way by every scorer and against the key; which side is
  right is unread.
- A claude second voter, and growing the key from runs, moved to the data repository.
