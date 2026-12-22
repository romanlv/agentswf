---
title: Claude's workspace trust prompt, and the auto mode one after it
type: story
status: todo
priority: P1
epic: agent-config
discovered_in: "evals for a review workflow on agentswf 0.4.2, and a pty probe of claude 2.1.351, 2026-12-19"
depends_on: []
---

# Claude's workspace trust prompt, and the auto mode one after it

awf decides, on purpose, what it does at claude's "trust this folder" prompt and at the prompt
that can follow it, for a host agent, a sandboxed one and one in the lab's box.

Why it matters: this is one more dialog a person isn't there to answer
([[agent-permission-mode]]), and awf's answer to it today writes to the operator's own claude
config.

## Measured, claude 2.1.351 in a pty

- An untrusted working folder inside a repository asks "This folder is part of the repository at
  {main working tree}". Trusting that exact folder stops it, and so does trusting the repository's
  root. Trusting a parent that is no repository doesn't.
- awf's sandbox homes already trust the agent's real working folder; no prompt showed for a
  worktree or a subfolder there.

## Gaps

1. **The box.** Under `awf run --in`, which is every lab trial, only the trial's scratch folder
   is trusted. An agent whose working folder is the code folder, or a clone made during the run,
   gets the prompt.
2. **Host panes.** awf answers the prompt itself in every pane (`acceptWorkspaceTrust: true`,
   `packages/engine/src/operator-runtime.ts`; down, then enter, in
   `packages/harness/src/adapters/herdr.ts`). With no sandbox that writes trust for the whole
   repository into the operator's own claude config, which nobody asked awf to change.
3. **A second prompt.** In a home in bypass mode, "Make auto mode your default permission mode?"
   follows. awf doesn't know it, and the agent stays at it. This is the likely cause of the hang
   the eval's authors reported.

## Open questions

- Q1: does awf stop answering the trust prompt for an agent with no sandbox, and end the turn
  with the prompt named instead? Or keep answering, and say so in the guide's security page?
- Q2: how does the box trust a working folder known only at run time: every folder the box
  writes or reads, or the folder each agent is opened in, as it is opened?
- Q3: at the auto mode prompt, does awf answer, and what? Declining keeps the mode the home was
  made with. If the answer is "know it and decline", that part is a small fix.

Notes: [[agent-permission-mode]] holds which mode awf passes and the rule that nobody asks a
human; `packages/harness/src/harnesses/claude-settings.ts` already turns off one auto mode
dialog, from 2.1.317.
