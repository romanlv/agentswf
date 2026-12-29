# awf

An engine that runs workflows made of coding agents. Read
[`docs/foundation.md`](docs/foundation.md) before changing anything structural — it is the
argument behind every boundary here, and this file only restates the parts an agent needs at
the keyboard.

## The rule that matters

**The scarce resource here is design, not code.** A coding agent writes any of this competently
and fast. What it does not do reliably is pick the seams. Completeness is not a goal of this
repository, and feature count is not a measure of it.

So: prefer a smaller surface that is right to a larger one that is plausible. If a change makes
something easy to build but hard to change later — a published type, a record format, a stage
gate — say so and stop. Those cost minutes to fix in a document and months to fix in a shipped
interface.

Anything not yet built is deliberate. Check `docs/foundation.md` §10 before adding it; it says
what would have to happen first.

## Names

The project is agents.wf; its packages are `@agentswf/*`, each named for its directory, and a
workflow imports `agentswf/workflow`. The commands are `awf` for the operator and `wfa` for an
agent, a workflow names its context `wf`, and what `awf` owns at run time keeps its name (`.awf/runs`, `AWF_*`, `awf-lab`). The
rule is in `docs/foundation.md`'s naming note and ADRs 0005 and 0013.

## Where things go

| Package | Owns |
| --- | --- |
| `packages/agentswf` | the published `agentswf`: the `awf` bin, `agentswf/workflow`, `agentswf/definitions` and `agentswf/testing` |
| `packages/contract` | types, schema, record formats. **Pure — no I/O, no `Bun.*`, no `node:`** |
| `packages/definitions` | reading the `.md` files agents and routers are defined in, published as `agentswf/definitions`; imports contract only |
| `packages/harness` | driving one coding agent: adapters, liveness, usage extraction |
| `packages/engine` | the runtime: run-directory I/O, result slots, and the local control plane; `src/accounting` prices and sums finished runs; `src/agent-cli` is the agent's `wfa` command |
| `packages/sandbox` | sandboxes a workflow opens: the provider seam, resolution, and the providers; imports contract only |
| `packages/lab` | evaluating workflows against cases with known answers, `awf-lab`: `src/env/` (`@agentswf/lab`, runs in a trial's process), `src/lab/` (`run`, `score`, `report`, `loop` and the rest), `src/help/` (each command's help), `src/shared/` (what the rest build on); a consumer of the engine |
| `examples/` | scenario workflows, written against the author surface and pure schema authoring libraries; `examples/site/` holds the site's samples. Each is one case a newcomer can run and follow; a workflow that only checks awf goes in `tests/workflows/` |
| `tests/workflows/` | the workflows awf's own evals and tests drive |
| `site/` | the agents.wf site, VitePress. Standalone, not a workspace: `cd site && bun install && bun run build`; CI publishes it when a release is published, and `bun run deploy-site` asks CI to publish it from main. Its writing rules are `site/AGENTS.md` |
| `experiments/_archive/` | E1–E3 and E5 raw results, the evidence behind `docs/findings/`. Never edited |
| `docs/status.md` | what runs today and what is next. Update it when a story or stage changes state |
| `CHANGELOG.md` | what changed for someone who runs or writes workflows. A change they would notice adds its line under Unreleased in the same commit; `bun run release prepare {version}` dates it |
| `docs/testing.md` | the test levels, from free to live, what each costs, and when to run it |
| `docs/findings/` | what the measurements settled. Cite it; edit it only to record a new measurement |
| `docs/reference.md` | surveyed repositories: what was taken, rejected, still unmined |

Seven boundaries, enforced by `bun run scripts/check-boundaries.ts`:

1. `contract` imports nothing, performs no I/O, and uses no runtime-specific API.
2. `engine/src/accounting` imports contract only, performs no I/O, and uses no runtime-specific API.
3. `engine/src/agent-cli`, the `wfa` command, imports contract and itself only, and performs no run-directory I/O.
4. `definitions` imports contract only, with `typebox` and `yaml`. `sandbox` imports contract only. harness and engine import its seam, `@agentswf/sandbox`, and their tests `@agentswf/sandbox/testing`; only `engine/src/operator-runtime.ts` imports a provider, and no provider imports another. The same holds for decision providers in `engine/src/decisions/`: only `operator-runtime.ts` imports `openrouter`, and only tests import `fake`. `engine/src/workflow-testing/`, the second composition root a workflow's tests run on, imports the fakes, `@agentswf/harness/testing` and `@agentswf/sandbox/testing/fake`, and never `bun:test` (ADR 0006).
5. `lab` imports, of the `@agentswf` packages, contract only, and runs workflows through a folder's own `awf run`, never by linking the engine or a harness; `@agentswf/lab` is the entry that runs inside a trial's process, in a project, and imports `agentswf/workflow` and `bun:test` there. `src/` imports only itself, `src/shared/` nothing of the rest, and it names no word of one workflow's domain (`mail`, `review`, `finding`). Its formats stay pure outside the files that do I/O.
6. `examples/`, and `tests/workflows/` with it, imports `agentswf/workflow`, `agentswf/definitions` and approved pure schema libraries, as an author's workflow does — never an `@agentswf/*` package. A workflow's test beside it, `*.test.ts`, also imports `agentswf/testing` and may use runtime built-ins. A program that drives runs, `*.driver.ts`, imports `agentswf/client` and may use runtime built-ins. A workflow's cases, under `evals/`, also import `@agentswf/lab` and may use runtime built-ins.
7. A cross-package import must be a declared dependency, not just a hoisted symlink.

## Working here

```sh
bun install
bun run test              # deterministic: starts no harness, no cost; `bun test {path}` for a few
bun run test:harness      # the real harness CLIs on a scripted model; needs pi, codex and claude
bunx tsc --noEmit
bun run scripts/check-boundaries.ts
bun run check             # Biome lint and format check, tsc, and the boundaries
bun run format            # Biome: format, organize imports, apply safe fixes
bun run eval              # live agents on cheap models; docs/testing.md has the cost
```

`bun install` points `core.hooksPath` at `.githooks`, whose pre-commit runs Biome's safe fixes on the
staged files and stages the result; what it cannot fix blocks the commit. Biome skips `docs` and fixtures. A lint rule is suppressed only at its
site, with a `biome-ignore` comment saying why.

`*.harness.ts` is any test that starts a real harness CLI. It is free, excluded from `bun test`, and
run by `bun run test:harness`; CI runs both.

`*.eval.ts` is anything that spends money on live agents. It is excluded from `bun test` and
run explicitly: `bun run eval` runs them all. [`docs/testing.md`](docs/testing.md) says which live check
to run when, and what each costs.

Comments are sparse: one only for non-obvious intent, a trade-off, or a constraint the code
cannot express. Never restate the code or narrate a change.

A commit is a logically complete piece of work: a task done, a fix, a doc revision the user has
settled. While a doc or a change is still being worked on with the user, edit it in the working tree
and leave it uncommitted; commit once the piece is done or the user asks.
