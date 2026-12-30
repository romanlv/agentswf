# Evaluating AI code review: benchmarks, industry, and what GitLab keeps

Checked 2026-09-25 for [story 005](../stories/005-review-fixtures.md). We read the code and data of
the open benchmarks, not only their papers. Vendor numbers are the vendors' own claims.

## Review benchmarks

- **[Martian Code Review Bench](https://github.com/withmartian/code-review-benchmark)** (MIT). 50 PRs,
  173 known problems with severity and category, no locations. The judge splits a review into single
  points; two are one "if a single code change would fix both". Its methodology says the key "caps at
  human performance" and punishes real finds that aren't in it.
- **[SWR-Bench](https://github.com/ZZR0/SWRench)** (MIT,
  [arXiv 2509.01494](https://arxiv.org/html/2509.01494v2)). 1,000 PRs frozen before the first review,
  half of them clean. A known problem was introduced by the PR, raised by a reviewer other than the
  author, confirmed in discussion and fixed by a later commit before merge. An LLM drafts these and
  code checks the commits. One judge call per PR labels everything, so a problem is hit only once
  (κ 0.71–0.87 against humans). PRs whose missed bugs SZZ traced to later commits are removed. The
  best system reaches 23% recall at 17% precision.
- **[SWE-PRBench](https://github.com/FoundryHQ-AI/swe-prbench)** (MIT, data CC BY 4.0,
  [arXiv 2603.26130](https://arxiv.org/html/2603.26130)). 350 PRs; the key is human comments filtered
  by rules. The judge labels findings confirmed, plausible or fabricated: "Not being in ground truth
  is NOT sufficient for FABRICATED." κ=0.75 on 30 validation samples. Each problem is tagged by where
  the evidence is. Models find 15–31% of human-flagged issues, and the top four are statistically
  indistinguishable.
- **[c-CRAB](https://github.com/c-CRAB-Benchmark/dataset)**
  ([arXiv 2603.23448](https://arxiv.org/html/2603.23448v2)). Each comment becomes a test that fails
  before the fix and passes after. Only 234 of 1,313 comments survive, from 184 of 671 PRs. It drops
  comments that hand over the fix. Tools score 20–32%.
- **[AACR-Bench](https://github.com/alibaba/aacr-bench)** (Alibaba, Apache-2.0). Six LLMs propose
  problems on top of the human comments, and over 80 engineers approve them in three rounds. It
  records which model proposed each, keeps the rejected claims, and tags whether the diff, the file
  or the repository is needed to see a problem.
- **CR-Bench** ([arXiv 2603.11078](https://arxiv.org/abs/2603.11078), no public code). Starts from
  SWE-bench bugs and traces them to the PR that introduced them. Labels: bug hit, valid suggestion,
  noise.

Every benchmark that runs agents gives a full clone, later history included, and asks the agent not
to look.

## How industry teams measure their reviewers

- **By comments acted on, in production.** Google checks whether the comment's issue is gone from the
  submitted code (50%, of which a hand check found 80% real fixes). Atlassian counts comments whose
  lines change in the next commit (39% for its bot, 44% for humans). Uber re-runs its reviewer five
  times on the final commit. Cursor has an LLM decide at merge time.
- **Offline and online rankings disagree** (Martian, CodeRabbit). Atlassian's offline matching
  against human comments matched on only 7% of PRs.
- **Noise is the main complaint.** Greptile's own audit: 19% good, 2% wrong, 79% nits. What worked:
  - dropping categories developers ignore (Uber; at Google useful comments rose from 54% to 66%);
  - blocking comments like ones the team downvoted (Greptile: acted on went from 19% to 55%);
  - several specific checks, not one "is this useful?" (Sourcery: from about 43% to 60%);
  - a verifier that tries to disprove each finding (Anthropic, Uber).
- **LLM judges of quality can be near random:** Greptile's 1–10 severity score was. At Atlassian a
  small trained classifier beat an LLM correctness filter.
- **What moved quality.** In Cursor's 40 experiments the biggest gain came from one agent with tools
  and aggressive prompts, more than from parallel passes and voting. At Atlassian review guidelines
  in the prompt helped most, and ticket context only 1–3%.
- **Vendor benchmarks are weak.** The same five repositories gave 82% or 45% recall depending on who
  ran it (DeepSource).

## Grading

- **Most review findings aren't bugs.** About three quarters are maintainability
  ([Mäntylä & Lassenius 2009](https://aaltodoc.aalto.fi/server/api/core/bitstreams/cab054e8-0c06-47ab-8754-54bb09a0a6d3/content);
  [Beller et al. 2014](http://sback.it/publications/msr2014.pdf)); at Microsoft bugs were 14% of
  review comments ([Bacchelli & Bird 2013](https://sback.it/publications/icse2013.pdf)).
- **Severity.** Tools use three to five levels. [Conventional Comments](https://conventionalcomments.org/)
  and [Google](https://google.github.io/eng-practices/review/reviewer/looking-for.html) separate
  blocking from non-blocking. The keys of story 005 name levels for what should happen to the MR.
- **True findings outside the key** are what scorers disagree on. CR-Bench has a label for them.
  Martian scores only the categories a profile selects, so one outside it costs nothing.
- **A bar for wrong claims.** Google's static analysis keeps a check only if developers act on at
  least 90% of what it flags ([Tricorder](https://research.google.com/pubs/archive/43322.pdf)).
- **Slop.** [SlopCodeBench](https://arxiv.org/abs/2603.24755) found agent code 2.3 times as verbose as
  code in 473 open-source Python repositories. We found no benchmark that scores a reviewer on
  catching slop.

## What we took, and what we didn't

- Freeze the code at the first review; keep everything the reviewer must never see in one folder
  (Harbor's `tests/`); check drafted keys mechanically (SWR-Bench).
- Write a problem as the problem, never the fix (c-CRAB). Tag where it can be seen (SWE-PRBench,
  AACR-Bench).
- "Not in the key" is never enough to call a finding wrong. Two findings are one if a single change
  fixes both. One judge call per case.
- An `oracle` variant that returns the key and a `nop` that returns nothing, as checks on the judge
  (Harbor).
- Not tests as the only proof: too few problems survive, and design and docs can't be tested.
- Not matching by line first (AACR-Bench's ±1 line): it punishes a correct finding pointed at a
  nearby line. Location is evidence, not a gate.
- Not developer action as the whole key: it counts fixes made to please the bot, and misses good
  comments that were ignored.

## What GitLab and git keep of a review

Counts from one private GitLab project: six MRs in detail, and the version list of 72.

- **Force-pushed commits can still be fetched.** All 78 missing ones came back in one `git fetch`
  taking 2.3 s. GitLab keeps no ref to them, so they may disappear.
- **Most MRs were rebased:** in at least 48 of 72 an earlier version's commits aren't in the final
  history.
- **GitLab deletes old diffs after a merge:** 589 of 651 versions of merged MRs have none. Git is the
  only reliable source for the code.
- **Comments move.** GitLab shows a comment on the newest version where its line exists and doesn't
  keep the original line. Only its timestamp, or a marker in its text, says which version it was
  written on.
- **An old description can be recovered,** through GraphQL only
  (`notes { systemNoteMetadata { descriptionVersion { description diff } } }`); REST returns 404.
- **"changed this line in version N" is unreliable:** it misses fixes in another file, and once named
  the wrong version.
- **"Resolved" means nothing:** every thread we sampled was resolved.
- **Accounts don't tell who wrote a comment.** The AI review posted from a human account, and one
  deleted account posted for three bots.
- **Source branches are deleted,** and squash merges leave the final commits off `main`.

What an earlier AI review of that project left, and five fixtures built from it by hand:

- Of 1,296 findings over 76 MRs, 88% were raised by the AI review itself, 88 by people, 43 by bots.
- 31 findings were rejected, and only about 15–20 of them were actually wrong.
- The final description gave answers away in 3 of 5 fixtures, and bot summaries were in it before
  review started in 4 of 5.
- A fixture took 70–90 minutes by hand, mostly on judgement: splitting comments into points, checking
  whether a later problem was already in the frozen code, and working out who wrote what.
