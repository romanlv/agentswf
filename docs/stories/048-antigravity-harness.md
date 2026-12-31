---
id: "048"
title: agy, Google's Antigravity CLI, as a harness
type: story
status: awaiting-human-review
---

# agy, Google's Antigravity CLI, as a harness

A workflow runs agents on agy, headless and in its TUI, on any model `agy models` lists. Built and
measured on agy 1.5.32, 2026-12-16; the measurements are
[A1–A18](../findings/antigravity-harness.md), and the definition,
`packages/harness/src/harnesses/antigravity.ts`, says why for each thing agy lacks.

**To judge:** the owner's approval is what remains. The live evals passed for agy on 2026-12-16
(`harnesses`, `compaction`, `fork`, `effort`, `calling-session`, `messaging`, `tools`, `open`).

## Decisions

- **The harness is `agy`** in workflows and on the command line, as its command and Herdr's kind are;
  inside the code its files and functions say `antigravity`. Settled 2026-12-17.
- **Skills are refused.** Without a home of its own, the operator's skills under `~/.gemini/config`
  can't be shut out, and a sandbox's home was not measured with skills.
- **A sandbox holds agy since 2026-12-31** (A19–A21): agy 1.6 keeps its login in a file too, which is
  copied in. The owner accepted that under srt it can reach the host's localhost, agy alone. A whole
  run's box refuses it, as the box is one profile for everything in it.
- **`meteredCredentials` is empty.** A Google login ignores `GEMINI_API_KEY`, and withholding it from
  every harness would take pi's Gemini login.
- **The trust screen is answered Yes,** as claude's and codex's are, which saves the directory as
  trusted. Trust by `--settings` holds for one directory, which a launch plan doesn't know.
- **A pane's conversation is found by the marker its prompt carried,** and is the one whose operator
  prompt carried it first, even with Herdr's `antigravity-cli` integration installed: the integration
  can report a subagent's conversation (A18).
- **Its session files are the transcript alone.** Every file in `brain/{id}/` names the conversation,
  and `awf logs` would read each as its activity.
- **A sandbox protects agy's project hooks and plugins** (A17), or a sandboxed agent of another harness
  could plant them for the operator's next agy, which trusts the folder.
- **`--await-reply` is on for a headless agy,** which passed M2 20/20
  ([R8](../findings/messaging-m2.md)).
- **quick-check runs agy on `gemini-4-neon-medium`:** on `-low` it chained the tools lesson's heredoc
  onto a line with `&& \` three times in four runs.

## Left out

- **A headless compaction returns no summary:** its stream carries none. The transcript's checkpoint
  has one, read only in a pane; reading it headless too would touch the shared direct-process adapter.
- **Hooks and plugins below a protected root aren't covered.** agy reads them from the working
  directory up to the repository root, and a sandbox protects each writable root only, as it does
  claude's `.claude` settings.
