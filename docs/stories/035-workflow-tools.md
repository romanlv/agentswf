---
id: "035"
title: "An agent calls a tool the workflow's code handles"
type: story
status: done
---

# An agent calls a tool the workflow's code handles

A workflow gives an agent named, typed tools. The agent calls one with `wfa tool` mid-turn, the
handler runs in the workflow's process, and its return value is the tool's result. Before this an
agent reached its workflow's code only by ending a turn. Use is in [Tools](../../site/guide/tools.md),
the rules in the [Workflow API](../../site/reference/workflow-api.md#tool) and
[`wfa tool`](../../site/reference/wfa.md#tool). Signed off 2026-11-06.

## Decisions

- **Q1. A shell command, not MCP.** MCP lists tools natively and checks input, but claude, codex and
  pi each take a server their own way, and cursor only from `.cursor/mcp.json` in the working
  directory or home. `wfa tool` works the same on all. An MCP server over the same request can
  follow; tool names leave room for its `mcp__{server}__` prefix.
- **Q2. A call is sent once.** If the connection drops, the agent is told the call may have run. A
  turn run again after a crash calls with new ids, so a handler whose effect must happen once keys
  it by what the effect is about, not by `call.id`.
- **Q3. A fork has its parent's tools** unless it gives its own; `tools: {}` gives none. None by
  default was rejected: its session would remember tools it can't call.
- **Q4. A fork's copied command is not guarded against,** for `wfa tool`, `wfa send` and `wfa reply`
  alike. It acts as its parent only while the parent is in a turn. Every guard costs every agent or
  every fork for a case few hit; the guards weighed are in [[agent-identity]].
- **Q5. `wfa tool` has exit codes of its own** (3 refused, 4 may have run), while other commands keep
  1 for a refusal: only a tool call has an outcome the agent must not guess at.
- **Q6. `ToolCall` is `id`, `agent` and `signal`.** Workflow code can't match an operation id to
  anything it holds.
- **Q7. A handler in a sealed stage's message turn can't run another agent,** as no code there can.
- **Q8. The name is `tools`;** [`permissions.md`](../design/permissions.md) calls the harness's own
  tools capabilities.
- **Q9. A simple input is taught as flags, in single quotes,** for `wfa tool` and `wfa result`; JSON
  is always accepted. Flags held their bounds better than the schema (M1), and double quotes let the
  shell change free text with no error.
- **Q10. `tool()` types the handler; `open` and `fork` aren't generic over the tool map.** The
  handler sits beside the schema it is typed from, so TypeScript 5.9 infers the entry as `unknown`.
- **Q11. A call's budget is 30 s by default,** a tool sets its own, `false` leaves only the
  operation's deadline, and there is no cap (the operator). No budget fits under every harness's
  shell limit (M2), and a backgrounded call isn't lost.
- **The same call made again while it runs joins it, once.** codex hands a slow command back with
  nothing to poll and calls again; rewording `tool-busy` didn't stop it. Rejected: a codex-only
  lesson line, a default under 10 s, and making every author's handler safe to run twice.
- **One call at a time per agent** (`tool-busy`), so a waiting call can't hold the control
  connections all agents share.
- **The lesson goes in every operation's prompt,** so a compaction never loses it. A separate command
  to list schemas was rejected: a cheap model may skip it.
- **Handlers are not compared on reopen:** two closures are never equal, so every reopen would
  conflict. Tools match by name, description and schema.
- **Tools belong to an agent, not the workflow:** holding one is the permission.
- **A generic `wf signal {name} {json}` was rejected:** the same reach with no description, schema or
  result for the agent.

## Measured

- **M1. Flags or JSON**, 2026-10-25, headless, on a stand-in `wf`; three tool calls and a result per
  trial.
  - Told only to "quote values", codex double-quoted free text in 3 of 5 trials, so `$HOME` and
    backticks were expanded and the calls succeeded with the wrong text.
  - With the single-quote rule, 10 trials per form on claude `claude-haiku-5-5`, codex `gpt-6-luna`
    and cursor `composer-2.5`: tools right first time 30/30 per harness in both forms; `wf result`
    30/30 with flags and 28/30 with JSON. The prompt was 1,583 characters with flags, 2,051 with JSON.
  - A command with nothing piped had `/dev/null` as standard input, and every heredoc was a file.
- **M2. A harness's own limit on a shell command**, 2026-10-26, from source and docs, probed on codex
  and cursor:
  - claude 2.1.310: 120 s by default, 600 s at most, then moved to the background (docs, not probed);
  - codex 0.164.0: handed back after 10 s by default, 30 s at most, to poll with `write_stdin`; it
    dies with the session if the agent doesn't poll, and in both probes the agent didn't;
  - cursor 2026.10.22: moved to the background at 30 s with an output file, which the agent read;
  - pi 0.87.1: no limit unless the model sets one, which kills the process tree.
- **Live from the lesson alone**, 2026-10-26: codex and cursor headless and in panes, and claude in a
  pane, were right first time, 4 calls each with no refusal. pi, on
  `openrouter/deepseek/deepseek-v4.1-flash`, ran two tools in parallel shell commands; `tool-busy`
  cost it one retry.

## Left out

- An MCP server for the tools (Q1), and tools for the calling session or its fork.
- A handler that starts a turn and then cancels it, while that turn's handler runs work on the first
  handler's agent, isn't refused: it waits 5 s for the settle and leaves that work queued. Refusing
  it would mean tracking which handler started a turn, and would refuse fair cancels.
- A `wfa tool` that arrives while a `wfa result` is being accepted can start, and the turn's end then
  cancels it.
