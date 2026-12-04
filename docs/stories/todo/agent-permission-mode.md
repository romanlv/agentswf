---
title: Choose an agent's permission mode
type: story
status: todo
priority: P1
epic: agent-config
discovered_in: "eval timing, 2026-10-01; [[permissions]]"
depends_on: []
---

# Choose an agent's permission mode

awf fixes each harness's permission handling in code, so a host claude now runs in Claude Code's
auto mode, a classifier call on every shell command and `wfa result` too, and no workflow or operator
can choose otherwise.

Why it matters: an agent's permission mode changes its time, what it may do unasked, and whether a
turn stalls on a prompt nobody answers, and awf neither chooses nor records it. Each harness's
handling is fixed in its definition under `packages/harness/src/harnesses/`: codex `--ask-for-approval never` with its own
sandbox off, cursor `--force`, claude `--allowed-tools Bash`, pi none. In a sandbox, claude's home
sets `bypassPermissions` ([[permissions#Bypass only inside a sandbox]]).

On the host, claude gets no mode, so it starts in whatever its version defaults to. Since Claude
Code 2.1.283 that is auto mode for an interactive session on a model that has it. Auto mode drops a
blanket allow rule such as `--allowed-tools Bash`, so every shell command, `wfa result` included,
waits for its classifier. Every host claude in the 2026-10-01 evals (`harnesses`, `skills`,
`minimum-review`, `review-judge`) ran in `auto` on `claude-sonnet-5-5`, and the same sessions on
haiku, which has no auto mode, ran in `default`. So the switch to sonnet changed both the mode and
the latency, unrecorded. The classifier can also refuse a command the workflow needs, which reads
as an unanswered turn.

Notes:

- A choice per agent, beside `effort` ([[020-agent-effort]]) in `ExecutionConfig`, is a published
  type change: decide its values (one awf vocabulary mapped per harness, or each harness's own),
  which a harness without the concept rejects, and whether the operator may override a workflow's.
- The mapping: claude `--permission-mode` (`default`, `acceptEdits`, `auto`, `dontAsk`,
  `bypassPermissions`); codex `--ask-for-approval` with `--sandbox`; cursor `--force` or not; pi
  none. A mode that asks a person must be refused or stall visibly, since nobody is at the pane.
- Outside a sandbox, bypass is what [[permissions]] rules out; the designed harness-level grant
  (`Grant`, [[permissions#The harness level]]) may be where this belongs, rather than a mode name.
- Inside a sandbox, keep the prompts off whatever the workflow says, or let a workflow turn them on.
  Today's setting is the home's settings, which a repository's own `.claude/settings.json` can
  turn back to another mode; a command-line flag would win over it.
- Whatever the mode, `wfa` is allowed by default: answering and messaging are the return channel,
  run with the run's own authority, and never need an approval. A narrow allow rule for the
  launcher's path, as `Bash({launcher} result *)`, survives auto mode where the blanket `Bash` rule
  does not, so the answer skips the classifier. Unmeasured: whether the rule matches the heredoc
  form `wfa result {id} <<'WF_JSON'` the prompt asks for, and the launcher's path changes per run
  (`/tmp/awf-{id}/{id}/wfa`), so the rule is written per agent.
- `output.json` should record each agent's mode as it ran: claude writes it into its transcript
  (`"permissionMode"`), and the sandbox probe already checks it there.
- [[unattended-runs]] waits on this: a host claude nobody watches should deny safety-check
  prompts, and `denyInsteadOfPrompting` would deny every other prompt with them.
- Measure first: one host claude turn of several shell commands in `auto` against `dontAsk` with
  the same allow rule, to price the classifier before choosing a default.

## Proposed direction (2026-12-04)

Build the rule [[permissions]] already states, "Nobody asks a human": every turn awf drives on a
host claude denies instead of prompting, as a sandboxed one does
(`packages/harness/src/sandbox-needs.ts:82`), with a person's resume of the session exempt as
today. The model sees the denial and adapts or reports it. One mode per harness that never asks,
fixed in code and recorded in `output.json`, rather than a mode option per agent. Only an
[[attended-agent]] prompts.

This takes in what [[unattended-runs]] wanted for prompts, without a flag that marks a run
unwatched: the rule holds whether or not anyone watches.

What it leaves is a dialog awf can't answer beforehand. Reported 2026-12:

- **A retry meets the same dialog.** A turn that ends at a dialog is `blocked`, with the dialog's
  question as its reason (138d0b7c). The dialog stays on the screen and the agent stays open: only
  `timed-out` and `failed` close it (`packages/engine/src/workflow-runner.ts:3917`). The engine does
  not retry a `blocked` turn; the workflow or the next tick does, into the same dialog. Proposed: a
  turn sent to an agent still at its dialog ends `blocked` at once with the same question, and
  nothing is pasted into the dialog. awf never answers or dismisses one.
- **`awf park` on a pane at a dialog** fails its compaction in 0 s, as reported; the code agrees
  (`park` makes each agent's `onTimeout` due, and a pane compaction settles the agent first,
  `packages/harness/src/adapters/herdr.ts:1745-1753`), not reproduced. "The next attempt fails at
  once" is not explained yet.

Folders an agent may read are [[read-folders]].

## Measured

2026-12-04, claude 2.1.336, headless, haiku, awf's `--allowed-tools Bash`:

- **The operator's settings choose a host agent's mode.** awf passes none, so a bare launch took
  `auto` from `defaultMode` in `~/.claude/settings.json`. Under `default` (now spelled
  `--permission-mode manual`) the same agent could not edit its own project. So the same workflow
  can or can't edit depending on whose machine runs it.
- `denyInsteadOfPrompting` changed no outcome headless: an edit, a shell command and the heredoc
  `wfa result` ran or were denied as without it, and a command claude can't parse (`${(f)d}`) was
  denied either way.
- Its denial text in `default` mode tells the model not to retry and that everything else needing
  approval will be denied, beside a hint to resend in plain syntax. Whether a model then rewrites
  the command is not measured.
- claude has a newer flag, `--permission-prompts none|host`, not tried.


The same day in a pane, `default` mode:

- With `denyInsteadOfPrompting`, no dialog: an outside-folder read and the `${(f)d}` loop were
  denied at once and the turn ended. The model did not rewrite the loop, and said the denial told
  it not to retry. So the rule needs a line in the agent's prompt that a denied command may be
  rewritten plainly.
- `--permission-prompts none` did nothing in a pane; its help says `--print` only.
- **Text typed into a pane at a dialog is swallowed, and its Enter chooses the highlighted option,
  "Yes".** `herdr agent prompt`, which awf delivers with, refuses a blocked agent ("is blocked and
  requires interactive input"), and awf's one extra Enter is pressed only while the screen shows
  the marked prompt in the input box (`packages/harness/src/adapters/herdr.ts:1884-1920`), so awf
  is not known to approve a dialog this way. Any new path that sends keys to a pane must check
  for `blocked` first.

## To measure

- M1. `auto` mode in a pane, and a model other than haiku.
- M2. The classifier's price: `auto` against `dontAsk` with the same allow rule.
- M3. The question read off a real dialog (138d0b7c picks the screen's last line ending in `?`).

## Open questions

- **Q0.** Which mode awf passes to a host claude, now that the operator's setting decides it:
  `acceptEdits` with the `Bash` allow rule is the nearest to what agents do today without the
  classifier; `auto` keeps it. Proposed: awf always passes one, and records it.
- **Q1.** Deny instead of prompting for every host claude turn, with no per-agent mode option?
  Proposed: yes, once M1 holds.
- **Q2.** A turn sent to an agent still at its dialog ends `blocked` at once? Proposed: yes.
