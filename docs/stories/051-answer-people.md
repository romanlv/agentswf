---
id: "051"
title: "A workflow's agent answers the people who write to its run"
type: story
status: in-progress
depends_on: ["034", "037", "041", "050"]
---

# A workflow's agent answers the people who write to its run

`answerWith` gives an agent the messages people wrote to the run, one thread and one turn at a time,
and posts its answer where they wrote. `answer` settles one from code, and `retryAt` says when a failed
turn is tried again. What is unanswered is read from `run.jsonl`, so a crash or a parked run loses
nothing. Before, each such workflow kept its own list, posted and retried, and got the crash cases
wrong in its own way.

All of it is built and shipped in 0.6.0: [the guide](../../site/guide/people.md#answering-people),
[the reference](../../site/reference/workflow-api.md#answer-with), `examples/case-chat`.

**Left:** the owner's review, and what no live run has shown: giving up after the fifth failure, a real
usage limit, a login that expires mid-turn.

## Decisions

The API, the record format and the retry times were approved 2026-12-24.

- **`answers: true` on `connect` marks when answering begins**, as an `answering` line. A live run may hold
  old replies its former code handled its own way, and nothing in the record tells those from a reply
  not reached yet. Guessing from the first `answerWith` would lose a message taken just before it.
- **The `answered` line in `run.jsonl` is the truth; `log.jsonl` has a copy**, which `awf inbox` shows. The log
  may fail to be written, so it can't say what is settled. The next attempt adds a copy a crash left
  out, matched by event ids, so a host sees each answer once. A log deleted between attempts gets every
  answer again.
- **What people ask the run to do goes through the agent's tools**, not a list of actions in the answer: a
  tool tells the agent whether it worked before it answers. The handler saves the request and the loop
  acts on it, as the agent is still in its turn.
- **Messages are tags with attributes**, not quoted lines, which prefix every line of a pasted log. Only
  what could pass for one of awf's own tags is escaped, unseen characters in it included (`\p{Cf}`,
  `\p{Default_Ignorable_Code_Point}`), so nobody can write the next message as someone else.
- **Retries come after 1 minute, 10 minutes, 1 hour and 4 hours, fixed** until a workflow needs another:
  most failures seen in use are expired logins and usage limits, which last hours.
- **Tries are counted per message, not per thread**, and a thread's retry follows the message tried least, so
  a new message isn't held back by an old one's four hours.
- **A closed agent or a cancelled turn uses up no try.** A closed agent still sets a retry, or nothing would
  wake the run for the message.
- **A closed agent is `"failed"` even with nothing due.** As `"none"`, the loop, woken by another event after a
  failed turn, started a turn on the closed agent.
- **A turn that throws ends the run**, as any call does: a spec awf refuses is the workflow's mistake, which no
  retry mends.
- **Messages left out of a turn that failed wait for the same retry, `untried`.** Due at once, they would have
  the failed ones tried five times in a row.
- **After `"busy"`, a watcher waits until the agent is idle**, then writes an `untried` line due at once. The end
  of a message operation or of another branch's `run()` is no event, so the loop could otherwise park with nothing to wake
  it. The watcher is work in flight, so the run doesn't park before that line.
- **A crash after a message was taken** leaves nothing that would wake the loop, so the next attempt's claim
  writes an `untried` line due at once.
- **A retry has no `timer` line**; the failure's line implies it. A retry's id comes from its
  time, and an id is taken once, so of two set for one time the second counts as the next free millisecond.
- **`awf wake` fires a retry early only for a `receive` loop.** A select's `retryAt` is a time read, which no
  wake fires.
- **`answer()` throws for a message acknowledged before the run began to answer.** `false` read as if something
  had settled it.

Rejected: awf starting chat turns by itself, as two things would then decide when the agent works; adding
messages to other turns, which gives the agent two things to say in one result; `awf inbox` reading
`run.jsonl` too, as its cursor is a line of `log.jsonl` and would change for every host.

## Measured

- **M1.** Read from the sandboxes' code: a docker or srt agent reads the run's folder only where it lies under a
  path its sandbox was given. So only an agent outside a sandbox gets the path of a cut message's whole text.
- **Live, 2026-12-24**, a real workflow with a claude agent, on `0adc34d2`: two threads, each answered in its
  own; the process killed mid-answer, and the next attempt answering; an attempt that failed at its start
  and was then retried. It found three gaps in the guide, since filled: work skipped after `"failed"` needs a
  timer, a login missing when the agent opens fails the attempt, and a parked run's retry waits for
  `awf tick`.

## Left out

- Keeping a run awake for work beside its loop, and messages that arrive during a turn.
- An agent per thread. `answerWith` can later take a function that opens the agent, without changing what is
  here.
