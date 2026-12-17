---
title: Cases that share data as a group
type: story
status: todo
priority: P2
epic: loop
discovered_in: "evals for a review workflow on agentswf 0.4.2, reported 2026-12-17"
depends_on: []
---

# Cases that share data as a group

Several cases of one data folder are built on data only that group shares, such as the rounds of
one merge request.

Why it matters: a case's input is its own `input/` over the data folder's `shared/`, and `cases/`
is one level. A review eval has several cases for each merge request, one a round, all on the same
repository bundle and thread. Its authors wanted `cases/{mr}/{round}`. What they wrote instead:
thin cases that point at `evals/mrs/{mr}/` and read it through `import.meta.dir`, which is outside
the copy the lab makes of a case's input and outside what it tracks to tell a stale result.

A key's `shared` already names the paths of `shared/` a case is built with, each a file or a whole
folder. So a group's data can sit at `shared/{mr}/` and each of its cases name it. That may be the
whole answer, and what is missing is a guide line.

## Open questions

- Q1: is `shared: [{mr}/]` in each case's key enough, with a guide section on case groups, or do
  cases nest (`cases/{group}/{case}`), a change to the data folder's format and to case ids?

Notes: `site/reference/awf-lab.md`, the data folder and the key's `shared`. First step is asking
the authors whether they tried the key's `shared`, and what it lacked.
