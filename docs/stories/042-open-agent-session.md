---
id: "042"
title: "The operator opens any agent's session and asks it more"
type: story
status: done
---

# The operator opens any agent's session and asks it more

`awf open {run} {agent}` copies an agent's latest session with no model turn and opens the copy in its
harness's TUI, where the agent worked; `-p` asks it one question, and `--no-fork` opens the session
itself with the run held. Built because the answer to "why did it do that" is in the agent's context,
and resuming by hand writes into a session the run owns. How to use it is in
[the guide](../../site/guide/following-runs.md), and every refusal in `awf help open`.

## Decisions

- **Q1. A copy by default, `--no-fork` for the session itself.** Asking why is the common case and
  should leave the agent as it was. A copy needs no lock and works on a live run.
- **Q2. The TUI has the harness's own permission prompts.** A person is there to answer, so the
  unattended launch (`interactiveResume`) is not reused. `-p` runs as the agent's turns did: nobody is
  there to ask.
- **Q3. `-p` was built with the rest.**
- **Q4. A session opens exactly as the agent worked**: its home and skills, cwd and sandbox, a copy
  too. A copy in the operator's home would answer without its skills and outside its sandbox.
- **Q5. awf keeps other writers out**, with `{id}.open` beside the run's lock. It is per run, because an
  attempt resumes any of its agents. The run's lock itself is not held across the TUI: senders take it
  for every append and give up after two minutes.
- **Q6, Q7. The `session` line in `run.jsonl` records the sandbox and the skills** its session lives
  with. The log is best effort and nothing that acts reads it, and `out.json` has the sandboxes only
  once an attempt settles. `op.json` would repeat the spec in every operation.
- **A sandboxed agent's open is refused while an attempt runs** or another `awf open` has its sandbox:
  they share the sandbox's directory, where its provider keeps its open state.
- **A reopened sandbox's `wfa` reaches no run**, so an old prompt's `wfa result` can't answer into it.
- **A sandboxed agent's home is checked before its login is refreshed**: the sandbox can write it, so a
  home swapped for a link is refused, and files are replaced, never written through.
- **awf prints its own command to open it again**, not the harness's resume, which would reopen neither
  the home nor the sandbox. Opens are not recorded in the run.

Rejected: a lock per agent session; refusing `--no-fork` on any run that can still wake, which leaves
out steering a parked run's agent, the one case it is for; the harnesses' own interactive forks, since
cursor has none and the copy's id is known only after the TUI exits; a Herdr pane, which would open
somewhere other than where the command was typed.

## Measured

2026-11-05, codex `gpt-6-luna` and pi on DeepSeek v4.1 Flash (E1 codex, E2 pi): a fork took 0.58 s and
0.45 s, answered from the context, and left the original file unchanged.

Two writers on one session:

| | codex | pi |
| --- | --- | --- |
| E4, two resumes at once | the second is refused: `thread … already has an active writer` | both answer |
| E5, what the next resume knows | the one turn written | only the last written; the other is on a dead branch |
| E6, a TUI open and idle while another resumes | the other is refused as long as the TUI is open | the other answers, and the TUI never sees it |
| E7, the file after | one writer's turns | two branches from one entry, silently |

- **M1.** An agent's home survives its sandbox closing, on srt and docker, and codex and pi log in from
  refreshed credentials.
- **M3.** Claude resumed from the recorded cwd; a `/tmp` realpath was not tried.
- **M4.** Cursor resumes a copied chat, its turns going to the copy. Its TUI writes the prompt into the
  parent's `prompt_history.json` and names the parent's id on exit.
- **M5.** srt and docker, on the recorded digest, reopen after the run and admit the home again.
- **M10.** srt refuses a TUI's raw mode without a pty profile. In a sandbox codex ran a command without
  asking, even at `on-request`; it has no `untrusted` (0.167). Cursor keeps "Run Everything" in the
  chat itself (`isRunEverything` in its store), so no flag brings its prompts back. pi asks nothing.
- Codex's TUI leaves a running turn in its daemon when it exits, so leaving mid-turn with `--no-fork`
  wakes the run while codex still writes; codex refuses the second writer, and the attempt's turn
  fails.

## Left out

- Not measured: **M2**, a copy made mid-turn; **M6**, whether a continue counts the operator's turns in
  an interrupted operation's spend; **M7**, two writers on claude or cursor; **M8**, a held run's events
  live (tests cover it); **M9**, a kept pane whose harness still runs, which `--no-fork` does not detect.
- Not run live: claude in a sandbox (its `--permission-mode manual` comes from `claude --help`,
  2.1.319), a host codex agent with skills, and docker skills.
- awf killed outright while the harness stays up lets the next event in beside the operator.
- What a TUI in srt leaves running when it exits is not reaped at close; docker's is.
- Rewriting a cursor copy's store would bring its prompts back, at the price of writing cursor's private
  format. Left as is.
- A resume typed by hand outside awf is not guarded, and an agent the run keeps driving while the
  operator talks to it is [[attended-agent]].
