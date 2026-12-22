---
title: awf keeps every run
type: story
status: todo
priority: P2
epic: long-runs
discovered_in: "story 049's review before shipping, 2026-12-20"
depends_on: ["049"]
---

# awf keeps every run

awf deletes no run. Whether it should prune old ones, by age, count or outcome, and what a pruned
run leaves behind.

Why it matters: a schedule every few minutes makes thousands of runs in a month. Each keeps its
folder, and `awf tick` and `awf runs` read every one to find those that still matter. A tick over
5,000 returned event runs takes about 1 s on a Linux desktop.

## Open questions

- **Q1.** Does awf prune, or is removing `.awf/runs/{workflow}/{id}` the operator's job, said in
  the docs? A run id is what deduplicates an event and an `awf run --id`, so a removed run can be
  started again.
