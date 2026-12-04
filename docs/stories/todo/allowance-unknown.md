---
title: Allowance says unknown apart from low
type: story
status: todo
priority: P2
epic: observability
discovered_in: "awf-improvements #5, after fee43069"
depends_on: []
---

# Allowance says unknown apart from low

`HarnessAllowance` carries a reason code, so a workflow that skips work on a low plan can tell a
plan it could not read from one that is nearly used.

Why it matters: for a `claude setup-token` login, `/usage` shows no plan. The reason now says so
(fee43069), but it is free text, and code can't branch on it.

Notes: a published type. Decide the codes (`unknown` with why, against a known percentage) and
whether an unknown window is a missing field or a named state.
