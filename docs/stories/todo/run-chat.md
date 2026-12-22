---
title: A person talks to a run while it works
type: story
status: todo
priority: P2
epic: authoring
discovered_in: "a request from the operator, 2026-12-14"
depends_on: []
---

# A person talks to a run while it works

A workflow takes a chat in a few lines: a side agent, the host, answers what the run is doing, and may ask
it for the changes the workflow allows, without stopping the agents at work.

Why it matters, in the operator's words: "One of the common patterns I see in my workflows: something
long-running that is doing the job, but I want to be able to talk to this workflow sometimes through chat.
It's either a side agent or something else, not sure. It does not matter what it is, it can be a module
that is built once and reused."

It ran in the experiment behind [[048-agent-definitions]], since removed. The host is told all the run knows, has awf
tools for the changes, and answers where it was asked: the run's chat, or a Jira, GitHub or Slack message
that names `@agent-qa`.

Notes: awf has the parts, participants and their `{key}:reply` (stories 032 and 034) and tools (035). The
experiment waits for the host's turn to end before the run acts on what it asked for. [[attended-agent]] is
another thing: a person typing into the agent that does the work.
