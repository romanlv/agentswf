---
id: "022"
title: Read what is left of each harness's plan, and let heavy work wait for it
type: story
status: done
---

# Read what is left of each harness's plan, and let heavy work wait for it

`awf allowance` reads each plan's usage windows from the harness's own usage command, with no model
turn, and `awf-lab loop run` waits while a window it draws on is full. Codex's weekly window went from
62% to 93% in one hour on 2026-10-05, and a loop that runs into a limit fails its trials as if the
variant had. Workflows read the same with `wf.allowance` (2026-10-26). See the
[cost guide](../../site/guide/cost.md). Approved 2026-10-05.

## Decisions

- **Use the harness's own usage command** (the owner). claude's status line also carries `rate_limits`,
  but only where the operator configured one. Anthropic's OAuth usage endpoint is undocumented, and its
  token is in the keychain. A probe turn spends, and moves the window it reads.
- **A window is what the harness shows, not converted.** What it did not show is absent, never 0. A
  failed read is `none` with a reason, and holds nothing.
- **A plan's price is a dated table, not part of the record** (`engine/src/accounting/plans.ts`). It is
  shown so that a percent of a $200 plan and of a $20 one can be told apart. The owner allowed reading
  `~/.claude.json` for claude's Max tier.
- **The loop waits only on plans it can name**: its proposer and any `harness/model` among its
  parameters. Checking every plan would open cursor's pane at each step and wait on plans never drawn
  on. A window that limits some models holds only runs that name one.
- **awf's own token records do not say what is left**: the operator's other sessions draw on the same
  plan.

## Measured

2026-10-05, claude 2.1.289, codex-cli 0.160.0, cursor-agent 2026.10.01, pi 0.87.1.

- `claude -p "/usage" --output-format json` answers with `num_turns: 0` and `total_cost_usd: 0`. Its reset
  has no year and is in the zone it names.
- codex's app-server answers `account/rateLimits/read`, the snapshot its `/status` shows. `codex exec` has
  no slash commands.
- `cursor-agent -p "/usage"` and `cursor-agent usage` go to the model as a prompt; only the TUI shows the
  plan. Its Team plan is Standard ($40 a seat) or Premium ($120), which nothing it shows tells apart, so
  it has no price.
- pi has no plan usage command. Its `anthropic` login names no account, so it cannot be matched to
  claude's plan.
- codex's `prolite` plan is OpenAI's Pro 100 (openai/codex#18805, steipete/CodexBar#691).

## Left out

- A pi run draws on claude's or codex's plan but is not waited on.
- A parameter shaped like `claude/notes.md` is taken for a runtime.
- Window ids are made from the harness's wording: a reworded `/usage` renames them.
- cursor shows its reset only to the day. The record gives local midnight and does not say so; a window
  still full then is read again with backoff.
- Ctrl-C reaches only the pane read; a claude or codex read runs out its 30 s timeout. A Herdr command
  aborted while it creates the workspace can leave that workspace open.
- Nothing refuses claude's output if a future `claude -p /usage` went to the model.
- A step already running is not stopped when a window fills:
  [`live-spend-limits`](todo/live-spend-limits.md).
- What a percent is worth in dollars: [`plan-percent-value`](todo/plan-percent-value.md). A reason code a
  workflow can branch on: [`allowance-unknown`](todo/allowance-unknown.md).
