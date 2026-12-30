---
id: "001"
title: Run a minimum multi-agent review workflow
type: story
status: done
---

# Run a minimum multi-agent review workflow

Two review agents, Claude and Codex, run in parallel through `awf run`, each in a visible Herdr tab,
answer through a private socket, and are composed into one ordered result. It was the first
end-to-end proof of the engine. The workflow is
[`review-loop.ts`](../../tests/workflows/minimum-review/review-loop.ts); its live check is
`tests/minimum-review.eval.ts`. Approved 2026-09-24.

## Decisions

The interface decisions:

- **Peers run the same way.** The first version ran Claude in a Herdr pane and Codex headless, to
  work around a pane that missed its result. It was thrown away: only one reviewer could be watched,
  and the operator had to reason about two lifecycles. An adapter's limitation must not show in how
  peers with the same role run.
- **The engine sees a run host, never a backend.** It works with logical agents and redacted
  snapshots. Herdr's identifiers stay in the harness.
- **One tab per agent by default.** Sibling panes in one tab came first; at five concurrent agents
  they halved to columns too narrow to use. [Story 026](026-pane-layout.md) lets the workflow place
  panes.
- **The connection is the agent's identity.** Each agent has its own Unix socket and a launcher that
  carries its path, so no secret reaches the pane. This stops accidental cross-settlement among
  cooperative peers. It is not isolation: agents outside a sandbox run as the engine's user, and one
  that looks for a sibling's socket can find it ([`permissions.md`](../design/permissions.md)).
- **Only an accepted result settles an operation successfully.** Herdr's state is telemetry: its
  own help says its wait "does not track turns". Accepting a result and the native turn ending are
  separate facts.
- **A stalled prompt waits; it never settles or resends.** Herdr's `agent_prompt_stalled` does not
  say the prompt was lost. Settling on it nudged a possibly live agent and closed the result slot
  early, so a real result would have been refused. The cost: a decisive native failure during a stall
  can take the whole deadline ([`herdr-pane-settlement`](todo/herdr-pane-settlement.md)).
- **Only a whole-string or code-field match counts as `agent_prompt_stalled`**, since the prompt's
  argv carries workflow text, which can quote the code.
- **Deadlines are absolute.** The engine resolves one before it calls the harness. A turn that
  reaches it is `timed-out`, not `unanswered`, `failed` or `cancelled`.
- **A session reference is not proof of a clean turn.** It is stable across turns, so equality cannot
  tell a finished turn from a timed-out one. That is why a pane agent took one operation here.
  [ADR 0008](../adr/0008-a-pane-agent-continues-in-its-pane.md) now continues it in the same pane
  once it settles.

## Measured

- **A prompt sent too soon after a startup screen is lost.** An agent that has just dismissed a modal
  reports ready before its input accepts text, and the prompt is discarded with no record. This is
  what `TRUST_HANDSHAKE_SETTLE_MS` is for.
- In a half-width pane the trust prompt wraps, so its text no longer matches.
- Codex was reported `done` by Herdr before its result was accepted, which armed a nudge that the
  result then cancelled (2026-09-24, Herdr 0.8.2).
- Reviewers may delegate on their own: one Claude reviewer launched four background agents, three of
  which passed 150,000 tokens each (2026-09-01). A no-delegation line in the prompt stopped it, but it
  is a request, not enforcement.
- Live on 2026-09-24 (Herdr 0.8.2, Claude Code 2.1.281, codex-cli 0.156.1): both reviews in 36 s.

## Left out

- Herdr 0.8.2 passes pane environment as command arguments. The return channel does not go there; the
  rest of a run's environment does.
- Workflow modules are trusted local code and run with the operator's authority.
- Saying what a live evaluation sends out: [`live-eval-disclosure`](todo/live-eval-disclosure.md).
