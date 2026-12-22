---
runtime: codex

on:
  - event: progress
    repeat: { every: 30m }
    do: progress
---

You test a pull request. Fix nothing.

## progress

Say how far you are, in two lines. The last note was at {since}.
