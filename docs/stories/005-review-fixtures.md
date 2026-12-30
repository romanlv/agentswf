---
id: "005"
title: Replay old MRs as review tests with an answer key
type: story
status: done
---

# Replay old MRs as review tests with an answer key

A **fixture** is an old merge request (MR) frozen at the moment review started, plus an **answer
key** of the real problems found in it, each graded. The story defined the format, its checker, and
the tools that build a set from a GitLab project (`collect`, `draft-key`), and built a first set
of 33. Approved 2026-09-26.

**Replaced.** [Story 044](044-cases-for-a-workflow.md) made `awf-lab` run cases for any workflow.
The fixture format, its checker, `collect` and `draft-key` left `packages/lab` for the private data
repository, and the sets run there as cases ([ADR
0003](../adr/0003-autoresearch-tools-here-project-data-there.md)). What follows is why the format is
as it is. The sources behind it are in
[`review-eval-prior-art`](../research/review-eval-prior-art.md).

## The format

- **What the reviewer gets:** the code at `head` with its real history up to there
  (`snapshot.bundle`, plus a clone of the main branch), and the title and description as they read
  when review started (`request.md`), bot text removed. The final description gives answers away.
- **What only the key sees:** the later pushes (`key/fixes.bundle`), the raw comments, every vote,
  and `key.json`. `fixture.json` stays out of the reviewer's reach too: it names the MR.
- **The key** holds `issues` (mechanism, severity, category, `scope`: caused by the change or
  already nearby, where it is visible, locations, how it was confirmed, sources), `refuted` claims,
  and `excluded` comments with why: `not-in-snapshot`, `unconfirmed`, `preference`, `not-a-claim`.
- **The set's digest** covers `fixture.json` and `request.md`, not the key. The key is meant to grow
  without resealing, and each score records the key revision it used.

## Grading

Severity says what should happen to the MR, not how bad the problem sounds:

- `must-fix`: harm after merge with today's code and data that the base didn't have, with a named
  trigger;
- `should-fix`: a concrete, likely next trigger (a caller due to move onto the code, a pattern
  others will copy), or a changed behaviour no test exercises;
- `could-fix`: the trigger needs data validation already rejects, misuse, or contrived settings;
  also the most a problem the MR neither causes nor worsens can be;
- `nit`: no effect on behaviour.

Categories: `correctness`, `security`, `performance`, `tests`, `design`, `maintainability`,
`docs-style`, and `slop`, code or text that shouldn't exist at all. `slop` is apart from
`maintainability` because it is the kind most worth tracking and no published review benchmark
counts it.

## Decisions

- **Review started at the last push before the first code comment** by anyone but the author; bots
  count. Comments are dated by timestamp only, since GitLab rewrites their positions.
- **A problem that exists only in a later push is excluded**: reviewing `head` can't find it, so a
  reviewer is neither credited nor penalised.
- **The mechanism is written fresh**, as what goes wrong and never the fix. People describe one bug
  differently, and a judge matches on what goes wrong.
- **A true comment is never marked wrong**, and who raised a problem is not recorded: a real problem
  is real whoever raised it. The scorer chooses what to count, so the key keeps everything.
- **No person checks keys.** Code checks what it can. Three graders from two model families vote on
  the rest, and the drafter doesn't vote, since it finds its own issues real. An issue stays when
  most find it real, with their median severity.
- **Severity is a decision procedure.** The first drafts graded 17 of 38 issues `must-fix`; a
  sharper rubric and the graders' median brought it to 6 of 37.
- **`collect` is plain code.** It had two agent judges (which push was read, which text a bot
  wrote); on five real MRs neither changed anything.
- **A set takes merged MRs whose key has at least two `must-fix` or `should-fix` problems the MR
  caused.** So it has no clean MRs and can't measure false alarms on good code. An MR with no
  comments usually means nobody looked.
- **Rejected:** tests as the proof that a problem is real (c-CRAB), since only a sixth of comments
  survive it and design, docs and slop can't be tested; the earlier review tool's notes as the main
  source, since they cover one reviewer and are edited after the fact; Harbor's or Inspect's format,
  since both are built around one model answering a task.

## Measured

The first set, built 2026-09-26 from 61 MRs of a private project:

- 33 fixtures: 264 issues, 37 refuted claims, 320 comments left out. 28 MRs left out: 26 had fewer
  than two serious problems the MR caused, one was closed unmerged, one had no reviewer but its
  author.
- Severity: 28 must-fix, 82 should-fix, 118 could-fix, 36 nit. 227 caused by the MR, 37 already
  there.
- Category: 166 correctness, 27 docs-style, 23 tests, 13 performance, 11 slop, 8 each of security,
  design and maintainability.
- Visible in: 129 the diff, 42 the changed file, 93 only the wider repository.
- Confirmed by: 237 a later fix, 18 the author accepting it, 9 traced in the code.
- Of 296 drafted issues the graders split on whether it was real for 74, and on severity for 195;
  the majority voted 32 out.
- 226 agents, 56 minutes, $41.99 at list price. By hand a fixture took 70 to 90 minutes, mostly
  judgement.

## Left out

- Clean MRs, which need a way to know an MR is clean.
- A second version of one MR in a set: a fixture's folder is named by its MR.
- A GitHub collector.
