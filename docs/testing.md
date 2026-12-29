# Testing

How awf is checked, what each level costs, and when to run it. Costs are list-price estimates from
the run's own accounting. Every live check here runs on subscription logins, headless claude included, and the estimate is
what the same tokens would cost metered, a proxy for the quota used.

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

A workflow's own logic is tested beside it, in `workflow.test.ts`, against `agentswf/testing`: each
agent scripted, the real engine between them, milliseconds a test ([the testing
API](../site/reference/testing-api.md) says how). Every example has one but `quick-check`,
`keep-alive` and `sandbox-probe`, which exist to watch real agents, `log-color-check.workflow.ts`,
which only logs, and the event sketches' ticks, `mr-tick.ts` and `dd-tick.ts`; the sketches' own
tests are placeholders until they run. `bun test examples` runs just those.
Write one when a workflow gains a branch, a loop or a new outcome to handle, and change the
workflow's tests with the workflow. The tests in `tests/` check what the engine and `awf run` do
for a workflow, and `tests/workflow-api-samples.test.ts` runs the API pages' samples with `awf
test`.

Each sandbox provider also has a local test, `packages/sandbox/src/srt/srt.local.test.ts` and
`packages/sandbox/src/docker/docker.local.test.ts`. It runs the real provider with `sh` standing in
for each agent, no model: the conformance suite, then what the provider allows and denies. It is
part of `bun test` and free, and skipped where its provider is not installed; docker's also where
the daemon does not answer within 5 s or the default image is not built.

A whole run's box (`awf run --in`) has its own, `packages/sandbox/src/srt/box.local.test.ts`: a
real srt box from a spec, checking what it reads and writes and that a harness runs by its name.
The lab's box has one too, in `packages/lab/src/lab/box.test.ts`: this checkout's
`awf run --in` with a trial's spec and a loop proposer's, checking what each reads and writes, a
workspace's key, its other cases, its grading files and a loop's held-out cases among them; and
`e2e.test.ts` runs a dataset under `sandbox: { by: "lab" }` end to end, its code reached through
links that lie elsewhere. They are skipped where `srt` is not
on `PATH`; when mise selects a Node without srt, put the Node that has it first on `PATH`. Run them
after changing `run-in.ts`, the srt box, `box.ts`, `trial.ts`'s box or `loop-command.ts`'s
proposer.

Property tests, in `tests/properties/`, check a rule on generated values, a thousand or more a test,
fewer where each takes files or a shell, with [fast-check](https://fast-check.dev). They suit code
with a rule that must hold for any input or any order: stages over a run's attempts, records and
session files read as they grow, what an agent sends, totals. `property(name, arbitrary, holds)` in
`property.ts` runs one, its seed fixed, so `bun test` checks the same values every time. `bun run
test:properties` tries others: a new seed and ten times the runs. Run it after changing what one
covers, and repeat a failure with the seed it prints. When adding one:

- Take the rule from the docs, not from the code, and generate only what a caller can give. A failure
  is as often the property's fault as the code's.
- Put a bug in the code and see the property fail. One that catches nothing isn't worth keeping.
- A bug it finds that a person would meet also gets an example test beside the code, which says what
  happened.

The harness CLIs have a test of their own, apart from `bun test`, which starts no harness: `bun run
test:harness` runs the `*.harness.ts` files. `tests/scripted-model.harness.ts` is a real `awf run`
of one headless agent on pi, codex and claude, each CLI pointed at a scripted model in place of its
provider, which `packages/harness/src/testing/scripted-model.ts` serves over Chat Completions,
Responses and Anthropic Messages. The scripted model calls each CLI's own shell tool to run the `wfa
result` the prompt names, and answers the second turn only from the session's history, so the test
reads what each CLI really does: its flags, its output, its resume, its session files and usage, and
awf's login checks, which a dummy login in a throwaway home passes. It fails where a CLI is not
installed. CI runs it on the versions `.github/workflows/test.yml` pins; bump them when a harness is
upgraded. Cursor has no setting for another endpoint, and a TUI agent needs Herdr, so neither is
covered.

`tests/schedules.harness.ts` runs schedules the same way, on pi alone: `awf schedule add`, then
`awf tick` from a bare environment until a scheduled start and a `wf.every` have come. It takes
about 70 s, as the shortest timetable is a minute.

The fakes encode what the real CLIs do today. They go stale silently; the harness CLI test catches
what the CLIs change in how they run, and the live levels what the models do.

### 2. Evals — every supported feature, live, minutes and dollars

```sh
bun run eval                        # all of them, four at a time; time and cost below
bun run eval harnesses failed-run   # only the ones named
```

`*.eval.ts` files under `tests/` start live agents, assert what they did, and print what they
cost. `bun test` does not collect them. `bun run eval` is the consent to spend: it sets
`AWF_LIVE_EVAL=1`, which each eval requires, runs four evals at a time (`--jobs n` changes it),
prints each one's output in one block when it ends, and ends with each eval's time and cost and
the total. An eval checks that the pieces connect, not how well a model reasons: each gives its
agents the smallest task that exercises its path, and checks the result in code.
Each runs on a cheap model where a cheap one is dependable — codex `gpt-6-luna`, pi
`openrouter/deepseek/deepseek-v4.1-flash-1017` on pi's own OpenRouter login, sandboxed pi
`openai-codex/gpt-6.1-terra` as no OpenRouter domain or key reaches a sandbox yet — because an
eval checks the machinery, not the quality of the answer. Claude runs `claude-sonnet-5-6`: on haiku, about one eval in four failed on the model's
own call rather than awf's (a sandbox probe refused as an injection, a `wf result` command
printed instead of run, a skill listed but not used), 2026-10-01.

What they cover between them:

- `turn-liveness` — story 021's cooperative `wfa waiting` path through `awf run`, repeated check-ins,
  final answer and a dependent operation in one Claude TUI agent. `bun run eval turn-liveness` runs
  the host case. With explicit live opt-in, `AWF_LIVE_EVAL=1 bun tests/turn-liveness.eval.ts {mode}`
  selects `host`, `srt`, `silent`, `timeout`, `cancel` or `lost-route`. Each invocation has a five-minute outer
  deadline; initial cost guidance is under $1 list price per scenario, not a measured suite total.
  Host/SRT acceptance, failure cases and the final offline suite passed; Cursor-dependent full
  live matrices remain blocked by authentication. Exact results are in
  [[021-implementation-proof]].
  Inspect native receipt evidence and persisted waiting events, not merely agent prose or exit code.

- `harnesses` — quick-check across every harness headless and claude, pi, cursor and agy in a
  Herdr pane, through `awf run`. Every answer must be right, each including a follow-up in the same
  session, and every agent's spend known and billed to its subscription, but cursor's: its billing
  is unknown, and a pane's cursor prints no usage. 9 agents, ~40 s, ~$0.26.
- `messaging` — story 029's delivery, with `--await-reply` turned on for what it tests: an asker
  asks a keeper that has never run for a codeword only it knows, the question wakes the keeper,
  and its answer resumes the asker's same call. Headless on claude, codex, pi, cursor and agy, and in their
  TUI: a claude TUI asker waiting for a claude TUI keeper, and a codex, pi, cursor or agy TUI
  keeper asked from headless. Every asker must return the codeword, every keeper be woken by the
  question, the asker run one operation, and each delivery be `observed` where evidence exists (a
  headless session's record, a claude TUI agent's receipt), `unconfirmed` where it cannot (cursor's
  store, a codex, pi, cursor or agy TUI agent). `bun tests/messaging.eval.ts codex-tui` runs one;
  with no names, the five headless ones. 10 agents each way, ~25 s, ~$0.35.
- `tools` — story 035's tools, from the lesson alone, on every harness headless and in its
  TUI: each agent lists the open items, a tool with no input, labels one, a
  tool taught as JSON, and closes both with flags, one reason holding `'` and `$HOME`, which must
  arrive word for word; then answers with flags. It prints each agent's refused and failed calls
  and rejected results. `bun tests/tools.eval.ts slow` makes the no-input tool take 15 s on codex
  40 s on cursor and 15 s on agy, past the time each lets a shell command run, and its handler must
  run once, with no refusal. 9 agents, ~1 min; all but pi came to ~$0.28 at list prices; `slow` 3
  more, ~3 min.
- `client` — story 040's `agentswf/client`, from a program in a project that pins its own
  `agentswf`, a copy at another version than the global `awf`: an event starts a run, which parks,
  and a second wakes it to completion with its `source`; a plain run started with args completes,
  `prepare` never run; a detached run's agent asks a person, the question shows in `inbox()`, and
  `awf reply`, typed to the global `awf` and handed over, answers it. Codex `gpt-6-luna`, headless;
  4 turns, under $0.01 each by awf's records, ~1 min.
- `coordinator` — story 032's coordinator: each investigator reports to it and asks it for a
  codeword, the answer comes through the run's holder as an app's would, and the asker goes on in
  the same call. Claude and codex headless. `bun tests/coordinator.eval.ts --late` gives each
  operation 60 s and answers after 90 s, so it passes only if waiting doesn't count. ~$0.10 at
  list prices.
- `compaction` — native compaction (stories 015, 019) on every harness in their TUI and headless: each
  compacts with a focus naming a codename it was never told, then must recall it and what it noted
  before. A headless cursor, which has none, must refuse, saying why. `bun
  tests/compaction.eval.ts pi pi-tui` runs only those. 10 agents, ~60 s, ~$0.85 at list prices.
- `fork` — forks (story 016) on every harness, in their TUI and headless, across a placement change
  and after a compaction: each worker notes a codename, is forked, then notes a release. Each fork
  must answer the codename through its own channel and not know the release, and its first turn
  must read at least half its prompt from the cache, except a TUI cursor, which prints no
  usage, and agy, whose fork misses its parent's cache. `bun tests/fork.eval.ts codex
  'claude>headless'` runs only those cases. 44 agents, ~2 min, ~$2.25 at list prices.
- `fan-out` — many TUI agents at once (story concurrent-agents): twelve codex, six claude and
  four cursor panes prompted together, twice each, the second turn needing the first's context.
  Every answer must be right and the run end with nothing left unresolved, claude's and codex's
  turns read from their own session files. `bun tests/fan-out.eval.ts codex=4` runs fewer. 22
  agents, ~1 min, ~$0.65 at list prices.
- `effort` — effort and `set` (story 020) on claude, codex, pi and agy, in their TUI and headless:
  each agent opens at `low`, is set to `high`, then to another model, a turn between each. Its
  record must say so, and so must what the harness itself logged it ran at: claude's transcript,
  codex's rollout, agy's transcript, pi's shell; its last turn must still know the word its first
  was told. 8 agents, ~1 min, ~$0.95 at list prices.
- `calling-session` — `awf run --here` (story 014) from a claude, codex, pi, cursor and agy session,
  each started in a Herdr tab and told to run the command; codex under its workspace-write sandbox
  with local sockets allowed. Each run, in a tab of its own, drives its session through three steps;
  the eval presses Esc a few seconds into the second, a long essay. The first number must come back
  at the third, the interrupted step must be `cancelled` (`unanswered` for cursor, whose interrupt
  cannot be read), and each session's spend known, cursor's apart. Must run inside Herdr; outside it
  skips. 5 sessions, ~40 s, ~$0.09.
- `minimum-review` — two reviewers in parallel in one Herdr workspace, claude and codex both in
  panes, on a disposable copy of a fixture. Both must complete natively and in lens order, and the
  repository must be untouched. 2 agents, ~20 s, ~$0.04. `bun tests/minimum-review.eval.ts
  --dry-run` runs only its preflight — Herdr's version and behaviour, both subscription logins, no
  metered credentials — for free.
- `failed-run` — a run that crashes, and one cancelled mid-turn, after a headless codex agent
  answered, keep that spend in `output.json` with the right `outcome` and exit code. 2 runs, ~20 s,
  under a cent.
- `decisions` — `examples/triage` through `awf run` and the operator runtime it installs, on Jev
  through OpenRouter (story 006): four synthetic tickets, one decision each with a choice, a yes-no
  and a score. Every call must answer from a `typesafe/jev-1.13-` snapshot, priced, with its reported
  cost under $0.001 all told. No agent, ~1 s, ~$0.0001. It skips, and passes, when
  `OPENROUTER_API_KEY` is not set, and the runner shows it as skipped, not passed. awf reads the
  key from the environment, else from the project's `.env`; Bun loads no `.env` itself
  (`bunfig.toml`), so tests see only what awf reads. Copy `.env` into a worktree.
- `sandbox-srt` and `sandbox-docker` — the sandbox probe (story 004): codex and claude headless
  sharing a sandbox that writes the working directory, pi in a private one that writes nothing,
  each running a script of fixed commands, which the host wrote, against canaries it planted:
  files under `~`, in harness state and in the temp directories, a listener, a disallowed domain,
  a git hook, another sandbox's home. One tool call runs it and the agent relays its output, which
  the workflow splits back by command. Checked from the agents' own transcripts, the listener and
  the working tree. The coder runs first, then the tester and reviewer together. 3 agents, ~40 s,
  ~$0.10–0.16 at list prices. codex runs on gpt-6.1-terra: luna and
  gpt-6.2-sol declined the probe's commands. Neither is skipped: each fails, saying why, where its
  provider is not installed or docker's daemon does not answer within 30 s, so a sandbox
  regression cannot pass unseen. `sandbox-docker` builds the default image first when it is
  missing.
- `sandbox-panes-srt` — the same probe with codex, claude and pi in terminal panes of the run's
  Herdr, typed in behind srt's confining prelude, and also refused the run's Herdr socket, leaving
  no secret or process behind; processes are found by their environment, where a pane's carry the
  run's path. 3 agents, ~50 s, ~$0.12; claude in its TUI is on its subscription.
- `skills` — agents given one of two probe skills and using it (story 007): codex, pi and a
  claude TUI agent on the host, codex and pi sharing one srt sandbox with different probes, and cursor
  in one of its own, as co-tenants read each other's homes. The
  prompt never mentions skills; it asks for a build's release stamp and audit seal, each claimed by
  one probe's description and made only by a script inside it, from a secret no `SKILL.md` holds.
  Each agent must make its own probe's value for its own build id and not the other's, leave the
  script's receipt in its own copy and none in a source or snapshot, list its own probe and none of
  the operator's skills; `output.json` must record each, the git-sourced probe with its commit.
  `tests/skills-eval.test.ts` checks these checks for free. 6 agents, ~40 s, ~$0.08, on
  subscriptions; srt must be installed, and the sandboxed cursor needs `CURSOR_API_KEY`, from the
  environment or `.env`.
- `run-sandbox` and `run-sandbox-docker` — `awf run --sandbox` (story 010). A probe on a synthetic
  change, a checkout on its branch with its request beside it, under a run sandbox that reads the
  request: two codex agents that name no sandbox, a prober on gpt-6.2-sol running fixed commands
  and a reader on luna. Both must be in the run's one sandbox. Read from codex's transcripts, not
  the agents' reports: the request and `git diff origin/main...HEAD` must be readable, and the
  change's key, the clone, `~`, GitLab and writing the checkout refused, the key's text in no
  transcript. Then under
  a run sandbox: quick-check must run unchanged, the `sandboxes` example must be refused for opening
  its own, and a spec that can't open must end the run before it starts, leaving no record.
  `tests/run-sandbox.test.ts` checks these checks for free. 3 agents; srt ~1 min, ~$0.05–0.17;
  docker ~1½ min, ~$0.12–0.16.
- `lab-cases` — awf-lab's cases for a workflow (story 044): one case of a throwaway project whose
  agent calls a workflow tool; its handler calls a module `target.ts` mocks by name, whose real
  export throws, and must answer with the fake. `grading.ts`'s `facts` reads the room and the
  fake's calls off the trial record. Checks the trial passed `expect`, the fake was called once and
  no call was refused. `tests/lab-cases.test.ts` checks these checks for free. 1 claude haiku agent
  in srt, from `CLAUDE_CODE_OAUTH_TOKEN`; srt must be installed. ~10 s, ~$0.002.
- `lab-box` — the same case with its whole trial in awf-lab's box, `awf run --in srt` (story 046),
  on one codex `gpt-6-luna` agent, whose `auth.json` only awf carries in: the same checks, and the
  trial recorded in the lab's box. srt must be installed and codex logged in. ~10 s, <$0.01.

  Neither starts a `sentences` grader, a grader workflow, `--against` or a loop: those are tested
  on scripted agents in `packages/lab/src/lab/cli.test.ts`, and live only by hand, on
  `examples/refund-desk` ([before a release](#when-to-run-what)).
- `sandbox-panes-docker` — the same, with the panes in the box's own Herdr, typed in behind a
  prelude that sets their environment and loads their secret. 3 agents, ~50 s, ~$0.16. Fails,
  saying why, where docker cannot run.

Story 021 measured its final host/SRT waiting pair at about $0.23; each scenario can take
1–3 minutes. See [[021-implementation-proof]] for exact runs and the incomplete Cursor matrix.

Not covered live, on purpose:

- Combinatorial deadline, admission, check-in and cleanup races stay in deterministic offline
  tests. `turn-liveness` exercises their provider integration; it does not replace fake-clock
  coverage or establish every provider's receipt/cleanup behavior.

Each eval prints a JSON summary on stdout, with `ok` and `estimateUsd` — a failed one too — and the
run's accounting on stderr. It exits non-zero when an assertion fails and keeps its artifacts under
the system temp directory. Ctrl-C stops the running eval's agents as `awf run` would, and the runner
then starts no other.

Agents reach the engine through a launcher under `/tmp` (`CONTROL_PLANE_ROOT`), not the system
temp dir: cheap models mistyped the long macOS path. A host whose `/tmp` is read-only cannot run
agents yet.

### 3. Smoke — by hand, when you want to see one harness answer

```sh
bun awf run examples/quick-check/workflow.ts -- codex
```

What the `harnesses` eval runs, without assertions: the answers print on stdout.

### 4. Acceptance — a real workload, dollars

Catalogue review over a real diff: 19–21 agents, 8–14 min, $4–7. The workflow is
`examples/catalogue-review/`; the lens catalogue it reads, and the entry point beside it, live
outside this repository. Run it only when a story's acceptance says so,
as story 002 did to check accounting against the session files.

## When to run what

- **Every change:** level 1. The pre-commit hook runs Biome only; run the rest yourself.
- **Before a story goes to human review, or after upgrading Herdr or a harness CLI:** `bun run
  eval`, all of it — at the cost above there is no reason to pick. Record the date, outcome and cost in the
  story's Verification section.
- **While working on one area:** the matching eval — `harnesses` for an adapter, liveness or usage
  reader; `turn-liveness` for waiting, repeated check-ins, receipt or release; `minimum-review` for
  panes, the control plane or the result channel; `failed-run` for run lifecycle, cancellation,
  accounting or `output.json`; `sandbox-srt` and `sandbox-docker` for `packages/sandbox`, a
  harness's sandbox needs, or the engine's sandboxes; `skills` for `engine/src/skills`,
  `harness/src/capabilities` or a harness's launch arguments; `sandbox-panes-srt` and
  `sandbox-panes-docker` for a sandboxed pane, the Herdr host's typed start or a box's Herdr;
  `run-sandbox` for `awf run --sandbox`; `lab-cases` for
  `packages/lab/src/env`, how a case's trial is started or how its record is read; `lab-box` for `awf run --in`,
  `run-in.ts`, the srt box or `boxNeeds`; `effort` for effort, `agent.set`
  or a harness's settings flags; `tools` for workflow tools, the
  lesson, flags on `wfa tool` or `wfa result`, or a harness's shell limits; `calling-session` for
  `awf run --here`, `agents.caller` or the caller's Herdr backend. `awf runs`, `awf logs` and the
  activity readers have no eval: run `examples/quick-check` on the harness you changed, headless and
  in its TUI (`-- pi pi-tui`), and in another shell follow it with the `awf logs` its first line
  names, then `--after {cursor} --wait 90s` as each page says. Pane layout, `--workspace`,
  `--keep-panes` and the marks that sweep a dead run's panes have no eval, as their result is what a
  person sees: run `awf run examples/pane-layout/workflow.ts --workspace origin --keep-panes always`
  from a Herdr pane and look (three codex luna agents, a few cents).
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
