---
id: "048"
title: agy, Google's Antigravity CLI, as a harness
summary: "A workflow runs agents on agy, headless and in its TUI: it resumes, forks, compacts with a focus, switches model and effort, reads its usage and plan; skills and sandboxes are refused, its login being in the keychain."
type: story
status: awaiting-human-review
discovered_in: "the operator's request, 2026-12-16"
depends_on: ["019"]
---

# agy, Google's Antigravity CLI, as a harness

## Outcome

`runtime: { harness: "agy", model: "gemini-4-neon" }` opens an agent on agy 1.5.32, on any model
`agy models` lists, Gemini's and Claude's. It runs headless and in a Herdr pane, resumes, forks
into either placement, compacts with the workflow's focus in both, switches model and effort with
`set`, is driven by `awf run --here` from an agy session, answers messages, calls workflow tools,
and is reopened by `awf open`. Its usage is read from its own transcript and priced; `awf allowance`
reads its quota; its login is checked before its first agent opens.

What agy cannot do the others can, its definition says why, and a refusal quotes it: skills and
sandboxes. The measurements are [A1–A18](../findings/antigravity-harness.md).

## How it works

```
headless   stdin {"event":"user","message":{"content":prompt}}
           → agy [--conversation id] --input-format stream-json --output-format stream-json
             --dangerously-skip-permissions [--model m] [--effort e]
           ← init, step_update…, result {conversation_id, response}
pane       agy --dangerously-skip-permissions [--model m] [--effort e]   (herdr --kind agy)
fork       agy acp ← initialize, session/fork {sessionId}  → new conversation, no model call
compact    "/compact {focus}" as a turn, headless or typed
usage      ~/.gemini/antigravity-cli/brain/{id}/.system_generated/logs/transcript_full.jsonl
allowance  agy usage --json        billing / login   agy login --status
```

A pane names its conversation to nobody without Herdr's integration, so it is found by the marker
its prompt carried, as before `wfa` reports `ANTIGRAVITY_CONVERSATION_ID`.

## Decisions

- **The harness is `agy`** where a workflow or the operator names it (Q1), as its command and Herdr's kind are; inside the code its files and functions say `antigravity`.
- **No `HOME_ENV` for agy.** Nothing but `HOME` moves its state, so `HOME_ENV` became
  `Record<Harness, string | Absent>` and its three uses go through `homeEnv`.
- **Skills and sandboxes are absent.** Its Google login is in the macOS keychain, which a home of
  its own loses, and no plan token stands in; `GEMINI_API_KEY` would bill per token. Without a home
  of its own, the operator's skills under `~/.gemini/config` cannot be shut out.
- **`meteredCredentials` is empty.** A Google login ignores `GEMINI_API_KEY`, and withholding it from
  every harness would take pi's Gemini login.
- **The trust screen is a startup block**, answered Yes as claude's and codex's are, which saves the
  directory as trusted. A `--settings` trust holds for one directory, which a launch plan does not know.
- **`sessionFiles` is the transcript alone.** Every file in `brain/{id}/` names the conversation and
  `awf logs` would read each as its activity; nothing carries an agy conversation to another home.
- **No `turnRecord`:** its transcript has no row that ends a turn, and a new conversation's file
  is in a directory named only once it starts. Herdr's screen tells a pane's turns.
- **quick-check's agy runs on `gemini-4-neon-medium`**, which `harnesses` and `tools` run: on
  `-low` it chained the tools lesson's heredoc onto a line with `&& \` three times in four runs.
  The other evals stay on `-low`, which passed them.
- **A fork's cache is not asserted** (A10): its first request reads none of its parent's.
- **A sandbox protects agy's project hooks and plugins** (A17), in `HOST_RUN`: a sandboxed agent of
  another harness could otherwise plant them for the operator's next agy, which trusts the folder.
- **A pane is pinned to the conversation whose operator prompt carried the marker first**, so a
  subagent's conversation quoting the prompt later is not taken for it.
- **A sandbox protects agy's hooks and plugins at each writable root only**, as it does claude's
  `.claude` settings; agy reads them up to the repository root, so a subdirectory's are not covered.
- **A headless compaction returns no summary**, as codex's: its stream carries none, and the
  transcript's checkpoint is read only in a pane (`readCompactSummary`). Reading it after a headless
  compaction too would touch the shared direct-process adapter, left for a story that wants it.

## Tasks

- [x] 1. Probe agy 1.5.32 headless, in a pane, fork, compaction, effort, state, login, skills (A1–A16).
- [x] 2. The definition, its readers (usage, activity, allowance, billing, login) and every
  per-harness table; prices for Gemini 4 Carbon and Hydrogen and agy's effort-suffixed Claude ids.
- [x] 3. Unit tests on captured fixtures.
- [x] 4. Live: `harnesses`, `compaction`, `fork`, `effort`, `calling-session`, `messaging`, `tools`
  (`slow` too) and `open` for agy, 2026-12-16. `messaging`'s agent keys lost their colons, which awf
  now refuses.
- [x] 5. Docs: findings, reference, permissions, testing, status, changelog.

## Open questions

- Q1. Settled 2026-12-17: `agy` in workflows and on the command line, `antigravity` inside the code.
- Q2. Settled 2026-12-17: Herdr's `antigravity-cli` integration is installed. awf still finds a
  pane's conversation by its marker: the integration can report a subagent's (A18).
- Q3. Settled 2026-12-17: `--await-reply` is on for a headless agy, which passed M2 20/20
  ([R8](../findings/messaging-m2.md)).

## Human review

- [ ] The operator approved it and marked it done.
