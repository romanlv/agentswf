# awf

An engine that runs workflows made of coding agents. Read
[`docs/foundation.md`](docs/foundation.md) before changing anything structural: it is the
argument behind every boundary here.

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

The project is agents.wf; its packages are `@agentswf/*`, each named for its directory. `awf` is
the operator's command and `wfa` an agent's, a workflow names its context `wf`, and what `awf` owns
at run time keeps that name (`.awf/runs`, `AWF_*`, `awf-lab`). ADRs 0005 and 0013 say why.

## Where things go

| Path | Owns |
| --- | --- |
| `packages/agentswf` | the package users install: the `awf` bin and the `agentswf/*` entries, re-exported from the packages below |
| `packages/contract` | types, schema, record formats, the author surface. Pure: no I/O, no `Bun.*`, no `node:` |
| `packages/definitions` | reading the `.md` files agents and routers are defined in |
| `packages/harness` | driving one coding agent: adapters, liveness, usage extraction |
| `packages/engine` | the runtime: run-directory I/O, result slots, the local control plane; `src/accounting` prices finished runs, `src/agent-cli` is `wfa` |
| `packages/sandbox` | sandboxes a workflow opens: the provider seam and the providers |
| `packages/lab` | `awf-lab`: evaluating workflows on cases with known answers; a consumer of the engine |
| `examples/` | workflows a newcomer can run and follow, one case each; `examples/site/` holds the site's samples |
| `tests/workflows/` | workflows that only check awf |
| `site/` | agents.wf, a standalone VitePress project; its writing rules are `site/AGENTS.md` |
| `docs/` | for contributors: `status.md` (open work, known gaps), `testing.md` (what each check costs), `design/`, `adr/`, `stories/`, `findings/` (what was measured: edit one only to record a new measurement) |
| `experiments/_archive/` | the raw rows behind `docs/findings/`. Never edited |

`bun run scripts/check-boundaries.ts` enforces who may import whom. What it protects:

- `contract`, `engine/src/accounting` and `engine/src/run-policy` do no I/O and use no runtime API.
- `wfa` (`engine/src/agent-cli`) reaches the engine only over the wire, never the run directory.
- Only `engine/src/operator-runtime.ts` imports a real sandbox or decision provider.
  `engine/src/workflow-testing/` is the second composition root, on fakes, and never imports
  `bun:test` (ADR 0006).
- `lab` runs workflows through a folder's own `awf run`, never by linking the engine or a harness,
  and names no word of one workflow's domain (`mail`, `review`, `finding`).
- `examples/` and `tests/workflows/` import `agentswf/*`, never an `@agentswf/*` package, but for
  `@agentswf/lab` in a workflow's `evals/`.
- A cross-package import is a declared dependency, not a hoisted symlink.

## Working here

```sh
bun install
bun run test              # free, starts no harness; `bun test {path}` for a few
bun run test:harness      # the real harness CLIs on a scripted model; needs pi, codex and claude
bun run check             # Biome lint and format check, tsc, and the boundaries
bun run format            # Biome: format, organize imports, apply safe fixes
bun run eval              # live agents on cheap models; docs/testing.md has the cost
```

`bun install` sets a pre-commit hook that applies Biome's safe fixes; what it cannot fix blocks the
commit. Suppress a lint rule only at its site, with a `biome-ignore` comment saying why.

`*.harness.ts` starts a real harness CLI and is free; `*.eval.ts` spends money on live agents. `bun
test` runs neither. [`docs/testing.md`](docs/testing.md) says which to run when.

A change someone who runs or writes workflows would notice adds its line under Unreleased in
`CHANGELOG.md`, in the same commit. A story that changes state updates `docs/stories/README.md`,
and `docs/status.md` where it names that story or a gap the story closes.

Comments are sparse: one only for non-obvious intent, a trade-off, or a constraint the code
cannot express. Never restate the code or narrate a change.

A commit is a logically complete piece of work: a task done, a fix, a doc revision the user has
settled. While a doc or a change is still being worked on with the user, leave it uncommitted;
commit once the piece is done or the user asks.
