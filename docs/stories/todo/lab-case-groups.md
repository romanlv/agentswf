---
title: Data that cases of several datasets share
type: story
status: todo
priority: P2
epic: loop
discovered_in: "evals for a review workflow on agentswf 0.4.2, reported 2026-12-17"
depends_on: []
---

# Data that cases of several datasets share

Several cases of one data folder are built on data only that group shares, such as the rounds of
one merge request.

Why it matters: a case's input is its own `input/` over the data folder's `shared/`, and `cases/`
is one level. A review eval has several cases for each merge request, one a round, all on the same
repository bundle and thread. Its authors wanted `cases/{mr}/{round}`. What they wrote instead:
thin cases that point at `evals/mrs/{mr}/` and read it through `import.meta.dir`, which is outside
the copy the lab makes of a case's input and outside what it tracks to tell a stale result.

## Answered 2026-12-17

The authors had not seen the key's `shared`. Data at `shared/{mr}/`, named by each of that merge
request's cases, covers a group inside one dataset, and flat case names (`2803-p9`) are fine once
the data is grouped. A guide section on it is being written as a small fix.

What is left: two datasets (`followup` and `verify`) use the same merge request's data, and
`shared/` belongs to one data folder. The data then sits twice or outside both. They put it
outside, in `evals/mrs/{mr}/`, read through `import.meta.dir`, which the lab neither copies into
the built case nor tracks for staleness.

## Open questions

- Q1: data several datasets share: a shared folder at the lab's level, a key's `shared` reaching a
  sibling dataset's, or two datasets pointing at one data folder (does `dataDir` already allow
  it)?

Notes: `site/reference/awf-lab.md`, the data folder and the key's `shared`. Check first whether
two datasets can name one data folder today; if they can, this is a guide line too.
