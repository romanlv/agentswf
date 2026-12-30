---
id: "016"
title: Fork an agent so new agents start from what it knows, from the cache
type: story
status: done
---

# Fork an agent so new agents start from what it knows, from the cache

`agent.fork({ key })` opens a new agent on a copy of an agent's session, made by the harness's own
fork with no model call, so several agents can start from one agent's understanding and read it from
the provider's cache. The decision is
[ADR 0009](../adr/0009-a-fork-is-a-new-agent-on-a-copy-of-the-session.md); the cache, per harness, is
in [`fork-cache.md`](../findings/fork-cache.md), F1–F11.

## Decisions

- **The copy is taken when the fork is asked for**, in the parent's queue. Forking at the child's
  first turn would include turns after the point asked for, or hold the parent's queue and deadlock a
  workflow that runs the parent first. The child opens after the parent's slot ends.
- **A fork is bounded by a minute of its own**: it asks no model, and an unbounded one would hold the
  parent's queue. A fork that was not made frees its key.
- **`agents.open({ from })` was rejected**: its spec would carry a runtime the fork may not change,
  and lose the ordering in the parent's queue.
- **Session files are copied only between homes**, where no harness command reaches. Within a home the
  harness makes the fork, which survives its format changing. Cursor is the exception: it has no fork
  command, so its chat directory is copied.
- **A parent with a home of its own** (task 5: a sandbox, or codex given skills on the host) has its
  session files copied out first, and the fork is made in the child's home. Nothing may be added to
  the parent's home, whose every session is read as the parent's usage. A sandboxed agent can write
  its home, so the copy follows no link and takes only regular files with one link.
- **pi's fork is a file two levels below its sessions root** (`sessions/awf-forks/{uuid}/`), found
  only by path. It keeps its parent's id, so a lookup by id must never reach it.
- **A fork's copied context holds its parent's launcher and call ids.** The control plane refuses a
  result sent that way, and the fork's session is not counted as the parent's.
- **Claude's printed cost is the session's running total** (task 1, F9): a turn's charge is the
  difference from the last one, and a fork's baseline is the total its fork printed. pi prints a cost
  per request, so its turn's is their sum.
- **Codex: a fork's rollout takes its parent's `session_id`**, the key codex caches by (F10). A
  subagent is then told from a fork by `parent_thread_id`, not by the session id they share.

## Measured

- Herdr names no session for an awf-started codex pane, nor for a claude pane in a sandbox. Both are
  found in the harness's own files by the operation id every prompt carries.
- First-turn cache shares in the live eval, 2026-10-03: claude 0.98 in a pane, headless and pane to
  headless; 0.80 headless to pane and pane compacted; 0.71 headless compacted. pi 0.91, and 0.98
  compacted. Codex with its parent's id, 2026-10-04: 0.97 in a pane, 0.90 headless, 0.97 and 0.94
  compacted. All twelve cases cost about $1.40 at list prices.
- pi in a sandbox read nothing from the cache, its parent no more than its fork.
- Claude Code 2.1.288 shows a pasted prompt of more than about three lines as `<pasted_content>`, and
  sonnet would not act on it with no words outside the paste. Typing long prompts in full was the
  first fix; it lost their start, so now a short line is typed before the paste (`promptLead`).

## Left out

- Forking at an earlier point, or with another model, sandbox or skills (ADR 0009).
- Warming the cache at a compacted fork point: one small summary per child is the whole loss.
- pi on an Anthropic model: a default fork should hit, not measured.
- A cursor fork whose copy fails leaves a partial chat directory under an id no agent resumes.
- The context's size, to a workflow: [`context-size`](todo/context-size.md).
