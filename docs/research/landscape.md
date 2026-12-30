# Landscape: other engines for workflows of coding agents

Checked 2026-10-08, from source (shallow clones, read but not run), with star counts of that day.
Session managers and kanban boards that run agents side by side, with no workflow over them, are in
[`reading.md`](../reading.md#parallel-coding-agent-tools).

awf was the only one where all of these held together:

- The workflow is ordinary TypeScript with its own control flow, not a declared graph or a plan.
- The workers are the vendors' own terminal agents, in a pane or headless.
- An agent returns a typed result through a command in its session, `wfa result`. Every other project
  parses the agent's final text or relies on an SDK's structured output.
- A workflow's tests run on fakes. The others offer dry runs and stubbed routing checks.
- Workflows are evaluated against cases with known answers.

None is a moat on its own.

| | Authoring | Agents | Result | Resume |
| --- | --- | --- | --- | --- |
| **Archon** | YAML DAG + expression language | Claude Agent SDK, `codex app-server`, Pi SDK | JSON Schema, SDK-enforced; text splice `$node.output.x` | skips completed node ids |
| **Smithers** | Effect-TS static plan | its own API loop; Claude via SDK | final text parsed, correction re-prompts | journal; rewind, fork, replay |
| **MS Conductor** | YAML + Jinja2 routes | Copilot SDK, Anthropic API, Claude Agent SDK | `output:` schema, recovery prompts | checkpoint on failure |
| **pi-crew** | `.dwf.ts`, ordinary control flow | `pi` child processes only | final text regex + TypeBox | reruns, restores only `ctx.vars` |
| **Bernstein** | YAML phases and nodes | 50+ CLI adapters | completion signals + artifact JSON | first unfinished node |

## The projects

- **[Archon](https://github.com/coleam00/Archon)** (23.6k★, MIT, Bun). Workflows in
  `.archon/workflows/*.yaml`. Its authoring guide runs to about 3,400 lines: the YAML has become a
  programming language. An approval node returns `{decision, text}`, and a rejection's reason feeds a
  rework prompt. Non-git folders run in Docker over a writable overlay, whose diff is approved before
  it is written back. `always_run: true` opts a node out of reuse.
- **[Smithers](https://github.com/smithersai/smithers)** (430★, MIT). Results are `Planned` proxies
  that throw when computed on, and fan-out width is fixed when the plan is built, so a list found at
  run time needs a "trampoline" round. A step's key folds in its result schema. Token, USD and latency
  ceilings per run are rebuilt from the journal, a model with no price fails closed, and reaching a
  ceiling parks the run to ask for more. About 12 sandbox providers, each checked by conformance
  suites. `evals/review-seeded-bugs` has 16 fixtures: 12 with a planted bug, 4 clean.
- **[Microsoft Conductor](https://github.com/microsoft/conductor)** (469★, MIT, Python). A parallel
  group fails as `fail_fast`, `continue_on_error` or `all_or_nothing`. `budget_usd` audits or enforces.
- **[pi-crew](https://github.com/baphuongna/pi-crew)** (55★, MIT). The closest in shape to awf, but pi
  only. Completed agent calls aren't matched on resume, so skipping work is the author's job.
- **[Bernstein](https://github.com/sipyourdrink-ltd/bernstein)** (1.4k★, Apache-2.0, Python). A
  "janitor" checks completion signals (tests pass, files exist, lint) before anything merges. Resume
  refuses a changed manifest. It claims runs "replay byte-identically", which can't hold for agents.
- **Claude Code workflows** (research preview since 2026-05). A JavaScript script with `agent`,
  `parallel`, `pipeline` and `phase`, Claude subagents only, inside a session. Resume reuses calls whose
  prompt and options are unchanged. Ports to other agents:
  [xz1220/open-dynamic-workflows](https://github.com/xz1220/open-dynamic-workflows),
  [scasella](https://github.com/scasella/claude-dynamic-workflows-codex) and
  [six-ddc](https://github.com/six-ddc/codex-dynamic-workflows).
- **[acpus](https://github.com/kelvinschen/acpus)** (40★, MIT). An orchestrator agent writes a
  TypeScript workflow whose agents run over ACP. Worth a closer read if awf considers ACP as a harness
  transport.
- **Dahrk.** Not read: the repository and dahrk.ai return 404. Search indexes describe a hosted hub
  that dispatches a workflow per Linear issue to a node on your machine.

Out of scope: [OpenAI Symphony](https://github.com/openai/symphony), a tracker dispatcher whose spec
lists "general-purpose workflow engine" as a non-goal;
[Claude-Code-Workflow](https://github.com/catlog22/claude-code-workflow), where the orchestrator is an
LLM; [Agent Orchestrator](https://github.com/OrchestratorInc/agent-orchestrator), a session manager
whose lifecycle rules send events such as a failed CI to an agent.

## Worth borrowing, not built

Check each against [`foundation.md`](../foundation.md) §10 first.

- **An opt-out from reuse on a continue** (Archon's `always_run`), for a stage that works by side
  effect, whose stored result says nothing about whether the effect still holds.
- **Budgets rebuilt from the run record** (Smithers): a continued run gets no fresh allowance, a model
  with no price fails closed, and the ceiling pauses the run to ask. See
  [`live-spend-limits`](../stories/todo/live-spend-limits.md).
- **A name for how a parallel group fails** (Conductor). `wf.parallel` is fail-fast only.
- **Lockdown flags for read-only agents** (Smithers): `--strict-mcp-config`, `--setting-sources ""`,
  `--no-session-persistence`, `codex exec --ephemeral --ignore-user-config`, and API credentials
  stripped from the environment.
- **An overlay diff as a write-back gate** (Archon).

## Rejected

- **A declared graph in YAML** (Archon, Conductor, Bernstein). Each grew an expression language,
  composition forms and quoting traps to get the control flow TypeScript already has.
- **A static plan with proxy values** (Smithers): the replay discipline `foundation.md` turned down, at
  a higher price.
- **Syntax-tree bans on `Date.now()` and `Math.random()`** (pi-crew). They only matter under
  deterministic replay, which awf doesn't do.
- **Parsing the agent's final text for its result** (everyone).
- **Sentinel strings that end a loop** (Archon's `until: COMPLETE`). Its own docs warn that a model
  that emits the sentinel while reasoning ends the loop early.
