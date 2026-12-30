# Reference projects

Repositories that have already solved versions of this project's problems, and what this project
takes from each. Add an entry when a repository is read against a real question: what it is, what was
**taken**, what was **rejected** and why, so it is not argued again, and what is still **unmined**.

Clone them shallowly into `~/dev/ref-repos`, outside this repository. What to open first:

| Repository | Open first |
| --- | --- |
| `earendil-works/pi` | `packages/telemetry/src/testing/conformance.ts`, `packages/evals/src/vitest-evals/` |
| `openclaw/openclaw` | `tsconfig.package-boundary.*.json`, `packages/gateway-protocol/`, `packages/plugin-package-contract/` |
| `sst/opencode` | `bunfig.toml`, `packages/protocol/` |
| `temporalio/sdk-typescript` | `packages/workflow/src/workflow.ts` (setHandler semantics), `packages/client/src/workflow-client.ts`, `packages/activity/src/index.ts` |
| `inngest/inngest-js` | `packages/inngest/AGENTS.md`, the `step.waitForEvent` implementation |
| `openai/openai-agents-js` | package boundaries only |
| `akka/akka-core` | `akka-docs/src/main/paradox/typed/reliable-delivery.md`, `akka-actor-typed/src/main/scala/akka/actor/typed/delivery/` |
| `erlang/otp` | process and monitor docs, `lib/stdlib/src/supervisor.erl` |
| `hashicorp/go-plugin` | `docs/internals.md`, `client.go`, `runner/` |
| `capnproto/capnproto` | `doc/rpc.md`, `c++/src/capnp/rpc.capnp` |
| `nats-io/nats-server`, `nats-io/nats.docs` | `server/`, request/reply docs, JetStream acknowledgement docs |

## Messaging: five pattern sources, one engine-owned protocol

The survey is in [`research/messaging-patterns.md`](research/messaging-patterns.md). No single
project solves the whole problem, and transport success cannot prove that a terminal coding agent
observed a prompt.

| Concern | Best reference | Pattern to take |
| --- | --- | --- |
| Processing acknowledgement | Akka Typed Reliable Delivery | Only the consumer confirms processing; transport or mailbox delivery is insufficient |
| Peer death and restart | Erlang/OTP | Correlated process monitors, session incarnations, bounded restart policy |
| Granted routes | Cap'n Proto RPC | An opaque reference both designates a target and grants bounded authority |
| Local subprocess control | HashiCorp `go-plugin` | Versioned startup handshake, endpoint discovery, lifecycle ownership, explicit reattach metadata |
| Persistence and redelivery semantics | NATS Core/JetStream | Distinguish no responder, stored, delivered and consumer-acknowledged; redeliver with deduplication |

The states and routes awf built from these are in [`design/messaging.md`](design/messaging.md).
Erlang's monitor does not detect a live, wedged process; that needs progress evidence and a deadline.
These are patterns to copy into the engine's small local protocol, not reasons to add an actor
runtime or a message broker.

## earendil-works/pi

**What it is.** The closest analogue: npm workspaces, ten packages, with a wire `protocol`, a family of
interchangeable `session-backends`, and `telemetry` and `evals` as first-class packages.

**Taken.**

- A contract package at the bottom of the graph, which four of the six surveyed repos have.
- **Evals are tests, not an application**: a test runner config, a reporter, and files named
  `.eval.ts`.
- **A contract ships with the kit that proves an implementation satisfies it.**

**Rejected.** The build chain: its root `build` runs nine packages in a hand-ordered `cd` sequence,
the clearest argument for exporting `src/index.ts` and skipping the build.

**Unmined.** `telemetry/src/testing/conformance.ts` applied properly to `harness/testing`, and
`session-backends` against this project's session adapters.

## openclaw/openclaw

**What it is.** pnpm workspaces: the whole gateway is `src/`, 100+ feature folders and not a package;
`packages/` holds 23 contracts and shared libraries; `extensions/` 130+ loadable integrations.

**Taken.**

- **Splitting is reserved for what something outside must import.** It is why messaging and usage
  stay folders here.
- **`*-contract` naming makes dependency direction obvious**: a plugin depends on
  `plugin-package-contract`, never on the gateway.
- Boundaries checked mechanically, as its `tsconfig.package-boundary.*` does: here,
  `scripts/check-boundaries.ts`.

**Unmined.** `plugin-package-contract`: how a plugin declares what it can do, for adapter capability
negotiation.

## sst/opencode

**What it is.** bun workspaces plus Turborepo, thirty packages.

**Taken.** Bun workspaces are viable for a terminal-agent product of real size.

**Rejected.** Thirty packages, a team's answer to its size.

## temporalio/sdk-typescript

**What it is.** Prior art for the durable half.

**Taken.**

- **The package boundary *is* the constraint.** `workflow` is a separate package because workflow
  code runs under determinism constraints and must not be able to import the worker. That framing is
  behind `foundation.md`'s open question 1, author surface as a subpath or a package.
- **Update is the checkpoint primitive, and it is not a signal.** An Update carries an optional **validator**, returns a result to its caller through
  `WorkflowUpdateHandle.result()`, and — the decisive part, from the SDK's own implementation
  comment — **an Update with no handler is rejected at the end of the activation, while a Signal
  with no handler buffers indefinitely**. An approval nobody is listening for must fail loudly. In
  awf, `emit` refuses a name the target doesn't declare, and a declared event waits in the run's
  mailbox until a `receive` or `signal(name)` takes it: the buffering half, with no rejected one.
- **The task token is a capability, not an identifier.** An out-of-process worker completes an
  activity with an opaque token naming exactly one invocation; `wfa result` settles one slot the
  same way.

**Rejected.**

- Enforcing the author surface with a sandbox. Here it is enforced by discipline, so a subpath is
  proposed — revisit if a workflow ever reaches past it.

**Unmined.**

- **All non-determinism goes through activities.** E6 found the hard version of Temporal's central
  problem — a journal key covering the prompt but not the working tree replays a stale answer
  silently. Read this before building a journal.
- Retry policy shape, against nudges and attempts.

## inngest/inngest-js

**What it is.** pnpm; packages `inngest`, `realtime`, `otel`, `test-harness`, several `middleware-*`.

**Taken.**

- **The step API, ergonomically**: `step.run`, `sleep`, `waitForEvent` and `invoke` are the same surface
  as awf's stages, `wf.sleep`, `wf.receive` and a child workflow, with years of iteration behind it.
- **Every wait has a deadline.** `step.waitForEvent` pairs correlation with a timeout. That closes
  the unbounded-wait hole in a wait for an event without adding a new abstraction. In awf a timer
  branch in `race` or `select` bounds such a wait; `receive` takes none, as a run parks there with
  no process left.

## openai/openai-agents-js

An umbrella package re-exports, `-core` holds the provider-agnostic centre, and providers and
extensions are separate; Temporal does the same with `meta`. `agents-extensions` is a shape for
per-adapter packages, if they are ever extracted.

## Harness OTel export

**What it is.** claude's and codex's own OpenTelemetry export: [Claude Code
monitoring](https://docs.claude.com/en/docs/claude-code/monitoring-usage), [Codex OTel
config](https://developers.openai.com/codex/config-advanced). Read against: can usage come from
exported telemetry instead of session files? (2026-10-10, [[028-run-logs-and-telemetry]].)

**Taken.** Nothing: only claude and codex export, batched and lost on kill, so session files stay
the source.

**Rejected.** Usage from the export.

**Unmined.** awf's own events exported as OTel, [[030-otel-export]].

## Agent Client Protocol (ACP)

**What it is.** JSON-RPC for driving coding agents, with sessions, streamed updates, permission
requests and an explicit stop reason: [site](https://agentclientprotocol.com),
[spec repo](https://github.com/zed-industries/agent-client-protocol),
[Claude Code adapter](https://github.com/zed-industries/claude-code-acp). Read against: does it
give the turn-completion signal Herdr's ambiguous `idle` cannot, and is it a run host?

**Taken.** Nothing.

**Rejected.** ACP as *the* harness seam (2026-11-02). Driving each harness's own CLI plugs in any
harness, one without ACP support too, and keeps the native session a person can take over and
debug.

**Unmined.** An ACP adapter later, as one more host behind the run-host seam for harnesses that
speak it, with its explicit stop reason as turn-completion evidence ([[herdr-pane-settlement]]).

## Headless structured output

**What it is.** A harness returning a schema-shaped answer itself: [Codex non-interactive
mode](https://developers.openai.com/codex/noninteractive) (`--output-schema`), the [Codex
SDK](https://developers.openai.com/codex/sdk) and the [Claude Agent
SDK](https://docs.claude.com/en/docs/agent-sdk/overview). Read against: do they replace `wfa result`
for headless agents, or only duplicate it?

**Taken.** Nothing.

**Rejected.** A second result channel (2026-11-02). It performed like `wfa result` and works only
headless, while `wfa result` serves every placement.

## Candidates not read yet

The wider list is [`reading.md`](reading.md).

- **MCP** — capability negotiation at connect is the closest available model for an adapter
  declaring that it supports fork, compaction or a context read, and for the engine deciding
  fail-vs-downgrade when it does not.
