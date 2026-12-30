# Workflow interface map

How awf's interfaces are shaped and why. What each call does is on the site; these documents hold
the reasons, the rejected options and what is still open.

| Audience | Interface | Source |
| --- | --- | --- |
| Workflow author | public TypeScript interface | [`packages/contract/src/workflow/`](../../packages/contract/src/workflow/), documented in the [workflow API reference](../../site/reference/workflow-api.md) |
| Engine and harness adapter | internal TypeScript interface | [`packages/harness/src/adapter.ts`](../../packages/harness/src/adapter.ts) |
| Agent inside a session | prompt, skills, harness tools, the workflow's tools, and `wfa` | below, and the [`wfa` reference](../../site/reference/wfa.md) |

| Document | Holds |
| --- | --- |
| [messaging](messaging.md) | agents, people and code talking inside a run |
| [composition](composition.md) | participants outside a run, and one workflow calling another (not built) |
| [runs-and-stages](runs-and-stages.md) | continuing a run from its stages |
| [run-record](run-record.md) | what a run's folder holds, and how a crash is settled |
| [schedules-and-timers](schedules-and-timers.md) | why a schedule and a timer are two things |
| [pane-layout](pane-layout.md) | where a TUI agent's pane goes |
| [permissions](permissions.md) | what an agent can do to the machine |
| [evaluation](evaluation.md), [lab-config](lab-config.md) | trying a workflow against cases |
| [ideas](ideas.md) | raw notes, no decisions |

## Rules for the author API

One way to do each thing ([story 039](../stories/039-one-way-author-api.md)). The reasons that are
easy to undo by accident:

- **`run` and `start` stay two calls.** The engine has to know when the turn begins which it is: a
  started turn is recorded so it survives a crash or a park, and an awaited one isn't.
- **What may wake a run is declared in `events`**, a participant's messages to the code included
  (`{key}:reply`), so the definition says it without reading `run`.
- **No `*:reply` wildcard.** A workflow that declared one and also connected a coordinator for its
  agents would silently get that coordinator's messages in its code.
- **No colon in an agent's or participant's key.** `{key}:ended` and `{key}:reply` are awf's own
  event names, and such a key makes them ambiguous (decided 2026-11-02).
- **Grouping panes is the workflow's; the workspace and keeping panes are the operator's**, recorded
  in `run.json` so a run that wakes later keeps them.
- **A fork can't name a harness or model.** It continues its parent's session on them.
- **One duration grammar everywhere**, and one bound on a call, `timeout`, which can't reach past the
  stage, `parallel` or run around it. Records store milliseconds.
- **One word per state** in `wfa` and `awf`, so a script written against one reads the other.
- **`agentswf/workflow` exports an explicit list.** Anything exported is API to keep.

## Internal interface for the engine and adapters

`adapter.ts` is published as the `./adapter` subpath rather than through `index.ts`, so a caller
reaches it deliberately. The engine is configured with runtime aliases and exactly one run host, which
owns placement, inspection, continuation and cleanup. It opens one run through `host.openRun()` and
each logical agent through the run's `openAgent()`; the host calls an adapter's `activate()`, which
returns a `HarnessSession`.

The engine owns logical-agent identity, alias resolution, queue ordering, idempotency, admission,
usage collection and `run()`. The adapter owns translation to native harness commands, and
reconciling the terminal's state with a result actually reported. A fork comes back as a
`NativeFork`, which the engine passes unread to the child's activation as `continues`.

### Session adapters, not a Herdr dependency

A workflow chooses an agent's `placement`, `tui` or `headless`, and how its panes are grouped
([pane-layout](pane-layout.md)), in words every terminal multiplexer shares. Those are the only
provider details it sees.

Herdr is the first and default terminal host because the experiments exercised its lifecycle and
liveness. It is not an engine dependency or a workflow capability: direct-process execution already
runs a session with no multiplexer, and a tmux host would satisfy the same interface, reporting
unsupported capabilities honestly. Herdr's agent-kind mapping stays in the Herdr implementation.

The configuration admits one run host, which keeps selection outside workflow code: installing both
Herdr and tmux introduces no second routing language. `placement-host.ts` combines a pane host and a
headless one into it, each opened when an agent first needs it, and `session-core.ts` holds the
session lifecycle they share.

An adapter that can locate sessions it did not start advertises `outsideWake` and exposes `outside`,
for waking a session that holds an outside participant. None does yet
([composition](composition.md)).

## What an agent inside a session sees

The model does **not** receive `WorkflowContext`, `AgentRef`, runtime aliases, usage records, spend
information, or another way to control the workflow.

At activation it gets its working directory, the workflow's instructions, its skills, and the native
tools the adapter grants. Each operation's prompt teaches the result's flags or JSON Schema, the
messaging routes it has and their purposes, and the workflow's tools it holds. A route granted later
is announced in the next envelope. A nudge is another prompt in the same operation; a compaction is
the harness's own command, and the agent answers nothing for it.

**The launcher in the prompt is the one channel back.** The engine installs one launcher per agent
and puts its path in the prompt; the adapter's whole duty is to deliver that prompt and let the agent
execute the path. A pane's environment and `PATH` are not channels a harness can be relied on to
deliver, so nothing the return channel needs may depend on one.

**The connection says who, the call id says which.** The launcher holds a socket the engine opened
for this agent, so an agent cannot answer for another by naming its call. The call id is scoped to
one operation, so a delayed command from an earlier one cannot answer the next. It is not a secret:
it travels in the prompt, and a submission naming a call the connecting agent does not own is
refused. Agents that share a user are not otherwise separated, unless they are in different sandboxes
([permissions](permissions.md)).

**One operation has one final result.** Several questions in one prompt are one schema's fields; if
the workflow needs answers that settle independently, it queues separate operations. A rejected
result leaves the slot open for a corrected one; an accepted one closes it atomically. Terminal
output is never a result.

**A turn ending and a result arriving are separate signals.** When the harness reports the agent idle
and the slot has no accepted value, the engine nudges the same session once, on the same operation,
and only then is the outcome `unanswered`.

## Capability gap

A run records an agent's skills and its sandbox, but not the harness-native tools, shell commands or
approval policy the model has: those are the adapter's launch details. So the interface can't yet give
a complete, auditable list of what an agent may call. [permissions](permissions.md) designs the
harness-level rules and tool grants that would close that.
