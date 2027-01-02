# Testing

How awf is checked, what each level costs, and when to run it. Costs are list-price estimates from
the run's own accounting: live checks run on subscription logins, and the estimate is what the same
tokens would cost metered, a proxy for the quota used.

## Levels

### 1. Offline — every change, free

```sh
bun run test      # ~3,500 tests, about ten minutes
bun run check     # Biome, tsc, the package boundaries
```

`bun run test` gives each test 30 s, as CI does. Plain `bun test` gives 5 s, which the lab's tests, as they
spawn awf, can pass on a busy machine; `bunfig.toml` can't set it.

No live agent runs. Harnesses are replaced by fakes: `@agentswf/harness/testing` has a fake adapter and a
fake Herdr CLI, and fake session files stand in for the harnesses' usage logs.

A workflow's own logic is tested beside it, in `workflow.test.ts`, against `agentswf/testing` ([the
testing API](../site/reference/testing-api.md)). Every example has one but `refund-desk`, which is
checked on cases with real agents. Change a workflow's test with the workflow.

Each sandbox provider has a local test, `srt.local.test.ts` and `docker.local.test.ts` under
`packages/sandbox/src/`, which runs the real provider with `sh` standing in for each agent. It is
part of `bun test`, and skipped where its provider is not installed; docker's also where the daemon
does not answer within 5 s or the default image is not built. A whole run's box (`awf run --in`) has
`srt/box.local.test.ts`, and the lab's box `packages/lab/src/lab/box.test.ts` and `e2e.test.ts`,
skipped where `srt` is not on `PATH`; when mise selects a Node without srt, put the Node that has it
first on `PATH`. Run them after changing `run-in.ts`, the srt box, or the lab's `box.ts`, `trial.ts`
or `loop-command.ts`.

Property tests, in `tests/properties/`, check a rule that must hold for any input or any order, on
generated values, with [fast-check](https://fast-check.dev). `bun test` checks the same values every
time; `bun run test:properties` takes a new seed and ten times the runs. Run it after changing what
one covers, and repeat a failure with the seed it prints. When adding one:

- Take the rule from the docs, not from the code, and generate only what a caller can give. A failure
  is as often the property's fault as the code's.
- Put a bug in the code and see the property fail. One that catches nothing isn't worth keeping.
- A bug it finds that a person would meet also gets an example test beside the code, which says what
  happened.

The harness CLIs have a test of their own, `bun run test:harness`. `tests/scripted-model.harness.ts`
is a real `awf run` of one headless agent on pi, codex and claude, each CLI pointed at a scripted
model in place of its provider: it checks what each CLI really does, its flags, output, resume,
session files, usage and awf's login checks. It fails where a CLI is not installed. CI runs it on the
versions `.github/workflows/test.yml` pins; bump them when a harness is upgraded. Cursor has no
setting for another endpoint, and a TUI agent needs Herdr, so neither is covered.
`tests/schedules.harness.ts` runs `awf schedule add` and `awf tick` the same way, on pi alone; it
takes about 70 s, as the shortest timetable is a minute.

The fakes encode what the real CLIs do today. They go stale silently; the harness CLI test catches
what the CLIs change in how they run, and the live levels what the models do.

### 2. Evals — every supported feature, live, minutes and dollars

```sh
bun run eval                        # all of them, four at a time; time and cost below
bun run eval harnesses failed-run   # only the ones named
```

`*.eval.ts` files under `tests/` start live agents and assert what they did. `bun run eval` is the
consent to spend: it sets `AWF_LIVE_EVAL=1`, which each eval requires, and runs four at a time
(`--jobs n` changes it). An eval checks that the pieces connect, not how well a model reasons. Each
runs on a cheap model where one is dependable: codex `gpt-6-luna`, pi
`openrouter/deepseek/deepseek-v4.1-flash-1017`, sandboxed pi `openai-codex/gpt-6.1-terra`, as no
OpenRouter domain or key reaches a sandbox yet. Claude runs `claude-sonnet-5-6`: on haiku, about one
eval in four failed on the model's own call rather than awf's (2026-10-01).

What each asserts is in its file, in most at the top. Most take names to run fewer, such as
`bun tests/fork.eval.ts codex 'claude>headless'`, and need `AWF_LIVE_EVAL=1` when run that way.

| Eval | Checks | Agents, time, list price |
| --- | --- | --- |
| `harnesses` | quick-check on every harness, with a follow-up in the same session, its usage and billing | 9, ~40 s, ~$0.26 |
| `host-permissions` | a claude TUI and a headless agent on the host, in a new repository with an MCP server: no question stops them, both edit, in auto mode, and no trust is saved | 2, ~30 s |
| `turn-liveness` | `wfa waiting`, repeated check-ins and release in a claude TUI agent; modes `host`, `srt`, `silent`, `timeout`, `cancel`, `lost-route` | 1–3 min each, under $1 each; host and srt together ~$0.23 |
| `messaging` | `wfa send --await-reply` wakes an idle agent and resumes the asker, on every harness | 10 each way, ~25 s, ~$0.35 |
| `tools` | workflow tools from the lesson alone, on every harness; `slow` outlasts a harness's shell limit | 9, ~1 min, ~$0.28; `slow` 3 more, ~3 min |
| `client` | `agentswf/client` from a program that pins its own `agentswf`, and the hand-over from the global `awf` | 4 turns, ~1 min, under $0.01 each |
| `coordinator` | agents report to and ask a coordinator; `--late` answers past the asker's deadline | ~$0.10 |
| `compaction` | native compaction with a focus on every harness; a headless cursor refuses | 10, ~60 s, ~$0.85 |
| `fork` | forks on every harness, across placements and after a compaction, reading the parent's cache | 44, ~2 min, ~$2.25 |
| `fan-out` | twelve codex, six claude and four cursor panes prompted together, twice | 22, ~1 min, ~$0.65 |
| `effort` | effort and `set` on every harness that takes one, against what the harness itself logged | 8, ~1 min, ~$0.95 |
| `open` | `awf open` reopens a session's copy and the session itself: headless codex, pi, cursor, agy | 4, cents |
| `calling-session` | `awf run --here` from each harness's session. Must run inside Herdr; outside it skips | 5 sessions, ~40 s, ~$0.09 |
| `minimum-review` | two reviewers in parallel in one Herdr workspace; `--dry-run` runs only its preflight, free | 2, ~20 s, ~$0.04 |
| `failed-run` | a crashed and a cancelled run keep their agents' spend in `out.json` | 2 runs, ~20 s, under $0.01 |
| `decisions` | `examples/triage` on Jev through OpenRouter. Skips without `OPENROUTER_API_KEY` | no agent, ~1 s, ~$0.0001 |
| `sandbox-srt`, `sandbox-docker` | headless agents against canaries the host planted. codex runs on gpt-6.1-terra: luna and gpt-6.2-sol declined the probe's commands | 3, ~40 s, ~$0.10–0.16 |
| `sandbox-panes-srt`, `sandbox-panes-docker` | the same probe in terminal panes | 3, ~50 s, ~$0.12–0.16 |
| `sandbox-agy` | agy in srt, headless and in a pane, signs in and has no web search. Needs srt | 2, ~40 s, on its plan |
| `skills` | each agent uses its own probe skill and sees no other. Needs srt, and `CURSOR_API_KEY` for the sandboxed cursor | 6, ~40 s, ~$0.08 |
| `run-sandbox`, `run-sandbox-docker` | `awf run --sandbox` holds agents that name no sandbox | 3; srt ~1 min, ~$0.05–0.17; docker ~1½ min, ~$0.12–0.16 |
| `lab-cases` | an awf-lab case whose agent calls a tool with a mocked module. Needs srt and `CLAUDE_CODE_OAUTH_TOKEN` | 1, ~10 s, ~$0.002 |
| `lab-box` | the same case with its whole trial in awf-lab's box. Needs srt and a codex login | 1, ~10 s, under $0.01 |

A sandbox eval fails, saying why, where its provider cannot run, so a sandbox regression cannot pass
unseen. awf reads a key from the environment, else from the project's `.env`; Bun loads no `.env`
itself (`bunfig.toml`). Copy `.env` into a worktree.

Not covered live, on purpose: races between deadlines, admission, check-ins and cleanup stay in
deterministic offline tests. The lab's graders, `--against` and loop run live only by hand, on
`examples/refund-desk` ([before a release](#when-to-run-what)).

Each eval prints a JSON summary on stdout, with `ok` and `estimateUsd` — a failed one too — and the
run's accounting on stderr. It exits non-zero when an assertion fails and keeps its artifacts under
the system temp directory. Ctrl-C stops the running eval's agents as `awf run` would, and the runner
then starts no other.

Agents reach the engine through a launcher under `/tmp` (`CONTROL_PLANE_ROOT`), not the system
temp dir: cheap models mistyped the long macOS path. A host whose `/tmp` is read-only cannot run
agents yet.

### 3. Smoke — by hand, when you want to see one harness answer

```sh
bun awf run tests/workflows/quick-check/workflow.ts -- codex
```

What the `harnesses` eval runs, without assertions: the answers print on stdout.

### 4. Acceptance — a real workload, dollars

Catalogue review over a real diff: 19–21 agents, 8–14 min, $4–7. The workflow is
`examples/catalogue-review/`; its `review.ts` has a small catalogue, and the one an acceptance run
reads lives outside this repository. Run it only when a story's acceptance says so,
as story 002 did to check accounting against the session files.

## When to run what

- **Every change:** level 1. The pre-commit hook runs Biome only; run the rest yourself.
- **Before a story goes to human review, or after upgrading Herdr or a harness CLI:** `bun run
  eval`, all of it. Record the date, outcome and cost in the story.
- **While working on one area:** the matching eval: `harnesses` for an adapter, liveness or a
  usage reader; `minimum-review` for panes, the control plane or the result channel; `failed-run` for
  run lifecycle, cancellation or accounting; `lab-box` for `run-in.ts` or the srt box. `awf runs`, `awf logs` and the
  activity readers have none: run `tests/workflows/quick-check` on the harness you changed, headless
  and in its TUI (`-- pi pi-tui`), and in another shell follow it with the `awf logs` its first line
  names, then `--after {cursor} --wait 90s` as each page says. Pane layout has none either, as its
  result is what a person sees: run
  `awf run tests/workflows/pane-layout/workflow.ts --workspace origin --keep-panes always` from a
  Herdr pane and look (three codex luna agents, a few cents).
- **Before a release:** level 1, then `bun run eval`, then `bun run release --dry-run`, which packs
  every package and checks what it holds. For the lab, from `examples/refund-desk`, with `awf-lab`
  as `bun ../../packages/lab/src/cli.ts`:
  - free: `awf-lab config` loads every `target.ts`, `grading.ts` and the config, and
    `awf-lab case check` reads every key and grades each known good record; `bun test` runs both;
  - live, a few cents on Haiku: `awf-lab run --dataset decide --cases day-30`, a stubbed stage and
    `stopAfterStage`; `awf-lab run --dataset refunds --cases damaged-mug`, the fakes, a code grader
    and the tone grader workflow; `awf-lab run --dataset tricky --cases two-mugs`, the lab's box
    and run facts. Each must pass, exit 0; the same command again must reuse its trial;
  - only when `loop.ts`, `loop-command.ts`, `loop-code.ts` or the proposer's box changed:
    `awf-lab loop run desk --budget 3`, about $2 by the story's runs, checking the try ran and was
    decided, not that it was kept.
- **Level 4:** only when a story names it.

## Adding an eval

- Name it `*.eval.ts` under `tests/`, and refuse to start without `AWF_LIVE_EVAL=1`. `bun run eval`
  picks it up.
- Use the cheapest model that exercises the feature.
- Go through `awf run` (`runOperatorCli`) where possible, so the operator runtime and the record
  are what is tested. Use `runWorkflow` only when the eval must observe the harness from inside.
- Assert outcomes from the record, not from prose.
- Keep the checks a pure function of what the runner gathered, and unit-test it, as
  `tests/sandbox-probe.test.ts` and `tests/minimum-review-eval.test.ts` do.
- End stdout with a JSON object holding `ok` and `estimateUsd`, and say in the file's header what a
  run costs.
