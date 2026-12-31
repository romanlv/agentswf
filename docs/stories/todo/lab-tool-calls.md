---
title: A trial keeps the tool calls its agents made
type: story
status: todo
priority: P2
epic: loop
discovered_in: "a comparison of code reviewers on agentswf 0.6.1, reported 2026-12-31"
depends_on: []
---

# A trial keeps the tool calls its agents made

A trial's folder keeps each agent's transcript, or the list of its tool calls, after its box is
deleted.

Why it matters: a dataset built on public pull requests is only fair if no agent looked the answer
up. The record's `reach.webSearch` is the setting, so for a finished trial nothing shows what an
agent called. The reporter copies transcripts out of `~/.awf/boxes/{id}` while trials run.

## Open questions

- Q1: the transcripts or a list of tool calls? A transcript answers any later question, but it is
  large and holds whatever the agent read. A list is a new record format to keep.
- Q2: does a kept transcript go through the key search the run's records do, as an agent may have
  printed a marker?

Notes: `packages/lab/src/lab/trial.ts` gathers what a trial keeps before its box goes. Harnesses
list their session files with `sessionFiles`, and `activityRow` reads a row as a tool call. agy's
`init` event names tools its agent lacks, so only its steps say what was called (agy 1.6.7).
