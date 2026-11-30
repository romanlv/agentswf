---
title: srt is found however Node is switched
type: story
status: todo
priority: P3
epic: sandbox
discovered_in: "autoresearch Opus run, 2026-11-26"
depends_on: []
---

# srt is found however Node is switched

awf finds or brings its own `srt`, so switching Node doesn't lose it.

Why it matters: on 2026-11-26, mise moved the default Node from 22.20.0 to 24.22.3. `srt` was
installed globally only under the old Node, so every boxed lab trial stopped with "not installed"
before it started. Finding the cause took a while.

Built: the refusal now names the node it searched and the install command, and checks that
`srt --version` runs under that node (`packages/sandbox/src/srt/index.ts`).

What remains is one question: depend on `@anthropic-ai/sandbox-runtime` and resolve its `cli.js`
from awf's own install, or keep the `PATH` lookup and add a minimum-version check. No awf package
depends on it today; the runs used 0.0.80. Related: [[node-runtime]], [[npm-launch]].
