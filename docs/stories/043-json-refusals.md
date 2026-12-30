---
id: "043"
title: "Every --json command says why it failed, as a document"
type: story
status: done
---

# Every --json command says why it failed, as a document

With `--json`, stdout ends with one document whatever happened: the command's result, or a refusal
`{v, code, error}`. It came of a chat host moving from `awf send --json` to `awf emit --json`, which
printed nothing on stdout when it failed, so the host couldn't tell "no such run" from "the workflow
won't load". The rule, the codes and each command's `v` are in
[awf commands, JSON](https://agents.wf/reference/awf#json).

## Decisions

- **`code` marks a refusal, and no result carries it.** The exit code can't tell them apart: `emit`
  exits 1 with a full result when the attempt didn't launch. So `reply` and `send` lost
  `code: "delivered"`.
- **One set of words,** `REFUSAL_CODES` in the contract, shared with the client's `ClientError`. One
  function maps an engine error to its code for both (`packages/engine/src/refusals.ts`), so they
  can't drift. A failure the table lacks gets a row, not a command-local word.
- **A refusal carries its command's `v`,** not one of its own, which would put two version numbers in a
  command's output.
- **`unreachable` or `internal-error` is decided by what failed, not the error's type:** a run's files
  and its process, a new run's folder included, are `unreachable`; awf's own record of projects is
  `internal-error`.
- **`awf run --json` refuses when no run comes of it.** A made-up `out.json` would name a run
  `awf runs` can't find, with a spend of zero and an ending no run had.
- **`awf run` opening a run of a workflow with events refuses `--json`,** as `--here` does: it opens
  detached and has no document to print. `awf emit --json` is the call with a result.
- **Only the published output changed for `reply` and `send`,** not the run's coordinator socket
  (`HolderWireAnswer`), so a run started before the change still answers.
- **Rejected:** refusals as JSON on stderr, where hosts would parse two streams; the reason in the exit
  code alone, which is coarse by design; and a separate error event in a stream, a format with no
  reader.
- **`packages/engine/src/json-refusals.test.ts` holds the rule:** it runs every `--json` command into
  failures its help documents, and fails for a new command without rows.

## Left out

- A Bun too old to run awf and an unknown command are refused on stderr only, before any command reads
  `--json`.
- A project that installs an older `agentswf` prints what that version printed, so a host still treats
  an empty stdout as a failure only stderr explains.
- Not run: a reply in the chat host to a run that is gone showing the `no-run` refusal.
