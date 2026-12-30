# Pane layout

Where a workflow's TUI agents appear on screen, and whether a pane stays after its agent is done. The
workflow says which agents share a tab and which one the operator should see, with `pane`. The
operator says which workspace the tabs open in and whether panes stay, with `awf run --workspace` and
`--keep-panes`. Both are documented on the site ([where panes go](../../site/guide/harnesses.md)); this
is the reasoning and the rules. Built by [story 026](../stories/026-pane-layout.md), and split between
workflow and operator by [story 039](../stories/039-one-way-author-api.md).

A first automatic layout stopped being readable at five agents, because each split halved the root. The
answer is not a smarter one: the workflow, which knows which agents belong together, says so, one pane
at a time.

## The model in one picture

```text
┌────────────┬────────────┐
│            │  security  │      lead       pane: { tab: "review" }
│    lead    ├────────────┤      security   pane: { beside: "lead", side: "right" }
│            │   style    │      style      pane: { beside: "security", side: "below" }
└────────────┴────────────┘
```

A pane is placed once: in a **new tab**, or **beside the pane of an agent already open**, which it
splits. Nothing names a pane that does not exist yet. "Placement" keeps its meaning, `tui | headless`.

- The words are the ones Herdr, tmux (where a tab is a window), Zellij and WezTerm share. No Herdr id or
  command reaches the workflow.
- `share` is the new pane's part. Herdr's `--ratio` is the other pane's (measured: `--ratio 0.3` gave
  the pane split 70 of 234 columns), so the adapter passes `1 - share`.
- **A fork doesn't inherit its parent's `pane`:** a parent's `tab` would open a second tab, and its
  `beside` would split the parent's neighbour.
- **A reopen compares `pane` as written**, never where it ended up, so a fallback never makes a reopen
  conflict.
- **awf never takes focus**, but for `front: true` in the operator's own workspace, asked for by the
  workflow. Elsewhere it does nothing, since whether a focus in another workspace moves an attached
  client's view is not measured.

## When a pane is placed

**At open, for every TUI agent**, holding a shell until its first operation starts the harness there.
That makes the layout follow the workflow's code, and lets any agent be a `beside` target from the
moment it is open. If anything after the placement fails, the pane closes, never kept. The exception is
a run with `events`, which places a pane at its agent's first turn: it reopens its agents at every wake,
and one with no turn to take then shows nothing.

A pane beside a sibling opened in the same `parallel` is a race: if its target's pane is being placed,
it waits; if the target has not started opening, it falls back to a tab of its own.

## The rules

### Refused at open

What the workflow's code fixes is refused before anything is placed: an agent beside itself, a `share`
outside 0.2 to 0.8, an empty `tab`, both shapes at once, a `pane` on a headless agent or a sandboxed one
(`checkPaneOptions` in [`pane-layout.ts`](../../packages/engine/src/pane-layout.ts)). A label longer
than 32 characters is cut, not refused.

### Fallen back from, when placed

What depends on what else the run has opened, how it was started or what is on screen never fails the
agent, whose work matters more than where it is shown. It gets a **tab of its own**, and the run's
output says which agent and why.

| Case | Why it can't be refused at open |
| --- | --- |
| `beside` a key this run has not opened, or not yet | a stage a continue reuses never opens its agents; a `parallel` opens in any order |
| `beside` an agent with no pane: headless, in a sandbox, or whose pane closed | known only once that agent is open, and changes as it runs |
| `beside` the calling session's key | its pane is the operator's (ADR 0010) |
| the split would leave either pane under 1/8 of the tab's width (`right`) or height (`below`) | depends on what the tab holds, and which of its panes have closed |
| `--workspace origin` that can't be used | see `origin`, below |
| Herdr refuses the tab or the split | if a tab in the run's workspace fails too, the open fails |

The size check exists because Herdr never refuses a split itself, and shrinks panes to zero columns,
where no harness's startup screen can be read. It is the one rule not the same on every run: which
neighbour took a closed pane's space depends on which agents finished first.

### One change at a time

Every change to a tab's panes, a placement, a relaunch's replacement, a close, goes through one queue
per Herdr session, so a `beside` never splits a pane that is being replaced or closed.

## A pane's life

awf closes, renames and resizes only the panes and tabs it created. It closes an agent's **pane**, never
its tab: Herdr closes a tab with its last pane (measured), so a tab the operator split too stays as long
as their pane does.

- **A harness relaunched** (`set` changes model or effort) is replaced in place: the old pane is split,
  the old half closed, and the harness started in the new one, which by then has the old pane's exact
  size and position (measured).
- **A pane others were split from closes:** Herdr gives its space to a neighbour, and the panes split
  from it stay (measured).
- **An agent opened and never run** shows an idle shell until it is stopped or the run ends, when its
  pane closes whatever `--keep-panes` says.

## Keep

`--keep-panes` is decided when the agent is done, and applies only to a pane with a harness running in
it. `on-failure` reads only this agent's last outcome: an agent that answered in a run that then failed
is closed.

**A kept pane is left with its harness running**, so the operator can read it and type into it. Before
that the agent is **released**: one still working is interrupted and awaited, bounded, and closed
instead if it does not settle, since a kept agent must not go on editing files. Its result channel is
revoked at that moment, not when the run ends. What the operator types into it is in nobody's usage.

Kept panes stay until the operator closes them. A later attempt has new agents, and leaves an earlier
one's kept panes as they are. A run workspace that holds one counts as in use, so a stale `awf` server
is not restarted after a Herdr update until it closes.

## Workspaces

**A named workspace** is the first in the run session whose label is exactly the name, made when there
is none, under a lock, so two runs opening it at once make one. It is shared, so awf only adds tabs, and
never closes the workspace or a pane it didn't create.

**`origin`** is the workspace `awf run` was typed in. If any step of finding it fails, every agent falls
back to the run's workspace, said once:

1. **Which pane.** For `--here`, the calling session's. Otherwise the shell's `HERDR_PANE_ID`, believed
   only if that pane's process is an ancestor of `awf run`: under codex, a shell inherits the shared
   daemon's `HERDR_PANE_ID`, which names another pane (E8).
2. **Which session.** The one whose socket is `HERDR_SOCKET_PATH`. If that is the run session, it falls
   back: a workspace there belongs to some run, whose end or sweep would close it.
3. **Usable.** It answers, and its server runs the Herdr version the adapter drives.
4. **Which workspace.** The pane's `workspace_id`, read from Herdr, never `HERDR_WORKSPACE_ID`, which has
   the same flaw under codex.

Not even the calling session's pane is split there: ADR 0010 has the engine drive it but never own it.

**An agent in `origin` has the operator's environment, less what awf withholds**, which it empties on
every tab and split (measured: `--env FOO=` on a split empties `FOO`). The run session's allowlist is
not lost: it keeps one run's shell from reaching later runs through a server that outlives them, and was
never a boundary for an unsandboxed agent.

## Marks

A run's mark, in `~/.awf/herdr/sessions/`, names each pane the run made, by session, pane id and
terminal id, and which are kept. Herdr's pane ids are short counters that repeat after a session
restarts, so the sweep acts on a pane only when both ids match.

A mark outlives its run while it names a kept pane. The sweep, at every run's start, closes the
panes of a run that is no longer running and that are not kept, in whatever session they are in:
otherwise an awf killed mid-run would leave harnesses in the operator's workspace that nothing ever
stops. A session that doesn't answer, or a pane recorded without its terminal, is left for the next
sweep. An older awf ignores a newer mark version and leaves that run's workspace open.

## Not in this design

Each waits for a workflow that needs it:

- **A pane beside the calling session's.** It needs ADR 0010 amended.
- **Placing a sandboxed agent's tab.** It runs in the sandbox's own Herdr, and a split can't cross two
  servers; placing the attached tab is cheap to add later.
- **Moving or resizing a pane after it opens.** A pane that moves under the operator is hard to follow.
- **Arrangements such as columns or a grid.** Each is a sequence of `beside`s a workflow can write.
- **Child workflows** ([composition](composition.md)). `beside` names a key in the workflow's own scope.

## Decided

All 2026-10-06.

- **Q1.** A kept pane keeps its harness running. Stopping it and keeping only the scrollback was
  rejected: stopping cleanly is different in each harness, and a full-screen one leaves an empty
  terminal when it exits.
- **Q2.** Agents in `origin` see the operator's environment less the withheld variables.
- **Q3.** Every TUI agent's pane opens at `open`, so an agent not yet run shows an idle shell.
- **Q4.** A workspace that can't be used falls back, never fails. A workflow could once name a session
  and a workspace itself; both are the operator's now.

## To measure

- **M1.** How long a harness takes to settle after an interrupt, to bound releasing a kept pane.
- **M2.** That a `pane close` from awf, and a session restart, never reuse a `terminal_id`.
- **M3.** That `pane process-info` names the pane's shell, so an ancestor check finds the pane `awf run`
  was typed in. *Measured 2026-10-06 under claude: its `shell_pid` is an ancestor of a command the
  harness runs; a run started detached, whose parent is then pid 1, is refused, and falls back.* Under
  codex, still to measure.
