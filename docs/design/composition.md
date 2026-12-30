# Workflow composition and outside participants

Two related cases: a workflow exchanges messages with a participant outside the run, such as a
coordinator, which is built; and a workflow calls a reusable child workflow, which is designed and not
built.

An outside participant is a messaging participant, not an agent. The engine cannot run it, compact it,
or collect a result from it. The one exception is the session a run was started from with
`awf run --here`, which the workflow drives as an agent through `agents.caller`
([ADR 0010](../adr/0010-the-calling-session-is-an-agent.md)); it is never an outside participant.

## Connecting an outside participant

Whatever answers for it, the holder, is `awf run`'s own terminal, another claude or codex session, or
an app such as a Slack bridge; the workflow never knows which. The calls are in the
[workflow API](../../site/reference/workflow-api.md), and the holder's side in
[people](../../site/guide/people.md).

- **`connect` waits for no one.** A run with nobody holding its coordinator is fine: its messages wait
  in the run log, and its questions until they are answered.
- **Agents and participants share one key namespace**, so a route's two ends never read alike in the
  record.
- **`operator`, `awf`, `system` and `user` are reserved**, for participants and agents both, since an
  agent could read one as authority. They are refused from the start, so that no workflow comes to
  rely on one.
- **A participant lasts the attempt.** A continue connects it again, and an earlier attempt's
  questions are closed.

It differs from an agent where an agent's behaviour hangs on an operation:

| | An agent | An outside participant |
| --- | --- | --- |
| Messages to it | held in an inbox until a turn boundary; unread ones keep a stage busy, and at most 16 | in the run log only: no cap, no busy stage, nothing dropped |
| Message ids | none in the CLI | `{attempt}.{n}`, for `--to` |
| A question to it | the asker waits within its operation's deadline | the asker's clock stops while it waits ([messaging](messaging.md)) |
| Asking | `--await-reply`, one at a time | never: it doesn't ask |
| When the workflow returns | new sends refused; its message operations in flight are awaited | stays connected while a question to it is open, then is released |

## Waking a holder

`OutsideSessionControl` in the adapter seam, which no adapter offers yet: one that can locate sessions
it did not start wakes a session holding a participant when it has new items, instead of waiting for
it to look.

The wake carries no message. It only causes the session to take a turn; the content is still read
through `awf inbox`. That makes it safe to repeat: a lost one costs nothing, so it is retried against
`status` rather than confirmed by the call that sent it. `status` reporting `working` says a turn
started, which is enough to stop waking; the participant's next CLI call says the message was read. A
`blocked` session is escalated rather than woken again, because no number of turns clears a prompt
that is waiting on a person.

How the adapter learns the session handle is unsettled; terminal identity stays out of workflow code
and out of the participant spec either way. Until then `awf inbox --wait` is the whole mechanism.

## Calling a child workflow

Designed, not built, and off the author surface until it is; records already carry `callPath`.
Calling a workflow's `run` function directly is right for a local helper. A reusable child needs a
scope of its own, so its agent keys, stages, routes and nested calls cannot collide with siblings':

```ts
const verdicts = await wf.parallel(reviewers, (reviewer) =>
  wf.call({
    id: `review:${reviewer.name}`,       // an idempotency key, scoped to the caller
    workflow: reviewLoop,
    args: { base: "main", runtime: reviewer.runtime },
    peers: { author },                   // the parent's peers, under keys local to the child
  }),
);
```

- **The call id is one segment of the child's scope.** Repeating an identical call returns the same
  result; reusing the id with another workflow, arguments or peers rejects.
- **A bound peer may be messaged, never run**, even when the parent's reference is an agent. This
  keeps the child's dependency narrow. It keeps its parent's lifecycle.
- **What the child makes ends with the call:** its agents stop and its routes close.
- **`usage()` is scoped**: a child sees its own operations and descendants, the root the whole run.
  Usage keeps the call path as structure, never encoded in an agent's key.
- **Admission stays global.** A child's `parallel` is a local maximum under the run's limit, so nesting
  cannot multiply capacity. Engine configuration bounds nesting depth.
- **If the child throws, `call` rejects.**
- **An agent's address outside its call** is each call id on its path, then `/`, then its key:
  `review:claude/reviewer`, or `outer/review:claude/reviewer` nested deeper. `wfa` qualifies only
  where two agents would read alike; a holder's commands always print it qualified, so an address
  never changes once printed. It is a readable name, not a capability.
- **A participant's key is never qualified**: it is one name across the run, whatever local key a
  child knows it by.

### Open: a call from a run with events

A review loop that keeps one run per merge request, woken by pushes and replies, wants its review to
be a swappable child. The design doesn't serve it yet:

- **A child's agents outlive the call.** The reviewer keeps its session across every pass, and its
  pane is where the engineer asks follow-ups. Here, child-created agents stop when the call returns.
- **A call not awaited.** A push or a close during a long review must still be taken. That is a call
  started like `agent.start`, its end arriving as an event, which is listed below as absent.
- **A start a wake recognises.** A run with events reruns its code from the top on every wake, so a
  call's id would have to hold across attempts, giving back the running call or its recorded end.

None is decided. Each is an input to building `call`, not a reason to build it.

## Deliberately absent

- detached child workflows or child results delivered as signals;
- workflows presented as agents;
- running or collecting results from an outside participant, other than the calling session
  (ADR 0010);
- an outside participant asking: it answers and sends, and never awaits a reply;
- sharing a runnable parent agent with a child workflow;
- visible message ids or authority tokens in agent commands.
