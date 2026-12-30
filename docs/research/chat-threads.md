# Chat threads for runs: what others do

Checked 2026-10-22 for [[032-run-coordinator|story 032]]. The chat app this was written for lives
outside awf: awf gives a host a participant to post to and reply from. What is kept is what a host's
author, or anyone working on parked runs and native sessions, would otherwise look up again.

Read at `openclaw/openclaw@74ca496b`, `nanocoai/nanoclaw@27a0ef7`,
`NousResearch/hermes-agent@8237c7f8` and `vercel/chat@5781d46` (`chat` 4.43.0).

OpenClaw, NanoClaw and Hermes all have threads that outlive a run, by owning everything: sessions,
memory, agents and the process that listens. Adopting one would give awf a second record. So plug in
only at the chat platform, and let awf's record stay the truth.

## Native sessions days later

From the docs unless said; [`resume-after-hours`](../findings/resume-after-hours.md) has what awf
measured.

- **Claude Code sweeps transcripts after 30 days** by default (`cleanupPeriodDays`,
  [claude-directory](https://code.claude.com/docs/en/claude-directory)), so a thread can outlive its
  session. A missing transcript needs a fallback: a fresh session given the thread and the record.
- **`--resume {id}` works from any directory** on the same machine from v2.1.223. `--mcp-config`,
  `--settings` and `--add-dir` aren't restored, so pass them again. A compacted session loads only the
  last summary and the turns after it ([sessions](https://code.claude.com/docs/en/sessions)).
- **The cache is cold.** Claude's lasts 1 h on a subscription and 5 min on an API key
  ([prompt caching](https://code.claude.com/docs/en/prompt-caching)).
- **The Agent SDK's `sessionStore`** can mirror transcripts elsewhere
  ([session storage](https://code.claude.com/docs/en/agent-sdk/session-storage)). Not used by awf.
- **Codex** resumes with `codex exec resume {id}`. Rollouts are in `~/.codex/sessions/YYYY/MM/DD/`; we
  found no retention policy.
- **Claude Code channels** drop events while no session is open, and don't work under `-p`
  ([channels](https://code.claude.com/docs/en/channels)), so they can't deliver a late reply.
- **Others reopen too.** Claude Tag binds a thread to one session, resumed in a fresh sandbox on each
  reply ([how it works](https://claude.com/docs/claude-tag/concepts/how-it-works)). NanoClaw keeps an
  opaque continuation per session and drops a transcript over 12 MB or older than 14 days.

## Waiting for a reply

Taken as rules; rejected as dependencies, since each needs replay, a server or a second record.

- **Keep an event sent before the wait** (Cloudflare,
  [docs](https://developers.cloudflare.com/workflows/build/events-and-parameters/)). Inngest documents
  the opposite, and it is a trap
  ([docs](https://www.inngest.com/docs/features/inngest-functions/steps-workflows/wait-for-event)).
- **Start or continue a run when none is live** (Temporal's Signal-With-Start,
  [docs](https://docs.temporal.io/sending-messages)).
- **Name what happens to a reply while the agent is busy:** reject, enqueue, interrupt or roll back
  (LangGraph, [double texting](https://docs.langchain.com/langsmith/double-texting)).
- **A correlation key isn't a credential**
  ([Vercel Workflow](https://workflow-sdk.dev/docs/api-reference/workflow-api/resume-hook)). Trust comes
  from checking the sender.
- **Don't hold a tool call open for days.** OpenClaw's `ask_user`, Hermes' `clarify` and NanoClaw's
  `ask_user_question` do, and Hermes' doesn't survive a restart.

## Slack

- **Socket Mode doesn't document what happens to events while no socket is open.** On start and on
  wake, read each open thread with `conversations.replies` from the last `ts` seen, and dedupe by `ts`.
  OpenClaw does ([Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode/)).
- **One app per host.** Slack may deliver a payload to any of up to 10 open connections, so two
  machines on one app split its events.
- **HTTP events** need a 2xx within 3 s and are retried 3 times: at once, after 1 minute and after 5
  ([Events API](https://docs.slack.dev/apis/events-api/)).
- **Rate limits.** An internal app keeps Tier 3 on `conversations.replies`; the 2025 limits are for apps
  distributed outside the Marketplace
  ([changelog](https://docs.slack.dev/changelog/2025/05/29/rate-limit-changes-for-non-marketplace-apps/)).
- **Slash commands don't work in thread replies,** so a stop command there is plain text (Hermes'
  `!stop`), handled in code and never as a prompt.
- **Who may speak.** Allow by user id, and nobody by default (Hermes). Ignore your own `bot_id`. Slack
  Connect brings in external people, with "no single property" to tell them
  ([Slack Connect](https://docs.slack.dev/apis/slack-connect/)). OpenClaw fences outside text in markers
  with a random id and strips look-alikes (`src/security/external-content.ts`).
- **Message metadata is readable by the whole workspace**
  ([metadata](https://docs.slack.dev/messaging/message-metadata/)).

## Vercel Chat SDK

The layer to depend on, as NanoClaw does: Socket Mode, retry dedup, thread ids and history, and posting
from outside a handler.

- Its thread state has a 30-day TTL, so it is never the record. It wants a `StateAdapter`; NanoClaw's on
  SQLite is 269 lines (`src/state-sqlite.ts`).
- The default concurrency, `drop`, throws on a second message to a busy thread. Set `queue`.
- It declares `node >=20`, and Bun is unverified for `@slack/socket-mode`. Bolt for JS is the fallback.
- Its durable approvals need Vercel's Workflow SDK. Copy the shape instead: a list of approvers, the
  card edited in place, a `timedOut` result.

## One thread per subject

A thread per run fills a channel with empty threads (Hermes' recurring jobs). A thread per subject
needs a key and a memory:

- **The reporter chooses the key** and can add aliases: Sentry's fingerprint, whose merges move several
  under one issue
  ([merging](https://docs.sentry.io/concepts/data-management/event-grouping/merging-issues/)),
  PagerDuty's `dedup_key`, Datadog's `error.fingerprint`. Splitting an issue loses data, so never split
  by similarity.
- **Decide what a recurrence does after a resolve.** Sentry and Datadog reopen the issue as a
  regression; PagerDuty opens a new alert.
- **Memory is Markdown the agent edits,** in all three platforms: a small index that is always loaded,
  with detail in linked files. Hermes caps `MEMORY.md` at 2,200 characters, and a write that would
  overflow errors, so the agent consolidates. It belongs to the workflow's files (decided); an
  append-only log of sightings beside one rewritten summary lets totals be rebuilt.
