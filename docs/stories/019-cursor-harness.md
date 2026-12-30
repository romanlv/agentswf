---
id: "019"
title: Cursor as a full harness, and a harness definition that cannot be half-added
type: story
status: done
---

# Cursor as a full harness, and a harness definition that cannot be half-added

Cursor runs in a pane, continues and compacts there, forks, records its headless tokens, and runs in a
sandbox with skills. Each harness is now one file whose every capability is given or absent with a
reason; [`adding-a-harness.md`](../adding-a-harness.md) says how to add one. Before, about twenty places
listed harnesses by hand, so a new one compiled and was quietly refused or skipped. Approved 2026-10-05.

## Decisions

The owner's, on 2026-10-04:

- **Absent with a reason.** Every optional field of `HarnessSpec` is given or named in `absent`, and tsc
  refuses a harness that does neither or both. A refusal quotes the reason.
- **A sandboxed cursor logs in with `CURSOR_API_KEY`.** Its login is in the keychain, which does not
  follow `HOME`.
- **A sandboxed cursor keeps its web tools.** Its sandbox's network is still only the domains it names.
- **A harness can ask for a short directory of its own** (`shortDirectory`). cursor's worker binds a
  socket under its data directory; where that path passes 84 characters, as a sandbox home's does, it
  falls back to `/tmp/.cursor`, shared by every cursor on the host.
- **cursor's resume lock is shared with the operator's own cursor** (`sharedWrites`). Every `--resume`
  takes a lock under `/tmp/cursor-agent-persist-{uid}`, which nothing moves. An agent can so block or see
  the locks and `agent persist` bindings of chats whose ids it knows. cursor never writes through a link
  planted there, but it does read through one and parses the result as JSON. Rejected: a `NODE_OPTIONS`
  preload that rewrites the path, tied to cursor's minified internals; and cursor in docker only.

And:

- **Cursor's tokens come from each headless turn's output**, kept beside the chat in `awf-usage.jsonl`,
  as cursor logs none. A turn that printed none leaves a row that makes the chat's usage unknown rather
  than short.
- **Skills on the host are refused.** cursor reads them under `HOME`, where the operator's are. A `HOME`
  of its own would be git's and every tool's too, and loses the login.

## Measured

2026-10-04, cursor-agent 2026.10.01, Herdr 0.9.1, `composer-2.5`.

- A turn's shell has `CURSOR_CONVERSATION_ID`, the chat's id, which Herdr also names for a pane.
- `--trust` skips the trust screen, and no other showed.
- The pane shows no usage, so a pane's tokens are unknown. Nothing cursor reports says subscription or
  usage-based billing.
- `/summarize` compacts, and only in the TUI. With the focus sent as a message first, the summary kept
  what the focus kept. Its box quotes every prompt, so the screen is read for a new box, not for text
  after the focus.
- An interrupt cannot be told from an unanswered turn on screen: Escape ends a tool's line with
  `Cancelled • 4.8s`, and during a reply puts the prompt back into the input.
- `CURSOR_CONFIG_DIR` and `CURSOR_DATA_DIR` move part of its state; rules, MCP servers and hooks stay
  under `$HOME/.cursor`. Without the in-memory credential store it tries the keychain and warns. It needs
  only `*.cursor.sh`.
- **git was slow in every srt sandbox**, not only cursor's: `/usr/bin/git` is macOS's `xcrun` stub, whose
  cache is in the denied temp directory, so each call started `xcodebuild` and took 1.2 s. srt now reads
  that one file.
- **Herdr reports a pane idle about 3.5 s after the harness starts, drawn or not.** Under srt cursor drew
  2.5 s later and lost the prompt typed meanwhile. A sandboxed pane now waits for the harness's
  `paneReady` text.
- Asked for a stamp it had no skill for, a sandboxed cursor searched the filesystem and ran the skill
  of another agent in its sandbox: co-tenants read each other's homes.

## Left out

- The sandbox probe evals did not include cursor.
