---
title: Move a project's runs to another folder or host
type: story
status: todo
priority: P3
epic: long-runs
discovered_in: "the AIR factory's move to a new account and workspace, 2026-12; awf-improvements #1"
depends_on: []
---

# Move a project's runs to another folder or host

`awf move {old-root} {new-root}`, with a dry run, rewrites the paths a project's runs recorded and
copies each parked run's agent sessions to where the harness will look for them.

Why it matters: a run records absolute paths: `RunRecord`'s `cwd`, `env.PATH` and `file`
(`packages/contract/src/records.ts:438-452`), each attempt's `file` and each operation's `cwd`. A
wake spawns in the recorded cwd with the recorded file (`packages/engine/src/wake.ts:236-248`), and
claude finds a conversation by a slug of the cwd (`packages/harness/src/usage/claude.ts:22`). The
one move so far took a hand rewrite of 5,159 files and a copy of 306 conversations, and a Slack
reply then woke a run that failed `workflow file not found`.

Notes:

- A command, not relative paths in the records: relative paths change `RunRecord`, attempts and
  operations, and still don't move `~/.claude/projects/{slug}`.
- `scripts/migrate-runs.ts` is the model. No record format changes. It refuses a root with a live
  attempt.
- Not now (owner, 2026-12-04). The direction is an engine whose storage can be something other
  than local files (a database, say) and that can run distributed; today's records serve local
  runs. A move command is a patch on the local form, so it waits, and the storage seam is what
  to design when that time comes.
