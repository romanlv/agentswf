---
id: "051"
title: "A workflow's agent answers the people who write to its run"
summary: "`answerWith` gives an agent the messages people wrote to the run, one thread at a time, and posts its answer where they wrote; what is unanswered is read from the run's record, so a crash or a parked run loses nothing."
type: story
status: in-progress
depends_on: ["034", "037", "041", "050"]
---

# A workflow's agent answers the people who write to its run

## Outcome

A workflow whose agent talks with people adds one call to its loop. Today each such workflow keeps its
own list of messages, puts them in a prompt, posts the answer and retries after a failure, and gets the
crash cases wrong in its own way.

```ts
const engineer = await wf.participants.connect({ key: "engineer", answers: true });

for (;;) {
  for (const event of await wf.receive()) await handle(event);
  const chat = await engineer.answerWith(agent, (messages) =>
    investigator.turn("chat", { messages, status }));
  await applyRequests(); // what people asked for, which the agent's tools recorded
  if (chat === "failed") continue; // the agent may be closed: start no other turn on it
  await startTurnIfDue();
}
```

Code can settle a message itself, with no agent: `await engineer.answer(event, "Trying again now.")`.

## How it works

```text
awf emit … engineer:reply ─▶ in.jsonl ─▶ a wait takes it ─▶ unanswered
                                                              │ answerWith: one thread, one turn
                                       ┌──────────────────────┼───────────────────────┐
                                    an answer            none needed               it failed
                                       │                      │                       │
run.jsonl                           answered               answered             answer-failed
                                    text: "…"              text: null           retry: 14:10
                                       │                      │                       │
awf inbox                       post, answers: [ids]   settled, ids: [ids]    (the run wakes at 14:10)
```

**A turn.** `answerWith` takes the thread that has waited longest, writes its unanswered messages as one
string, asks the workflow for a prompt, and runs the turn with awf's own result, `{ answer: string | null }`.
The answer settles exactly the messages the turn was given. Then it does the next thread.

A turn has a total limit. Of a thread too long for it, the turn is given the oldest messages that fit,
always at least one, and the rest are due for the next turn in the same call. Of the comments before a
message, it is given the newest that fit, and told how many were left out.

**What the agent reads** is a tag per message, with who, where and when as attributes:

```xml
<message author="Dana" place="Slack" at="24 Dec 2026, 14:02 EST">
is this the same as last week's outage?
</message>
<message author="Lee" place="Slack" at="24 Dec 2026, 14:05 EST" files="graph.png">
and is it safe to deploy?
</message>
```

`link`, `file` and `line` are attributes too, and comments made before the first message come ahead of it
in `<earlier>`. A text's lines are left as written, so code in it stays readable. Only what could pass for
one of awf's own tags is escaped, `</message>` as `<\/message>`, so nobody can end their message early and
write the next one as someone else.

**When someone asks the run to do something,** such as "close it" or "skip c3", the agent calls a tool the
workflow gave it, as it can in any turn. The answer is only what it says back.

```ts
tools: {
  close_case: tool({
    description: "Close the case when they say it's fixed.",
    input: CloseInput,
    handler: ({ why }) => {
      if (theCase.closed) return "It is closed already.";
      theCase.requestClose(why); // saved to a file, so a crash keeps it
      return "It will be closed. Say so in your answer.";
    },
  }),
}
```

1. The agent works out what they mean, and calls the tool during the chat turn.
2. The handler is the workflow's own code. It decides whether to, saves the request, and tells the agent
   what it may promise. A refusal is an answer too: "It has no owner yet, so it can't be closed."
3. The answer is posted, and `answerWith` returns.
4. The loop does what was asked, `applyRequests()` above: closes the case, cancels a turn, starts another.

The handler saves rather than acts because the agent is still in its turn: it can't be given other work, a
handler must be short, and a loop has one place that changes state. Something quick and safe to repeat may
be done in the handler. `applyRequests()` comes before the check for `"failed"`, as a turn may call a tool
and then fail. That turn is tried again, so a tool may be called twice for one message, and must be safe
to repeat.

**What it returns**

| | |
| --- | --- |
| `"none"` | Nothing was due |
| `"answered"` | Every thread due was settled |
| `"busy"` | The agent has other work, or another `answerWith` on this participant is running; what is due wakes the loop once the agent is free |
| `"failed"` | A turn failed, or the agent is closed, whether or not anything was due |

**A failure** is tried again after 1 minute, 10 minutes, 1 hour, then 4 hours, or at once when someone
writes in the thread again. Most failures seen in use are expired logins and usage limits, which last
hours. A message whose turn has failed five times is given up: awf posts "This couldn't be answered. Please
write it again to retry." in its thread, which settles it.

**A crash in the turn** runs the turn again. A crash after the message was taken and before any
`answerWith` leaves nothing that would wake the loop, so the next attempt's claim writes an
`answer-failed` line due at once, as it already ends turns a crash left open.

## Proposed design

### The author's API

```ts
interface ParticipantSpec {
  /** The run answers its messages with `answerWith` and `answer`, from this connect on. */
  answers?: true;
}

interface ParticipantRef {
  answerWith(
    agent: CallerRef,
    turn: (messages: string) => AgentRunTextSpec, // a schema of its own is refused, by type and at run time
  ): Promise<"none" | "answered" | "busy" | "failed">;
  /** Posts `text` where the message was written and settles it; `false` when it was settled already. */
  answer(message: { id: EventId }, text: string): Promise<boolean>;
  /** When the next retry is due, for a select: `chat: wf.at(() => engineer.retryAt())`. */
  retryAt(): Date | null;
}

type ParticipantReply = {
  text: string;
  author?: string;
  place?: string;                             // "Slack", as the agent reads it
  thread?: string;                            // an id of the sender's; absent, the participant's one thread
  link?: string;
  code?: { file: string; line?: number };
  earlier?: { author?: string; text: string }[]; // comments before the first message, for context
  files?: string[];                           // names only
};
```

A `receive` loop is woken for a retry by a `timer:due` from `engineer:retry`, which it can ignore. A
`select` loop names `retryAt`.

### The record

Two new kinds of line in `run.jsonl`, beside a line that says when answering began:

```json
{"kind":"answering","participant":"engineer"}
{"kind":"answered","participant":"engineer","events":["m1","m2"],"by":"agent","text":"Yes, the same one."}
{"kind":"answer-failed","participant":"engineer","events":["m3"],"reason":"…","retry":"2026-12-24T19:10:00Z"}
```

`answer-failed` also carries `untried: true` when no turn ran: the agent was closed or busy, or a crash
came first. Such a line sets the retry and counts as no try.

Unanswered is: replies a wait took, less those in an `answered` line, less those already acknowledged
when `answering` was written. A batch is acknowledged when a later wait outside a race begins, so a
workflow that connects while it handles a batch still answers the replies in it. A reply a race took is
acknowledged at once. An awf older than this refuses a run holding these lines, as it does any
kind it doesn't know.

In `awf inbox`, a `post` that settles messages gains `answers: [ids]`, the one that gives up
included, so a host that doesn't know the field still posts the text. `null` gives a new item, `{ kind: "settled", ids }`.

### Where this differs from the first sketch

1. **The one line that posts and settles is in `run.jsonl`, with a copy in `log.jsonl`.** `awf inbox` reads
   `log.jsonl`, which a continue never reads and which may fail to be written
   (ADR 0011), so it can't say what is settled. The `answered` line is the truth. Its copy is what the
   inbox shows, and an attempt that starts first copies any line a crash left out. The host sees each
   answer once.
2. **`answers: true` on `connect`.** A live run may have old replies that its former code handled its own
   way. Nothing in the record tells those from a reply a new workflow took and hasn't reached yet.
   Guessing from the first `answerWith` loses a message taken just before it. The option marks the moment.
3. **A closed agent sets a retry, and uses up no try.** Without the retry nothing would wake the run for the
   message. It repeats the last interval, a minute at first.
4. **Retries are counted per message, not per thread,** so a new message in a thread that is failing gets
   all of its own tries.
5. **`files` is a new field.** The agent can only say it can't see a picture if it is told of one.

Alternatives rejected:

- awf starts chat turns by itself: two things would then decide when the agent works.
- Messages added to other turns: the agent then has two things to say in one result.
- A list of actions beside `answer` in the turn's result: tools do this already, and tell the agent whether
  it worked before it answers.
- Messages as quoted lines, `> text`: every line of a pasted log or diff gains a prefix, and the header is
  prose to be parsed.
- `awf inbox` reading `run.jsonl` too: its cursor is a line of `log.jsonl`, and would change for every host.

### Beside other work

`answerWith` opens no stage, and it posts and settles while another agent is in a turn or another branch
has a stage open.

## Scope

In scope: the above, for one agent answering all of a participant's threads; `awf inbox`; the testing API
(an answer to a chat turn, and `run.answersOf(key)`); the site's guide and reference.

Out of scope: keeping a run awake for work beside its loop; messages that arrive during a turn; an agent
per thread. `answerWith` can later take a function that opens the agent, without changing what is here.

## Tasks at a glance

- [x] 1. The record: the three lines, their fold with the waits, the retry timer, the claim after a crash
- [x] 2. The reply's new fields, and how messages are written for the agent
- [x] 3. `answerWith`, `answer`, `retryAt`, and the copy to `log.jsonl`
- [x] 4. `awf inbox`, `awf logs` and the coordinators show answers and settled messages
- [x] 5. The testing API, a tested example, the guide, the reference and the changelog;
      the example includes a tool that changes the run's state

## Decided

- **The API and the record format above** are approved, 2026-12-24: `answers: true` on `connect`, the
  `answered` line in `run.jsonl` with a copy in `log.jsonl`, and retries after 1 minute, 10 minutes, 1 hour
  and 4 hours, fixed until a workflow needs another.
- **What people ask the run to do goes through the agent's tools**, not a field of the answer.
- **Messages are tags with attributes**, not quoted lines.

## To measure

- **M1.** Can a sandboxed agent read a file under the run's `work/`? A very long message is cut, with the
  path of the whole text; where the agent can't read it, it is told only that the text was cut.

## Verification

- Focused tests per task; the crash cases by killing an attempt between each pair of writes above.
- Injected bugs the tests must catch: settling a message that came mid-turn, posting twice after a crash,
  losing a message taken before a crash, answering old replies of an upgraded run.
- A participant connected while the first batch, holding a reply, is being handled: that reply is answered.
- A message holding `</message>` and a tag of its own can't pass for a second message.
- A turn that calls a tool and then fails: the request is kept, and the second call changes nothing.
- `answerWith` and `answer` while other code has a stage open and its agent is mid-turn.
- `bun test`, `bun run check`, `bun run test:harness`; then a trial by a real workflow before release.

## Implementation notes

### Task 1, the record

- The fold is `run-policy/answers.ts`, folded by `foldWaits`, whose state gains `answering` and
  `unanswered`: each message's tries and its retry.
- `by` is `agent`, `workflow` (`answer()`) or `awf`, which gave up. The design named only the first.
- **A retry is a timer that has no `timer` line.** The failure's line implies it. Each one fires once,
  under an id of its own, since the name `{key}:retry` repeats. A select that read the same time from
  `retryAt` counts as having taken it.
- **`awf wake` fires a retry early** in a `receive` loop, as it does any timer, so an operator who has
  renewed a login needn't wait hours. A select's `retryAt` is a time read, which no wake fires. A wake
  counts for the retry then pending, not for a later one.
- **The claim's `untried` line** covers a message whose retry was already taken too: a crash in the turn
  that retry woke, once a later wait has acknowledged it, leaves nothing else to wake the loop.
- A batch a first `select` hands back is unanswered again only when a wait takes it again.
- Injected bugs, each caught by a test in `answers.test.ts` unless named: answering an upgraded run's
  old replies; a second `answering` line dropping messages (both "replies acknowledged before the run
  began…"); a handed-back batch counted; a retry a select took thought still to come; the held batch
  made due twice; a taken retry thought to wake the loop; an old wake firing the next retry; an
  untried line counted as a try; a retry counted as an untaken event; the claim writing no line
  (`run-lines.test.ts`).

### Task 2, the messages as the agent reads them

- `run-policy/message-text.ts`. An `<earlier>` holds a `<message>` for each comment, with its author.
- An opening tag of awf's in a text is escaped too, `<message` as `<\message`, in any case or spacing.
  An attribute's value has its quotes, angle brackets and line breaks escaped, as an author's name is
  the sender's to choose.
- **M1, settled from the sandboxes' code.** A docker or srt agent reads the run's folder only where it
  lies under a path its sandbox was given, so the path of a cut message's whole text goes only to an
  agent outside a sandbox. A text is cut at 20,000 characters, and says so in `cut` and `whole`
  attributes, where no sender can write.
- Injected bugs, caught in `message-text.test.ts`: no escaping, escaping in one case only, a quote left
  in an attribute, comments after the message, a cut that doesn't say where the text is.

### Task 3, answering

- The turn is `participant-answers.ts`; what is due and what a failure comes to are pure, in
  `run-policy/answers.ts`; `RunWaits` writes the lines, each on those of the messages nothing has settled.
- **A `null` answer's copy is a `participant-settled` event** in `log.jsonl`; the others are
  `participant-post` with `answers`. A blank answer counts as `null`.
- **A copy that isn't written is a warning**, and the next attempt adds it, matched by event ids. A log
  deleted between attempts gets every answer again, as nothing then says which were shown.
- **The retry follows the message tried least** in the thread, so a new message isn't held back by an old
  one's four hours. The answer that gives up is written before the others' retry, so a crash between
  them can't lose it.
- **A turn that throws ends the run**, as any call does: a spec awf refuses is the workflow's mistake, which
  no retry mends. Only a turn that ended without an answer is a failed try.
- **A cancelled turn uses up no try**, and a run that is stopping records nothing: the next attempt's
  claim makes the message due.
- A failed turn may close its agent, so a run still awake finds it closed at the retry, uses up no try,
  and waits again; the next attempt, or a workflow that opens the agent again, answers.
- The crash tests kill a real process, `answer-crash.fixture.ts`, on each side of the `answered` line.
- Injected bugs, each caught in `participant-answers.test.ts` unless named: settling a message that came
  mid-turn ("a turn per thread…"); copying again after a crash, and not copying ("between the line and
  its copy…", "an answer whose copy can't be written…"); a copy's failure ending the run (the same);
  a stop counted as a failed try ("a run stopped…"); a closed agent using up a try ("a closed agent…");
  no `answering` line (nearly all); a turn started on a working agent, and two calls at once ("busy…");
  a path given to a sandboxed agent ("an agent in a sandbox…"); a new message held for the old one's
  retry, the wrong retry chosen, and giving up in silence ("failures wait longer…"); an untried
  failure counted (`answers.test.ts`). Old replies of an upgraded run are task 1's, and again here with a real
  run of the older workflow.

### Task 4, where answers show

- `awf inbox` gives a `post` its `answers`, and a new `settled` item, which has `participant` beside
  `ids` as every other item does, so `--as` keeps it.
- An attempt copies an earlier one's answers before the workflow connects anyone, so a post takes the
  labels its participant was last connected with.
- The terminal prompt shows an answer and a settled message as a line each. It still leaves out a plain
  `post`, as before, and `awf run` without a prompt still says only what is asked.
- Injected bugs, each caught: a copied answer without its labels, `answers` left out
  (`inbox-command.test.ts`); an answer the prompt doesn't show (`coordinator-prompt.test.ts`).

### Task 5, the testing API, the example and the docs

- **A chat turn is answered with `answer("text")`**, and `answer(null)` says none was needed: no new export.
  `null` given to any other turn fails the test.
- `run.answersOf(key)` and `run.postsOf(key)` give the attempt's own: a test's `earlier` attempt has no log,
  so its answers are copied again, and left out here.
- `examples/case-chat` is the loop above with a `close_case` tool. Its request is a file, so
  `case-file.ts` joins `nudges/ledger.ts` as the examples' modules that may write one.
- The guide says that `awf wake` fires a retry early, in a `receive` loop.
- Injected bugs, each caught: the request dropped when its turn failed (`examples/case-chat`); an earlier
  attempt's answers shown as this one's, and `null` taken for text (`participant-answers.test.ts`).

### After the first review

- **A closed agent is `"failed"` even with nothing due.** It was `"none"`, so the loop above, woken by
  another event after a failed turn, started a turn on the closed agent.
- **A turn holds 100,000 characters of messages**, their tags included, and an attribute a sender fills is cut
  at 1,000. When a turn fails, the messages it left out wait for the same retry, `untried`: due at once,
  they would have the failed ones tried again at once too, five times in a row.
- Injected bugs, each caught: `"none"` from a closed agent ("a loop that starts other turns…"); settling
  the messages left out, and leaving them due after a failure ("a thread too long for one turn…"); no
  total limit, and the oldest comments kept (`message-text.test.ts`).

### After the second review

1. **`"busy"` no longer strands a message.** The end of a message operation, of another branch's `run()` or of
   another participant's turn is no event, so a loop that was told `"busy"` could park with nothing to wake
   it. A watcher, one per participant, now waits beside the loop until the agent is idle, then writes an
   `untried` line due at once. It is work in flight, so the run doesn't park before that line. A started
   turn needs none, as its end is an event. The new retry is at least 1 ms later than one that has come: a
   retry's id is its time, and an id is taken once.
2. **A run that returns says what it left**: `awf runs` shows `2 messages never answered`, beside `events never
   taken`. Nothing settles them. The example says why it drops them: the outage is over.
3. **`awf wake` fires a retry only for a `receive` loop**, and the docs say so.
4. **A tag with unseen characters in it, or a doubled slash, is escaped too**: those of `\p{Cf}` and of
   `\p{Default_Ignorable_Code_Point}`, which has a few more.
5. **`answer()` throws for a message acknowledged before the run began to answer**, saying so. It was
   `false`, as if something had settled it.
6. **`retryAt()` is the next retry still to wake the loop.** Confirmed: with two threads failed, the first's
   time, already returned, hid the second's. What it reads is now refreshed when a wait takes a retry, too.

- Injected bugs, each caught in `participant-answers.test.ts` unless named: no watcher (all three sequences);
  one for a started turn ("busy…"); one the run doesn't wait for, and one that doesn't wait for the agent
  ("…in a message operation…"); only ever one ("…another branch's run()…"); `retryAt` not read at an attempt's
  start ("a select loop parked…"), not refreshed, or giving a taken retry ("retryAt is…"); `#calledAgain` gone
  ("a message taken as answerWith looks…"); `answerWith` not counted as work ("a run waiting beside…");
  changes to answers not one at a time ("two answers…"); a cancelled turn counted as a try ("a turn cut
  short…"); `false` for an old message ("a message acknowledged…"); the same time given twice
  (`answers.test.ts`); no count of the unanswered (`runs-command.test.ts`); each part of the tag's pattern
  (`message-text.test.ts`).

### The live test

Run on `0adc34d2` by a real workflow, with a claude agent.

- **Exercised:** two threads, each answered in its own; the process killed mid-answer, and the next attempt
  answering; an attempt that failed at its start, and was then retried.
- **Not exercised live:** giving up after the fifth failure, a real usage limit, a login that expires mid-turn.
- It found three gaps in the guide, now filled:
  - Work a loop skips after `"failed"`, as the loop at the top of this story does, has nothing to wake it once
    the message is given up. The loop sets a timer when `retryAt()` is `null`. Its name is new each time, not
    the attempt's number: a second failure in one attempt would get the first's timer, already fired.
    `examples/case-chat` isn't affected, as it closes the case whatever `answerWith` returned.
  - A login missing when the agent opens fails the attempt before `answerWith`. The message is kept, and
    `awf tick` continues the run, up to three failures in a row. Where an earlier attempt opened the agent,
    the tick checks its login first and starts nothing until it is back. `awf wake` refuses a failed run.
  - A parked run's retry waits for `awf tick`.
- Checked with a scripted agent, not kept as tests: five failures with and without the timer, and a message
  answered after an attempt that failed before its agent opened, both before and after a failed turn.
