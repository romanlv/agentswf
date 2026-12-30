---
id: "023"
title: Say when an agent's harness needs a login, and let the workflow stop on it
type: story
status: done
---

# Say when an agent's harness needs a login, and let the workflow stop on it

A turn whose harness has no login, or whose login is refused, ends `failed` with a `login` field naming
the harness and what the operator runs. It is never nudged. On 2026-10-03 every pi agent in a run ended
as `unanswered` and was nudged, while the cause, an invalidated refresh token, was only in pi's own
output. The checks are in `packages/harness/src/harnesses/login.ts`. Signed off 2026-11-06.

## Decisions

- **The workflow decides whether to stop** (the owner, 2026-10-05). The outcome is the agent's; the engine
  does not stop the run.
- **A field on `failed`, not a seventh outcome** (the owner). A new kind changes every exhaustive switch,
  and generic `failed` handling would stop catching it. Reason text alone could be told only by matching
  words.
- **Read only what the harness said of itself.** An agent working on this code prints "Please run
  /login". Headless reads the CLI's envelope and stderr; a pane reads lines that begin with the harness's
  own error, after this turn's prompt.
- **A codex refresh that failed counts only on a 401 or `refresh_token_invalidated`**, and never once the
  turn completed: any other failure may pass on a retry.
- **Checking logins before a run would not replace this**: a refused refresh shows only at the first
  request.

## Measured

2026-10-05, claude 2.1.289, codex-cli 0.160.1, cursor-agent 2026.10.01, pi 0.87.1, each in a throwaway
home with no credential ("missing") and a made-up one ("refused"). The captures are in
`packages/harness/src/harnesses/fixtures/login/`.

| harness | headless, missing | headless, refused | pane |
| --- | --- | --- | --- |
| claude | exit 1, `Not logged in · Please run /login` | exit 1, `api_error_status: 401` | the same words, after `⎿` or `⏺` |
| codex | exit 1 after about 10 retries, a 401 in `turn.failed` | exit 1, a 401, and its auth log on stderr | a sign-in screen at launch |
| cursor | exit 1, `Authentication required.` | exit 1, `The provided API key is invalid.` | missing: a sign-in screen at launch; refused: prints the line and exits to the shell |
| pi | exit 1, `No API key found for {provider}.` | **exit 0**, a turn that ended in `OAuth refresh failed for {provider}` | the same words, after `Error:` |

- pi's refused login exits 0, which is why it was nudged.
- A codex pane whose token looks valid until its first request takes the prompt, then exits with
  `Error: account/read failed … unauthorized (401)`.
- codex and cursor open a browser tab at their sign-in screen. awf closes the pane once it sees one.
- pi in a pane fails before Herdr sees it working, so the prompt reads as stalled. A stalled or failed
  prompt reads the screen for a login before it waits.
- A pane's environment is Herdr's, not `awf run`'s.

## Left out

- cursor with a refused key exits to the shell, and Herdr's `agent start` waits its full 120 s before the
  screen is read. A shorter turn deadline ends `timed-out`.
- A tool's output in this turn that starts with a harness's own login error reads as a login: claude marks
  its tool output and replies with the same glyphs, and pi draws its error with none. Only a turn with no
  accepted answer is affected.
- A failed launch is read whole, so a resumed session whose history shows an old login error can read as a
  login.
- A harness that folds a paste away, as cursor does, hides the prompt's id, so its screen after a prompt
  is not read for a login.
