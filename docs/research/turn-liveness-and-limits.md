# Turn liveness and limits: research and measurements

The evidence behind [[021-turn-liveness-and-limits|story 021]]: what each harness says about a turn
that ended with work still running, what was measured live, and where cooperative waiting is
supported. The sources were read on 2026-10-04 with Claude Code 2.1.289, Codex 0.160.0, Pi 0.87.1,
Cursor 2026.10.01-14929f9 and Herdr 0.9.1 installed; the probes ran on 2026-10-04 and 2026-10-05.

## Current support boundary

| Combination | Delivery and `wfa waiting` | Release guarantee |
| --- | --- | --- |
| Claude pane on the host, measured on 2.1.289 | A complete workflow with two check-ins, an answer and a same-session follow-up. | The latest dispatched input is consumed, then a fresh native completion is seen. |
| Claude pane inside srt, in the run's own Herdr session | The same workflow, through the installed launcher and control forwarding. | The same; nothing more about its process tree. |
| Any other harness or placement | Waiting is refused, because receipt can't be confirmed. | Its own ownership rules; no background task is seen. |
| The calling session | Waiting is refused unless proved separately. | Its pane and unrelated tasks are never killed, and no interrupt follows an accepted answer (ADR 0010). |

There is no gate on claude's exact version: the measured one is evidence, not a whitelist. A
transcript format awf doesn't recognize never confirms receipt; the delivery fails instead.

Native release does not prove that detached children, development servers or remote deployments have
stopped. The agent is asked to finish the work its answer needs before it submits.

## What claude does when background work ends

One probe on Claude Code 2.1.289 (haiku, persistent streaming-input print mode, not a pane): the
agent started `sleep 12` in the background, said it was waiting and ended its turn. No second prompt
was sent. In stream order:

```text
Stop(tasks = [running shell])
result(WAITING)
background_tasks_changed(tasks = [])
task_updated(completed)
task_notification(completed)
UserPromptSubmit(task notification)
assistant(RESUMED)
Stop(tasks = [])
result(RESUMED)
```

- **An empty task registry comes before the continuation it triggers**, so it can't close an
  operation or say when a nudge is harmless.
- `background_tasks` and `session_crons` on the
  [Stop hook](https://code.claude.com/docs/en/hooks#stop-input) are empty when nothing is listed;
  absent means unknown, not empty. `Stop` does not run on a user interrupt, API errors use
  `StopFailure`, and the transcript can lag the hook.
- In a real pane transcript (2.1.287), a subagent's completion was enqueued and then removed as
  `absorbed_mid_turn` 10.894 s later, with no new `UserPromptSubmit`. The same subagent ID then
  completed again, since a completed agent can be
  [resumed](https://code.claude.com/docs/en/sub-agents#resume-subagents) under its ID. So neither a
  set of completed IDs nor starts minus completions says what is pending.
- Transcript timestamps are not in append order. Use the order of the rows and their parents.
- The `Task*` messages of the
  [Agent SDK](https://code.claude.com/docs/en/agent-sdk/python#taskstartedmessage) are SDK stream
  events; a pane's transcript holds no equivalent rows for the registry changes.

The failure that began the story fits this. Its transcript shows a background task started, then two
notifications of tasks *killed* by the teardown, not a natural completion.

## Delivering a check-in to a claude pane

Five probes on 2026-10-05, Claude Code 2.1.289 on `claude-sonnet-5-5` through Herdr 0.9.1. The one
that forced a check-in into a working turn shows three separate facts:

1. Dispatch began at about 03:47:20.570Z.
2. Claude logged the prompt enqueued at 03:47:20.877Z: **accepted**.
3. The running tool finished at 03:47:28.493Z, and the prompt was removed from the queue as
   `absorbed_mid_turn` 5 ms later, into a `queued_command` attachment.
4. The first assistant row descending from that attachment came at 03:47:29.778Z: **received**.
5. Herdr's prompt command returned at 03:47:35.378Z, after the response had ended.

So a queue entry proves claude took the input, an assistant descendant proves the model read it, and
Herdr's return can't start a response window. The attachment keeps its earlier enqueue timestamp.

- A native wake-up and a check-in can be handled in the same continuation.
- Claude refuses a standalone `sleep 40`, so a queue longer than 30 s was never measured live; only
  deterministic tests cover that timing.
- A long prompt pasted raw and submitted in a second step lost its start. Herdr's own `agent prompt`
  delivered prompts of about 4 KiB whole: its
  [submission queue](https://github.com/herdrdev/herdr/blob/065ef9d6a531c49fb8bee7e818ef837065b21ee9/src/pty/actor/unix.rs#L860)
  sends Enter only after all the text has drained, so awf needs no sleeps of its own.
- Listing 20,000 transcripts before a prompt took 1,210 ms where the session was unknown and 13.2 ms
  where it was known (warm metadata, empty files).
- The two final acceptance runs, host and srt, came to $0.2289088 at list prices, each about 80 s.

## Admitting an answer against a stop

A free probe on 2026-10-04 held the result slot's work open and asked it to close. A write admitted
before the deadline still won when it finished after the deadline and the close. A close during
semantic validation won over the answer. So the moment of admission has to be explicit and separate
from the write's completion, and the write needs a bound of its own: one that never resolves would
hold the transition open.

## Other harnesses

| Harness | What its sources say | Not proven for awf |
| --- | --- | --- |
| Herdr 0.9.1 | `idle` and `done` mean ready for input. Prompt-and-wait sees activity, then a settled status, and says it does not track turns. | That background work is drained, or that a continuation was consumed. |
| Codex | The [app-server](https://learn.chatgpt.com/docs/app-server) emits `turn/started`, `turn/completed` and `thread/tokenUsage/updated`. A command that completes late is [routed to its original turn](https://github.com/openai/codex/blob/1cc7e2361237ce7244430ee1d581c77f95c57ac8/codex-rs/app-server-protocol/src/protocol/thread_history.rs#L693), as a newer one may be running. | Those signals in `codex exec` or a pane. A running process does not mean the model will be woken. |
| Pi 0.87.1 | In [JSON](https://github.com/earendil-works/pi/blob/v0.87.1/packages/coding-agent/docs/json.md) and [RPC](https://github.com/earendil-works/pi/blob/v0.87.1/packages/coding-agent/docs/rpc.md) modes `agent_end` ends one low-level run; `agent_settled` means retries, compaction recovery and queued continuations have drained. | Work an extension starts. A pane's screen is not the RPC event. |
| Cursor | Its [NDJSON](https://cursor.com/docs/cli/reference/output-format) has tool calls started and completed, and a terminal `result`. | A list of outstanding tasks, a wake-up across turns, or a complete live cost feed. |

Process exit does not mean every child has finished. A background server nothing waits on is not
unfinished work of the operation.

## Telemetry and cost can't settle a turn

- Claude's [OTel export](https://code.claude.com/docs/en/agent-sdk/observability) batches metrics
  for 60 s and traces and logs for 5 s by default, fails silently unless diagnostics are on, and
  needs a beta setting for traces. Missing telemetry proves nothing.
- Claude's [cost fields](https://code.claude.com/docs/en/agent-sdk/cost-tracking) need assistant
  messages deduplicated by message ID. Per-step output tokens are placeholders. Result usage covers
  the main loop, while model totals and total USD include subagents. A resumed session restores its
  earlier spend, and a conversation reset starts the totals again. So summing results counts twice,
  and summing assistant messages misses output and subagents.
- awf's usage readers were written for finished runs. That they exist does not make a live snapshot
  complete.
- A threshold on observed spend can ask for a cancel. It can't promise a ceiling while requests are
  in flight, and unknown prices, late usage and uncovered subagents have to stay visible.
