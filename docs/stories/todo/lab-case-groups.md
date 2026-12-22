---
title: Data that cases of several datasets share
type: story
status: todo
priority: P3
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

## Checked 2026-12-19

- There is no shared folder at the lab's level. A key's `shared` path must sit inside its own
  data folder's `shared/`, and a symlink there is refused.
- Two entries in the lab's config can set `data` to one folder. Both datasets then read the same
  `shared/`, and the same `cases/`: each would run the other's cases unless its run names cases or
  tags.

## Open questions

- Q1: is one data folder for both datasets, each choosing its cases by tag, good enough to write
  down as the way? Or does a dataset need data from a folder that isn't its own?

Notes: `site/reference/awf-lab.md`, the data folder, the key's `shared`, and `datasets` in the
config. The guide's section on `shared` for one subject's cases went in with cca186e3.
