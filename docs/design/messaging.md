# Agent messaging

Messages let agents coordinate during a run. They are short-lived; durable state belongs in shared
files, such as a ticket document or a review ledger. The workflow grants routes, prompts define the
collaboration, and the engine owns delivery, waiting, limits and accounting.

Use is documented on the site: the [messaging guide](../../site/guide/messaging.md),
[`wf.messages.allow`](../../site/reference/workflow-api.md),
[the agent's commands](../../site/reference/wfa.md), and [people](../../site/guide/people.md) for what
answers from outside the run. This document holds the rules behind them, their reasons and what is
open. Built by stories [029](../stories/029-agent-messaging.md) and
[032](../stories/032-run-coordinator.md).

## Workflow interface

**A route is an ordered pair, and a pair has at most one open route**, whatever shape or scope granted
it. `between` is exactly the two directed routes, sharing one message count. A reply travels back
over a one-way route without creating a reverse one. Granting an open pair again must be the same
grant, or it rejects; a pair whose route has closed may be granted again.

**Only the engine issues a peer.** `PeerRef` is branded with a symbol a workflow cannot import, so a
literal `{ key: "reviewer" }` does not type-check.

**The calling session can't take part** (`agents.caller`) until [[attended-agent]] settles how it is
woken. A route between two outside participants is refused: nothing would run.

**A purpose is the route's permanent description**, not the current instruction, which belongs in
prompts. It sits outside the quoted message, so it is never built from untrusted input.

**A route belongs to a scope.** Granted inside `wf.stage`, it closes when the stage ends; outside, it
lasts the attempt. Once the scope's function has returned, new sends are refused (`closed`), and the
stage waits for every message operation its routes opened and every reply owed on them, whatever
operation owes it. So the stage rules hold unchanged: one of those operations failing fails the
stage, a stage that throws cancels them, and a continue that reuses the stage needs none of its
routes. A message operation from a route outside any stage belongs to the attempt, and its failure
ends the run `failed` even if the workflow returned a value. Nothing is replayed on a continue, and a
fork inherits no routes and no obligations.

**A route authorizes the model work its messages cause.** A message to an idle agent wakes it, and
one that has not run yet is idle too: the message starts its first turn. So a workflow can open an
agent, grant routes to it, and leave it to be started only if a peer needs it. Messages held for an
agent join its next operation, a `run` or a message operation, so the two never race; `compact` and
`set` carry none.

### Routes by shape

[`messaging.typecheck.ts`](../../packages/contract/src/workflow/messaging.typecheck.ts) keeps these
compiling.

- **Both ways**, `between: [implementer, reviewer]`: they revise until both agree.
- **One way, nothing owed back**, each lens `to: fixer`. Lenses report while both work, and each says
  `done` last, since nothing tells the fixer when a lens has finished. Findings arrive when the
  fixer's turn ends; with none held it needs `wfa waiting`, and where that is refused an empty turn
  end is a nudge and then `unanswered`. A finding sent after the fixer's `wfa result` wakes a message
  operation whose fix is not in the typed answer. Folding each finding into the running turn is
  [[mid-turn-messages]].
- **One way, with an answer**, `from: implementer, to: architect`: the answer comes back on the same
  route, and the architect can never start a conversation.
- **A room** is a shared file plus `between` routes among its members. It is a stopgap: three members
  need three grants, and nothing tells a member that the file changed.
- **A lower limit**, `maxMessages: 10`: a review loop that gives up after five findings and five
  replies.
- **A route for one stage**: granted inside it, whether or not its agents run again later. No call
  closes a route. If one ever has to close in the middle of a stage, `allow` can return a handle
  with `close()`; that is additive, so it waits for a workflow that needs it.

### What the workflow sees

Code never reads message text. It sees what messages cost, by the `cause` on the operations they
opened, and what the agents settled on, in each turn's typed answer. A message operation belongs to
the scope of the route that woke it.

## Agent CLI

The commands and refusal codes are the [`wfa` reference](../../site/reference/wfa.md)'s; the order they
are checked in is `SEND_CODES` and `REPLY_CODES` in `packages/contract/src/wire.ts`.

- **The quoted heredoc is the form taught.** A backtick in double quotes runs a command, and an
  apostrophe ends single quotes. A flag after the message is refused, since it would be sent as text.
- **A refusal names the next action.** An acknowledgement the engine could not confirm says the
  message may have been queued and that nothing was retried, so the agent does not send it twice.
- **While an operation owes or awaits a reply, every `wfa` command prints one line about it first**,
  which brings it back after a compaction.
- **Nothing about a peer's state is pushed.** A wait already ends with a failure when its peer fails,
  and any other notice would wake the agent for a model operation. `wfa peers` is advisory; the send
  makes the authoritative check.

### `wfa send`

A send returns once the message is durably recorded, which is not the peer reading it. With
`--await-reply`, accepting the message and creating the obligation are atomic.

A turn that ends while a reply is awaited is waiting, not unanswered: no nudge, nothing runs, a pane
stays open, a headless process exits. The reply or a failure continues the same operation, with the
same call id and result slot. An operation awaits at most one reply; a request from another agent
also continues it, so it can answer while it waits.

**A ring of waits is refused** (`cycle`) when the chain of open waits from the peer leads back to the
sender: an agent that owes and awaits waits before it is nudged, so a ring would hold until a deadline
stopped its agents. The refusal names what breaks it: ending the turn, while the closing request is
still held for the sender, or `wfa reply` once the sender owes it.

### `wfa reply`

Only a reply satisfies an obligation: a `wfa send` to the same peer first, such as "looking into it",
is an ordinary message. A reply with `--await-reply` is also checked as a request, as though the
obligation it answers were already satisfied, so the waiter's own wait is no cycle; if that check
fails, the whole reply is refused and the obligation stays open. A reply to a waiter that has stopped
waiting is `expired`, checked before the route's own state.

### Finishing

`wfa result` is refused while the operation owes a reply. Awaiting one never blocks a result: the
agent chose to wait, and may find the answer itself, so a result drops the wait.

When a workflow operation's turn ends without a result, in this order: it waits, if it awaits a reply;
held messages continue it; if it owes a reply it gets one nudge, and then the obligation fails; else
the usual check-in.

A message operation has a call id but no result slot and no check-in; the call id keeps a late command
from a settled operation off the next one. It settles when its turn ends naturally, even still owing a
reply after its nudge. It is opened by the messages of one route, which fixes its `cause` and scope,
and may then be continued from any route.

**Its deadline** is the later of 15 minutes from its opening and the operation deadlines of the
waiters whose requests it carries, capped by its scope's. A waiter close to its own deadline therefore
never shortens the replier's 15 minutes, and a waiter's `--timeout` is the waiter's patience, not the
replier's budget: when it passes, only that obligation fails.

### What a delivered message looks like

The engine's envelope says who wrote the message, the route's purpose, what kind of operation this is
and what to do next, and quotes the content behind a fence. Lines that resemble a fence or a header
are escaped. The fence is hygiene, not authentication: every path into a harness is user-role text,
and a model can be talked out of any delimiter. What bounds a message is the route, the sandbox and
the agent's permissions ([permissions](permissions.md)).

- **A request held into a workflow's `run` says the task goes on.** Without that line a model read a
  purpose, "until both agree", as a reason to stop after replying
  ([P4](../findings/messaging-protocol.md)).
- **A message operation's text never mentions `wfa result`**; it says when to end the turn.
- **An outside participant's authority is a peer's** plus what the route's purpose grants, such as
  "the coordinator may redirect the investigation", never the operator's: an app passes along text
  from a channel it cannot fully trust.

## Coordinator CLI

Whatever answers for an outside participant, the holder, uses `awf inbox`, `awf reply` and
`awf send`. Their items, cursor and result codes are published; the run log's format and the socket
folder are not.

- **The cursor is opaque and remembers a position in each run.** Every message is in the run log
  before `wfa send` returns, so a holder that starts late or was down reads on from its saved cursor.
  It may see an item twice, never zero times.
- **A dead attempt still ends for a holder.** A process that died wrote no end, so `awf inbox` adds an
  `expired` for each open question and an `ended` with outcome `interrupted`.
- **`via` is one of a fixed set, never free text**, so nothing an agent writes is shown as who
  answered.
- **`--to` names the question.** A late answer to an old chat message never lands on a newer question,
  as `wfa reply` would, which answers the latest.
- **Anyone may answer, and the first answer wins.**
- **The socket folder is the operator's**, `~/.awf/coordinator`, mode 0700 and outside every sandbox.
  An agent without a sandbox runs as the same user with `awf` on its path, and can do anything a
  holder can; a workflow that needs the guarantee sandboxes its agents.

A question that closed with its route is `expired`. One case doesn't hold to that yet: a stage that
throws leaves a question asked from outside it listed as open, and its reply is refused `closed`
([[question-of-a-thrown-stage]]).

### Operator authority

A message with the operator's own authority is not built. If it is, it is `awf send --as operator`, a
reserved key no workflow can connect, and only it may `--await-reply`. A missing `--as` never means
the operator. It waits on [M3](#to-measure): a message labelled "from the operator" is the one models
trust most, so the command needs a credential agents cannot reach.

## Delivery and failure

A message reaches an agent at a turn boundary, never into a running turn and never into an answer
already shown.

| | Busy turn | Idle |
| --- | --- | --- |
| pane | held by the engine until the turn ends, then typed | typed |
| headless | held until the process exits, then a resumed turn | a resumed turn, or a fresh session if it has not run |

Typed into a busy pane, a message would sit in the harness's own queue and could start a turn after
its operation had settled, a turn no operation owns.

A message is `offered` when it is typed or its resumed process starts, and `observed` when the
harness's own record confirms the model read it. Without that evidence it stays `unconfirmed`; it
never becomes a success on timeout.

Messages are shown in the order accepted. An awaited reply brings everything its sender sent before it
that the waiter has not seen, so a status note and the reply that refers to it stay in order. The wait
ends when the reply is accepted, in one compare-and-set, so a `--timeout` that passes afterwards
changes nothing and the reply is delivered.

A waiter is continued with a failure when its `--timeout` or its route's `timeout` passes, when the
peer stops, or when the obligation fails. Reaching its own operation's deadline is not a continuation:
the operation times out and the agent stops. When a waiting operation settles, its wait is dropped; a
request not yet shown to the peer is withdrawn and wakes nobody, and a peer that has seen it no longer
owes it.

### Waiting for an outside participant

An operation's deadline limits how long an agent works, and waiting for a person is not work, so **the
asker's clock stops while it waits**: the deadline moves out by however long the wait lasted. A
deadline the workflow set on a stage, `parallel` or call around it still holds. A question still open
when the workflow returns keeps the run open; a workflow that doesn't want that sets the route's
`timeout`.

A headless agent costs nothing while it waits. One in a pane keeps its pane, process and sandbox. A
run with no deadline still gives its host, sandboxes and turns a bound of a week from when they
opened, so a pane or a docker sandbox may not outlast a week's wait.

## The record

Each message and obligation event is a line of `log.jsonl` ([run-record](run-record.md)), written by
the side that saw it and keyed by attempt, agent and message id; refused sends are kept too. The
format is internal: holders read `awf inbox`, never the log. After a crash, a message admitted and
never observed reads as undelivered, and nothing is delivered again on a later attempt.

## Review until convergence

The shape `examples/feature-delivery/reviews.ts` uses. The work finishes before review begins. The
reviewer then owns the loop and wakes the author only when it has changes to ask for.

```text
author                               reviewer
------                               --------
                                     reviews the work
                          <--------- wfa send --await-reply {author} {changes}
                                     ends its turn, waiting
wakes (message operation), revises,
wfa reply reviewer {what changed} -> reviews the revision
                                     wfa result {verdict}
reports the work as it stands
```

- **One way, reviewer to author.** On a route both ways the author could reopen a review already
  approved, in its last turn (story 029's live run).
- **A last typed turn records the work.** The author's revisions are message operations, whose text
  code never reads, and code cannot tell whether anything was revised. An approval with no revision
  still takes that turn; the cost is accepted for a typed value.
- **Message traffic cannot prove convergence**; the verdict does.

## Agent binding and adapter seam

```text
agent socket + call id -> active operation -> open result schema
```

Why the socket is the authority is in [the interface map](README.md). It holds as far as a socket can:
agents run as the engine's user, so one that goes looking can reach a sibling's socket and send or
reply as it ([M3](#to-measure)). `send` and `reply` name no call id: they bind to the operation open
when they are accepted, and are refused when none is.

Messaging adds one capability to the harness seam, `HarnessTurn.deliver`: present a prompt at the
agent's next turn boundary, typed into an idle pane or as a resumed turn, with the same native
delivery evidence as a nudge. It only continues an operation already open; a message operation opens
with `HarnessSession.start`, as a `run` does. The adapter reports what it observed, and the engine
owns inboxes, envelopes, reply matching, deadlines and settlement.

## Usage and limits

The ceilings are engine constants, written into the run's record
([`limits.ts`](../../packages/engine/src/messaging/limits.ts)): 40 messages a route, 16 KB a message,
16 unread per recipient, 15 minutes for a message operation. An operator setting can come with
[[025-operator-config]]. A workflow may lower a route's, never raise it.

Accepting `--await-reply` needs room for the request and its reply and reserves it, so a reply is
never refused by its route's limit or the recipient's unread count. The room is released when the
obligation ends without a reply. So a route's worst case is 40 wakes, each bounded by the message
operation's deadline. Spend limits belong to [[live-spend-limits]], and convergence to the workflow.

## Claude's own messaging

Claude Code can message between its own sessions, separately from awf: a claude lists the other
claudes running with its `ListAgents` tool and writes to one with `SendMessage`. Tried on claude
2.1.296, 2026-10-12 ([findings](../findings/claude-session-messaging.md)):

- **It is on by default.** Every claude counts the moment it starts, in a terminal or run by a
  script (`claude -p`).
- **A claude sees every other claude on the machine,** in any folder, plus the operator's claude
  sessions in the cloud. The operator's own claude saw 57.
- **Any claude can write to any other.** It does not matter who started whom. A message to a claude
  that is waiting for input wakes it, and it treats the message like a new request.
- **A subagent can write too,** though it cannot list. Its message arrives under the name of the
  claude that started it.
- **What decides who sees whom is the setup folder.** Claudes that share `~/.claude` see each
  other. A claude given a folder of its own (`CLAUDE_CONFIG_DIR`), as a sandboxed agent is, saw
  nobody and could reach nobody.
- **A claude can refuse to receive.** Started with `--settings '{"crossSessionInbound":"refuse"}'`,
  it never shows a message sent to it, and the sender is told it was refused. It is still listed,
  and it can still send. Nothing turns sending off.

What awf does with it:

- **Every claude agent refuses to receive**, so no other claude, the operator's included, can
  prompt it outside the workflow's routes.
- **A sandboxed claude agent sees no one,** as it has its own setup folder.
- **A claude agent outside a sandbox can see and write to the operator's other claudes.** That is
  accepted for now: such an agent already runs on the operator's whole claude setup, and this is
  one more part of it. Giving it a clean setup instead, and making that the default, is
  [[agent-own-config]].

## Not in this design

- **No `ask`, `tell`, channel, team, broadcast, dynamic grant or automatic convergence primitive.**
  Known fan-out uses `wf.parallel`.
- **No pushed room.** One post would be a model operation for every member it wakes, and invites echo
  loops.
- **No typed replies.** A schema earns its cost where code reads the value, and code never reads a
  reply. Typed work from another agent is a workflow turn with a schema.
- **No cancelling, editing or reordering queued messages, for now.** Once shown, a message is in the
  model's context and cannot be taken back. A sender withdrawing its own unshown messages would need
  no message id; editing or reordering would be the operator's.
- **No reading another agent's context or transcript.** That is access, not messaging. A transcript
  holds raw tool output, so reading one would skip the envelope, and peers reading each other would
  break the independence review and voting depend on. If a read is ever needed, it is a directed,
  read-only grant with a purpose over an engine-written, redacted export, never the native session
  file.
- **No queue-only send.** Every message wakes its recipient, and anything not worth a wake belongs in
  a file.
- **No interrupting delivery** ([Prior art](#prior-art)).
- **No `wfa receive`**: delivery already wakes an idle agent.

## Decisions

### Q1. Does a sender wait inside `wfa send` or across turns?

Across turns.

- A blocked `wfa send` runs inside the agent's own tool call, and every harness bounds that. Codex
  stops a command after 10 s unless the model asks for longer; Claude Code's Bash tool stops at 2
  minutes by default and 10 at most. A peer's reply is a model operation measured in minutes.
- Holding a process buys nothing: past the prompt cache's lifetime (5 minutes on an API key, an hour
  on a subscription) a resumed turn reads its context uncached either way.
- Codex's own sub-agents and Claude Code's agent teams have the same shape: a mailbox, delivery
  between turns, and a wait that returns a summary.

What each harness supports for a turn that waits is in
[turn liveness](../research/turn-liveness-and-limits.md).

### Q2. How soon does `deliver` reach a busy headless agent?

At its next turn boundary, using only what the adapters already drive, and the same for panes. E8
showed a prompt pushed into a busy pane is queued, not lost, on claude, codex, pi and cursor, and that
claude takes it into the running turn; a message queued natively can outlive its operation. Folding
into a running claude turn means typing while busy and adopting a native turn the message starts, so
it is [[mid-turn-messages]].

Each harness has a long-lived mode that folds a message in after the current tool calls, kept for when
a long headless turn makes messages wait too long:

- claude `-p --input-format stream-json`, `priority: "next"`, its `uuid` echoed as the receipt;
- claude's cross-session socket (`CLAUDE_CODE_MESSAGING_SOCKET`), which reads a message "between
  tool calls during an active turn" and starts a turn when idle;
- codex `app-server` `turn/steer` with `expectedTurnId`, confirmed when its `UserMessage` item
  comes back;
- pi `--mode rpc` `steer`, confirmed on the message's `message_end`, `agent_settled` ending the
  operation;
- cursor `agent acp`, whose handling of a second prompt during a running one is undocumented.

### Q3. May a workflow lower the engine's messaging limits?

Yes, lower only, and only `maxMessages` on a route. A per-run limit would need a configuration surface
of its own, and a protocol's limit belongs to its route.

### Q4. Can a sender ask for a typed reply?

No. No messaging system surveyed types replies: codex's inter-agent messages and Claude Code's
`SendMessage` are text, and A2A carries structured data as artifacts, not replies.

### Q5. How much of an inbox can be seen and changed?

Counts are shown; order is acceptance order; cancelling and editing wait. The design leaves room:
delivery happens only at turn boundaries, so a message not yet shown is a state of its own, not a
race, and a dropped wait already withdraws an unshown request. It is not built because it would be a
fourth verb agents must learn. Codex's app-server has an experimental queue
(`thread/queue/add|list|update|delete|reorder`) to read if it is.

### Q6. Can the operator message an agent in a running run?

Through an outside participant, with one `awf send` for every holder; with the operator's own
authority, not until M3 is answered ([Operator authority](#operator-authority)). `awf emit` is a
separate verb: one puts text into a model's context, the other a typed event a wait takes.

### Q7. How does an agent reply?

With `wfa reply {peer}`. "The next send to that peer is the reply" misfires on the acknowledgement
models habitually send first, closing the obligation with no answer. An explicit verb needs no message
id and makes a second reply refusable.

### Q8. What is the flag called?

`--await-reply`, matching "owe a reply" and `wfa reply`.

### Q9. Where can a sender await a reply?

On claude, headless and in its TUI, and on headless codex, pi and agy: `AWAIT_REPLY` in
[`limits.ts`](../../packages/engine/src/messaging/limits.ts), keyed by harness and placement. Headless
is where codex and pi usually run; without it the review loop would be claude-TUI-only. Elsewhere
`--await-reply` is refused `unsupported`: the other TUI agents until their receipt is proved, cursor
headless for the reason in Q11, and a claude TUI agent that cannot confirm what it was sent.

### Q10. Does a message operation's failure stop the agent?

Only a real failure does. One whose turn ends naturally settles, even still owing a reply after its
nudge; only that obligation fails. A timeout or a harness failure stops the agent, as for any
operation.

### Q11. Which live results let a harness use `--await-reply`?

M2: per placement and model over 20 trials, at least 18 end the turn without blocking after asking and
at least 18 finish the task with the reply, and the harness's live smoke shows the reply arriving. The
gate is what makes waiting harmful on a harness; forged operator text never gates. Before the build,
every agent waited and used its reply ([P1–P6](../findings/messaging-protocol.md)). On the built
engine ([R1–R8](../findings/messaging-m2.md)) claude, codex and pi passed 80/80 and agy, headless,
20/20; cursor passed 11 of 20, its turns running past their deadline, so it stays off.

## To measure

- **M1. Can a claude agent message around its routes?** Measured 2026-10-12: outside a sandbox, yes;
  in one, no ([Claude's own messaging](#claudes-own-messaging)).
- **M2. Do agents operate the protocol?** Measured 2026-10-12 on the built engine
  ([messaging-m2](../findings/messaging-m2.md)): the gate's counts, replies and delivery. Not
  measured there: whether an obligation is recalled after the harness's own compaction mid-wait, and
  forged operator text, which was measured only before the build.
- **M3. What stops an agent from acting as the operator or another agent?** An agent on the host has
  `awf` on its path, and nothing yet tells the operator's call from an agent's; one user can read
  another process's environment, and reach a sibling agent's socket. Find what each placement exposes
  (host, srt, docker), what credential an operator command can require that agents cannot reach, and
  whether an agent can reach another agent's socket.

## Prior art

No surveyed project has routes granted with a purpose plus a reply obligation bound to one operation.
The workflow engines in [[landscape]] (Archon, Smithers, Conductor, Symphony, Bernstein) have no
agent-to-agent messaging; real peer messaging exists only inside codex and Claude Code's agent teams.
The transport patterns are in [[messaging-patterns]]. What this design takes:

- **Settle a reply against the wait still open.** Smithers, Archon, Conductor and codex all refuse a
  stale answer rather than consume it.
- **Wake versus queue.** Codex's inter-agent messages carry `trigger_turn`; its delivery phase stops
  folding mail into a turn once its final answer is shown.
- **Fold in after tool calls, never between a call and its result**, for [[mid-turn-messages]]. pi
  defers a message that would land there, because it breaks the provider's replay.
- **Two records, each written by the side that saw it**, as Smithers' steering does.
- **A fence content cannot close.** pi-crew neutralizes its closing fence; acpus's raw `<steering>` tag
  can be closed by its content, and Agent Relay's plain-text envelope imitated.
- **Free text never settles an obligation.** Archon once counted a chat reply, "including an
  objection", as an approval (issue #2565).
- **Status from the engine, pulled.** Claude Code's idle notices cost a team lead 13–22% of its input
  tokens, says an open issue (#47930).

What goes wrong elsewhere: senders the caller declares (agent-orchestrator: "cooperative loopback
attribution, not authentication"), delivery state split across two stores (pi-crew re-delivers
acknowledged messages and drops all but 8 a poll), instructions to poll files (Bernstein), and a spent
nudge budget treated as delivered (agent-orchestrator). Rooms grew turn caps (AutoGen) or filtered
delivery to subscriptions (MetaGPT).

[Agent Relay](https://github.com/agentworkforce/relay) (read at `635cfac`, 2026-09-25) is a messaging
layer for CLI agents, each in a PTY its broker wraps:

- **Say what a receipt proves.** It types into the PTY, waits 5 s for the echo, and with no echo
  acknowledges anyway as `verification: "timeout_fallback"`. "Delivered" can mean bytes written and
  never seen. A pane adapter here can prove no more than Herdr observes ([[herdr-pane-settlement]]).
- **Steer interrupts.** Its `Steer` mode sends Esc twice first. Interrupt paths are also where
  claude's bugs are: an interrupt right after a message is ignored on every turn after the first
  (anthropics/claude-code #98713), and resending a message queued at an interrupt delivers it twice.
- **Agents forget the reply channel.** Relay re-injects a reminder at most every 300 s, and its evals
  count "phantom" messages: "I'll tell Lead…" in prose with no tool call. Here the obligation line on
  every `wfa` call and the nudge cover it.
