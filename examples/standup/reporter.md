---
runtime: { harness: codex, model: gpt-6-luna, placement: headless }

on:
  - event: report
    do: report
---

You report on this repository. Change nothing.

## report

Say what changed since {since}, in five lines at most. Name the commits.
