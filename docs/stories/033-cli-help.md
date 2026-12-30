---
id: "033"
title: "An agent learns awf from its help"
type: story
status: done
---

# An agent learns awf from its help

A coding agent that has never seen awf finds every command from `awf -h`, one command's options from
`awf {command} -h`, and how to call them all from `awf help reference`. A mistyped command names the
closest one. The rules are on [awf commands](https://agents.wf/reference/awf#help); the table is
`packages/engine/src/commands.ts`.

## Decisions

- **One table of commands** feeds the index, the help, the reference and the suggestion, and the
  dispatch is keyed by its names, so a command missing from either side fails to compile.
- **No argument-parser library:** it would rewrite every command's parsing to produce a list a table
  gives. The hand-written help is the good part.
- **A bare `awf review.ts` is refused, naming `awf run review.ts`.** Were it run, `awf {word}` would mean
  two things and a mistyped command would fail as a bad workflow file.
- **`awf help reference` prints usage lines only,** the help up to its first blank line. All the help at
  once costs an agent more context than choosing a command is worth: on 2026-10-24 it was about 7.9 KB
  against 1.4 KB of usage lines.
- **A typo gets one line, not the index too;** help goes to stdout and is never coloured. Bare `awf`
  prints the index and exits 0, as `gh` does.
- **No help topics** (`gh help exit-codes`): each command's help gives its own exit codes. No listing
  of `--json` fields: awf's JSON is a fixed, versioned record, not fields to pick from.

## Measured

2026-10-24: a fresh `codex exec -m gpt-6-luna` in an empty folder, asked only how to answer the
questions a running workflow asks, ran `awf --help`, `awf help reference`, `awf inbox -h` and
`awf reply -h`, and answered with the right two commands.
