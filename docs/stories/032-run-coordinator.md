---
id: "032"
title: "A coordinator outside the run talks with its agents"
type: story
status: done
---

# A coordinator outside the run talks with its agents

A workflow connects a participant outside the run and grants agents routes to it. Whatever answers
for it, the holder (`awf run`'s terminal, another session or an app), reads with `awf inbox` and
answers with `awf reply` or `awf send`, and an agent that asked goes on in the same session. Use is
in [People](../../site/guide/people.md); the design is in [[messaging]] and [[composition]]. Closed
as built 2026-11-06, with M2 and M3 not run. Later stories added to it: a participant's messages can
reach the workflow's code ([[039-one-way-author-api|story 039]]), and an agent can answer them
([[051-answer-people|story 051]]).

## Intent

1. A run can reach out while it runs, and the agent that asked goes on in the same session.
2. One mechanism, whoever answers: messaging with one more participant, not a second way to talk.
3. awf is not a chat platform. Slack, threads, listeners, identities and memory across runs belong
   to apps built on awf, which offers them a small, stable surface with nothing platform-specific.
4. Agents talk to a coordinator, never to "a human". Who answers is the coordinator's business.
5. Easy to start: `awf run` asks in its own terminal, with nothing else installed.
6. Tried before it is published, with a sample app and a real host. This was not done; see M2 and M3.

## Decisions

- **Q1. Waiting for the coordinator is not work.** The asker's deadline stops while it waits and
  moves out by the wait; a deadline the workflow set around it, or the run's, still holds. A run has
  no deadline by default. Rejected: a 1-hour default, and lifting the deadline once a coordinator
  connects, which changes a fixed deadline mid-run.
- **Q2. The coordinator has a peer's authority, plus what the route's purpose grants.** Never the
  operator's: an app passes along text from a channel it can't fully trust.
- **Q3, Q6. An agent without a sandbox can reach the socket,** read every run's coordinator traffic
  and answer its own question. Accepted: it can already do anything on the machine. Rejected: a
  flag to connect a coordinator, and waiting for a credential ([[messaging]]'s M3). Sandboxes are
  kept out of the socket's folder, `~/.awf/coordinator` or `AWF_COORDINATOR_DIR`.
- **Q4. The coordinator may message an agent first,** over any route the workflow allowed. A message
  to an agent between turns starts a paid turn.
- **Q5. The holder's API is three `awf` commands,** published as arguments, items, cursor and codes.
  The run log and the socket stay internal.
- **Q7. No `--no-prompt`.** A person who wants the app to answer leaves the prompt empty.
- **Q8. The route's timeout limits a question,** set by the workflow; an agent's `--timeout` can only
  shorten it. One forgotten flag would leave a run waiting forever.
- **Q9. A holder sees one folder's runs.** A machine-wide registry was rejected: two apps on one
  laptop would race to answer each other's runs.
- **Q10. `wf.deadline` is optional,** absent when the run has none. A far-off value would give
  nonsense to code that shows or divides it. The harness still needs a bound and gets a week
  (`harnessDeadline`), since a timer can't wait past about 24.8 days; a pane or docker sandbox may
  not outlast that.
- **`--to` names the question,** so a late answer never lands on a newer one; the first answer wins.
- **The operator's authority is `--as operator` and nothing else, if it is ever built.** `operator`,
  `awf`, `system` and `user` are refused as keys from the start, so no workflow comes to rely on one.
- **No "forward this to the user" flag:** agents would decide what is the holder's call. The purpose
  and `labels` tell the holder enough; two policies are two coordinators.

Rejected as well:

- a chat provider inside awf, such as `workflow.ask("…")` over a Slack package: awf would own a
  listener that outlives runs, the thread-to-run map, who may speak for the operator, and each
  platform's limits and credentials ([[chat-threads]]);
- agents with their own Slack tool: awf couldn't tell who answered, and the exchange wouldn't be in
  the run's record;
- a blocking ask in the middle of a turn: a turn held for hours breaks turn liveness;
- `awf logs --messages-to`: the run log's format would become the API;
- runs that connect to a server the app runs: every holder becomes a server, and a claude session
  can't listen on a socket;
- an app that starts every run itself: it can't see the runs a cron started;
- a subject field on messages: the agent's key and `labels` are enough, and it can be added later.

## To measure

- **M1. Resuming after hours: measured 2026-10-23, good enough** ([[resume-after-hours]]). After
  2 h 05 m claude and codex resumed headless and recalled the investigation without reading a file
  again. Days are not measured.
- **M2. An existing host, Hermes or OpenClaw, drives a run: not run.** Neither was on the machine.
- **M3. A sample app on the Vercel Chat SDK: not run,** skipped by the operator 2026-10-23, as it
  needs a real platform's app, tokens and an inbound URL. Both are in [[coordinator-app-trials]].

## Implementation notes

What the live runs showed:

- A fresh codex session (`gpt-6-luna`), given only the `awf-coordinator` skill and the answer, held a
  live run: it looped on `awf inbox`, answered with `--to`, and stopped when the run ended.
- Its first try ran the machine's older installed `awf`, which its login shell put first on `PATH`.
  It then found the agent's own `wf` door in `awf logs` and used it: Q6's exposure, seen live.
- Claude Code's shell tool stops a command after 120 s by default, so a session waits 100 s at a time.
- claude and codex, each operation bounded at 60 s and answered after 90 s, went on in the same call.

## Left out

- A reply after the run ended reaching the agent that asked: [[stopped-run-recovery]].
- The session that started the run acting as its coordinator: [[attended-agent]].
- Items match a coordinator by key and number, not call path. This is latent until child calls are
  built.
