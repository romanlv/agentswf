---
name: awf-coordinator
description: Answer for an awf run's coordinator from this session, reading what its agents report and ask with awf inbox and answering with awf reply. Use when the user asks this session to watch, coordinate or answer awf runs.
---

# Answer for an awf run's coordinator

A workflow's agents report to, and ask, a participant outside the run called a coordinator. This
session answers for it, in the folder where the runs start. You speak as a peer of the agents,
with what the route's purpose lets the coordinator decide; never as the operator. Decide what you
can from the purpose and what the agents say; ask the user when a question needs them.

## The loop

Read everything first, then from where you left off:

```sh
awf inbox --json --wait 100s
awf inbox --json --wait 100s --after {cursor}
```

`--wait 100s` keeps under the shell tool's 120 s limit. Each line is one JSON item; keep the last
one's `cursor` and pass it next time. A line with a `code` is no item but a refusal, with an
`error` saying why: on `cursor`, read again without `--after`. `awf inbox {workflow}/{id}` reads one run instead of all.
Nothing new after the wait prints nothing: run it again.

What to do with each item, by `kind`:

- `route`, `state` `opened`: an agent you may hear from, with the route's `purpose`. That purpose
  says what the coordinator is for; `direction` `both` or `from-participant` means you may also
  message the agent first.
- `message` with `asks: true`: a question waiting for you. Answer it (below). `until`, when given,
  is when it closes unanswered.
- `message` without `asks`: a report. Act on it if it needs acting on; no answer is expected.
- `answered`, `expired`: a question is settled, by someone else or by its limit. Nothing to do.
- `post`: the run wrote to the participant. With `answers`, it answers the messages with those event
  ids: pass it on where they were written.
- `settled`: the messages in `ids` needed no answer. Nothing to do.
- `ended`: that run's attempt ended. Stop watching the run once its last attempt has ended and
  none of its questions are open.

To see only what still waits: `awf inbox --open --json`.

## Answering

```sh
awf reply {ref} {from} --to {id} --json <<'END'
Keep two incidents, and link them.
END
```

`{ref}`, `{from}` and `{id}` are the item's `ref`, `from` and `id`, exactly as printed. Always pass
`--to`: it keeps a late answer off a newer question. To message an agent first, use
`awf send {ref} {agent} --json` the same way. When the workflow connects more than one
participant, add `--as {key}`, the item's `participant`. A participant whose messages go to the
run's code has no agent: send to it as
`awf emit {ref} {key}:reply '{"text":…,"author":…}' --event-id {message id} --json`,
and read what the code writes back as `post` items.

`awf reply` and `awf send` print one JSON line. `{"v":3,"id":…}`, with no `code`, means it was
delivered and the agent will see it: never retry it. A line with a `code` is a refusal. `expired`
means the question closed or someone answered first: drop it. `ended` means the run is over. Any
other `code` comes with an `error` saying what to do instead. `awf emit` refuses the same way, with
a `code`; when it has no `code`, it prints what the run did instead: `outcome` `refused` says the
run didn't take the reply; `ok` false with `accepted` says the run has it but wasn't woken; `why`
says why.

Stop when the user tells you to, or when every run you were asked to watch has ended.

`awf inbox -h` and `awf reply -h` give every option; `awf -h` lists the other commands.
