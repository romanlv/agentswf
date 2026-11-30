---
id: "025"
title: Choose a run's Herdr session per machine, project or workflow, in the operator's config
summary: "`~/.awf/config.json` holds the operator's choices, with entries per project and per workflow; `awf` reads it and passes values to the engine, `awf config` shows each value's source, and every attempt records what was in force. The first key is the Herdr session."
type: story
status: draft
priority: P2
epic: agent-config
discovered_in: "todo operator-settings (run-through-sleep, 2026-10-02); Herdr notifications from runs, 2026-10-05"
depends_on: ["024-herdr-run-session"]
---

# Choose a run's Herdr session per machine, project or workflow, in the operator's config

## State, 2026-11-29

The draft below was written on 2026-10-06 and is kept as it was. Since then stories 024, 026,
039, 041, 044, 045 and 046 changed what it stands on. A refresh settles each point here before the
story can be `ready`; the design below is not revised until the owner has answered Q3–Q10.

What is built, or now contradicts the draft (checked against the code):

- **`AWF_HERDR_SESSION` is built** (story 024, `runSessionName` in
  `engine/src/herdr-run-session.ts`): the run session is `awf` unless it names another, refused
  unless Herdr could use it as a name, and `wake.ts` keeps it in a woken run's environment. The
  first key would be the file twin of a variable that already works.
- **Panes are the operator's, as flags, fixed per run.** Story 039 (task 9) moved the workspace and
  keeping panes out of the author API into `awf run --workspace {run|origin|name}` and
  `--keep-panes {never|on-failure|always}`, written once into `run.json`'s `panes` and refused on a
  continue that changes them (`panesChanged`, `engine/src/runs.ts`). A workflow names no session or
  workspace any more (`pane-layout.ts` refuses both), which matches the draft's Out of scope. They
  are the first per-run operator choices with a record, and the obvious next keys.
- **No default deadline.** A run has none unless `--timeout` gives one (`run-command.ts`). The
  draft's inventory ("the 30-minute default deadline") and its keys table row
  ("foundation.md:637, the default deadline") are out of date; a default deadline would now be a
  new behaviour, not a key over an existing one. Story 047's woken-attempt deadline is one.
- **Records changed under 041.** There is no `ATTEMPT_RECORD_VERSION`; the contract's records are
  `packages/contract/src/records.ts`, and `ClaimedAttempt` is "public, stable"; `output.json` is
  now `out.json`, a view. ADR 0014 puts a run's settled facts in `run.jsonl` lines. Where `config`
  is recorded is open again (Q6).
- **The lab built the precedent the draft cites, and differently.** `awf-lab.json` is gone. The lab
  reads `evals/awf-lab.config.ts`, committed in the project, and `evals/awf-lab.local.json`, this
  machine's, which it refuses unless `git check-ignore` says it is ignored; every setting records
  where it came from, the file or `default` (`from` in `packages/lab/src/lab/workspace.ts`), and
  `awf-lab config` prints them ([`lab-config.md`](../design/lab-config.md)). That is the
  committed project file and the in-tree local file the draft rejected (Q3).
- **"Project" has three meanings now.** An event run's project is the nearest directory holding
  `.awf/` (`projectOf`, `engine/src/projects.ts`; `~/.awf/projects` lists them, ADR 0016); the
  lab's store names a project by its main checkout's folder and first commit; the draft names one
  by git's common directory (Q4).
- **The engine is the project's (ADR 0015).** The global `awf` hands over to a project's installed
  `agentswf` at another version before parsing anything. A strict reader in each engine means an
  older project engine refuses a key a newer one added (Q7).
- **Runs start from more places.** `awf tick` and `awf emit` launch attempts in the background;
  `awf run --in` (046) runs a second `awf` inside a box with a home of its own; `awf serve` (045,
  `ready`) would start runs from HTTP. The draft assumes one `awf run` in the operator's shell
  (Q8).
- **The draft's paths moved.** The lab runs runs through `awf run --in` (`packages/lab/src/lab/box.ts`),
  not `packages/lab/src/review/lab/runner.ts`; `~/.awf` now also holds `herdr/`, `skills/`,
  `coordinator/`, `boxes/`, `projects` and `lab/` (`engine/src/machine.ts`); `AWF_COORDINATOR_DIR`
  and `AWF_CONTROL_ROOT` join `AWF_HERDR_SESSION` as variables an operator may set.

Todos that now wait on this story, each a key:

- [[run-through-sleep]] — keeping the machine awake by default, with a key to turn it off.
- [[unattended-runs]] — what marks a run nobody watches, and its default placement; its Q1 may be
  answered by a key.
- [[agent-own-config]] — whether a host agent runs on the operator's harness setup or a clean one,
  set per run or per agent; a granting choice, never a repository's.
- [[agent-permission-mode]] — whether the operator may override a workflow's permission mode; a
  granting choice.
- [[029-agent-messaging]]'s messaging limits ([`messaging.md`](../design/messaging.md)): lowering
  only.
- Story 047's deadline for a woken attempt, if its default is to be the operator's to change.

Questions for the owner, added 2026-11-29:

- **Q3.** Follow the lab's layout — a committed project file and a git-ignored local one beside
  it, checked with `git check-ignore`, each value recording its file — or keep the draft's one user
  file with `projects` entries? One shape for both tools reads better; the draft's trust argument
  (a cloned repository is not the operator) still holds for any key that grants.
- **Q4.** Which project a `projects` entry names: `.awf/`'s (event runs), the main checkout (the
  draft, and the lab's store), or one rule for all three.
- **Q5.** `--workspace` and `--keep-panes` as keys: a flag over the file, and the resolved value
  written into `run.json`'s `panes` as today, so a wake still needs no file?
- **Q6.** Where an attempt's config is recorded: a `config` field on `ClaimedAttempt` (the draft),
  or a line in `run.jsonl` (ADR 0014)?
- **Q7.** Across engines: is the file read and checked by the global `awf` before it hands over,
  or by the project's engine, and does an older engine refuse a key it doesn't know, or skip it?
- **Q8.** Which `awf` reads the file for a run `awf tick`, `awf emit`, `awf serve` or `awf run --in`
  starts, and whether the box's inner `awf` gets values passed in rather than reading its own home.
- **Q9.** Is `herdr.session` still the first key, now that its variable works and the pane flags
  exist, or is the first key one a waiting todo needs (keep-awake, the pane flags)?
- **Q10.** `--no-config` for the lab: still needed, now that a contained trial's `awf` runs in a
  box with its own home, which holds no operator file?

## Outcome

The operator writes their choices once, in `~/.awf/config.json`, instead of exporting variables
before each run. A choice can hold everywhere, for one project (every worktree of it), for one
workflow, or for one workflow in one project. `awf config` shows what a run would use and where each
value comes from, and every attempt records what was in force, so a run is explained by its record
and not by whatever the file says later.

The first key is `herdr.session` from [[024-herdr-run-session]]: workflows can share the `awf`
session or each have their own. The file is built so the keys waiting on it are one key each
(below), the first being [[run-through-sleep]]'s keep-awake default.

## How it works

```
 ~/.awf/config.json                                   awf run review.ts   (in ~/dev/worktrees/awf-x)
 {                                                      │
   "herdr": { "session": "awf" },             ①        ├─ project: the repository's main checkout,
   "projects": {                                        │    ~/dev/awf (git's common dir)
     "~/dev/awf": {                                     ├─ workflow: meta.name "review"
       "herdr": { "session": "awf-dev" },     ②        ├─ ① ▸ ② ▸ ③ ▸ ④ ▸ AWF_HERDR_SESSION, later wins
       "workflows": {                                   │
         "review": { "herdr": { ... } }       ④        └─ values ──▶ engine (reads no file)
       }                                                      └─▶ attempts/{n}.json "config":
     }                                                             value and where it came from
   },
   "workflows": {
     "review": { "herdr": { "session": "awf-review" } }   ③
   }
 }
```

**One file, scoped entries.** Everything is in the operator's file. A `projects` entry applies to
runs whose working directory is in that repository, keyed by its main checkout, so all its worktrees
share it. A `workflows` entry applies to runs of the workflow with that `meta.name`. A project's
`workflows` entry applies to both. Where more than one applies, the order is fixed: the top level,
then the project, then the workflow, then the project's workflow, each over the last; the
environment's `AWF_HERDR_SESSION` over all.

**Why not a file in the project?** A file in the working tree can be committed, and a cloned
repository is not the operator: whatever such a file may set, a repository may set for whoever runs
awf in it. It can also be written by any agent that can write the project, and every new worktree
starts without one. Codex keeps per-project choices in its user file the same way
(`[projects."{path}"]`). A committed project file, for choices a team shares, is designed below and
waits for a key that needs it.

**The config is the operator command's input.** `awf` reads the file, checks it and passes values to
the engine, which never reads it ([`foundation.md`](../foundation.md) §7: "the alias table and run
policy are arguments to the engine, not files it silently loads"). A boundary check holds that.

## Scope

In scope:

- `~/.awf/config.json`: its schema, the `projects` and `workflows` entries, the order, strict keys.
- `herdr.session` as the first key; `AWF_HERDR_SESSION` stays as its environment twin.
- `awf config [--workflow {name|file}] [--json]`: the file read, each key's value and source.
- `config` in `attempts/{n}.json`.
- `--no-config` on `awf run` and `awf allowance`; `awf-lab` passes it.
- A boundary rule: only the operator command's entry points read the config.

Out of scope:

- Other keys. Each is one key once this exists, classified when it arrives (the table below).
- The committed project file: designed under Later, built with the first key a team must share.
- Writing the file from the command line (`awf config set`): the operator and their agents edit
  JSON; `awf config` says where.
- A workflow choosing its own Herdr session: placement `pane | headless` is the only host detail a
  workflow sees ([`design/README.md`](../design/README.md#Session%20adapters,%20not%20a%20Herdr%20dependency)).
- Secrets. `OPENROUTER_API_KEY` stays in the environment or `.env`; no key may hold a secret.

## Context and evidence

### What awf has today (inventory of main, every worktree and branch, and the data repo)

- No config file anywhere. `~/.awf` holds `callers/` and `sandboxes/` (`machine.ts`); "No sandbox
  reaches into `~/.awf`" ([`runs-and-stages.md`](../design/runs-and-stages.md)).
- Flags on `awf run`: `--id --continue --from-stage --values --timeout --run-root --cwd --sandbox
  --json --no-watch --here --session` (`run-command.ts`); `--session` is the `--here` reply code.
- Built in: `OPERATOR_ALIASES` (also what `awf test` uses), the 30-minute default deadline, the
  sandbox default, Herdr's command timeouts and workspace label.
- Environment: `AWF_HERDR_SESSION` is the only operator-facing `AWF_*` variable; `AWF_LIVE_EVAL`,
  `AWF_FAKE_*`, `AWF_CONFORMANCE_*`, `AWF_ENGINE_ONLY`, `AWF_COMMAND_TEST_LEAK` are for tests.
- Recorded per attempt already: `attempts/{n}.json` `flags: { timeout, fromStage }`. Fixed per run in
  `run.json`: `cwd`, `sandbox`; a continue refuses others. `AttemptRecord` is at
  `ATTEMPT_RECORD_VERSION = 1` (`packages/contract/src/runs/records.ts`).
- `awf-lab.json` is the one config precedent: TypeBox, `additionalProperties: false`, a generated
  JSON schema, optional `$schema`, no `version` (renamed keys refused by name with their
  replacement), its schema in the lab, not in contract. The lab runs `awf run` and `awf allowance
  --json` as children, `--cwd` a case checkout, contained runs under a scratch `HOME`.
- Prior research ([`eval-cli-config.md`](../research/eval-cli-config.md)): JSON with a generated
  `$schema`; "No env twin for every flag"; no generic `-S`/`--var` override; a command that prints
  the resolved config.
- "settings" already names an agent's model and effort switch (`SettingsSpec`, `agent.set()`), so
  this is **config**.

### The keys waiting on this

| Todo | Key | Could a repository set it? | Scope |
| --- | --- | --- | --- |
| [[run-through-sleep]] (P1) | keep the machine awake | yes | run |
| [[agent-permission-mode]] (P1) | an agent's permission mode | no: grants | attempt |
| [[live-spend-limits]] (P1) | a spend threshold | lowering only | attempt |
| [[workflow-in-sandbox]] | the workflow in `docker:{image}` | no: grants | run |
| [[028-run-logs-and-telemetry]] | where spans go | no: sends data out | attempt |
| [[026-pane-layout]] | how agents are grouped | yes | attempt |
| [[stopped-run-recovery]] | keep a failed run's state | yes | attempt |
| foundation.md:637 | the default deadline | yes | attempt |
| run root | where runs go | no: writes elsewhere | run |
| aliases | which models runtimes resolve to | no: chooses spend | run |

"Could a repository" matters only for the committed file under Later; nothing a repository writes is
read until then.

### Prior art, from primary docs, 2026-10-05

- **Where.** Claude Code: user, project `.claude/settings.json`, local `.claude/settings.local.json`.
  Codex: `~/.codex/config.toml` with `[projects."{path}"]` entries, and a project `.codex/config.toml`
  read only for projects marked trusted. jj and git keep repository config out of the checkout "for
  security reasons".
- **Trust.** Keys a project file may never set (git's protected config, Codex's ignored project keys,
  Claude Code's user-only keys); a trust step (Codex `trust_level`, mise `trust`, direnv `allow`); or
  no file in the repository at all (git, jj).
- **Scoped values.** Declarative maps keyed by a stable name age best (Cargo `[target.{triple}]`, jj
  scopes); order-dependent matches (ssh `Host`, git `includeIf`) and profiles one must remember to
  pass (Bazel `--config`, Codex `--profile`) age worse. No tool uses a name template for this.
- **Provenance.** `git config --show-origin`, `jj config list --include-overridden`; none writes it
  into its run's output.
- **Unknown keys.** Codex warns and ignores; Claude Code errors on a bad file and skips a bad entry;
  Herdr refuses.
- **Environment.** A few named variables (Claude Code `ANTHROPIC_MODEL`, Herdr `HERDR_SESSION`,
  Terraform `TF_CLI_CONFIG_FILE`), not one per key.

## Code map

### A new `packages/engine/src/operator-config.ts`

- The schema (TypeBox, as `awf-lab.json`'s), reading `~/.awf/config.json`, the order, the result:
  each key's value and source. Generates `packages/engine/schema/config.schema.json`. Not in
  contract: the file is the operator command's input, not a published type.

### `packages/engine/src/run-command.ts`, `operator-cli.ts`, `run-prepare.ts`, `runs.ts`

- `--no-config`; read the config after the workflow is loaded (its `meta.name`) and the working
  directory is known; pass values in. `OperatorRuntimeOptions` gains `runSession: string`, resolved.
- `config` written into `attempts/{n}.json` beside `flags`.
- `awf config` and `awf allowance` share the reader.

### `packages/contract/src/runs/records.ts`

- `AttemptRecord.config?`, optional, so older attempts still read. The only contract change.

### `scripts/check-boundaries.ts`

- Only `operator-cli.ts`'s commands import `operator-config`; `workflow-runner`, `run-prepare` and
  `operator-runtime` take values, never a path.

### `packages/lab/src/review/lab/runner.ts`

- `--no-config` on its `awf run` and `awf allowance`.

### Tests and docs

- New `operator-config.test.ts`; `operator-cli.test.ts` for `awf config` and `--no-config`; the lab's
  runner argv test. `docs/status.md`.

## Proposed design

### The file

```json
{
  "$schema": "https://agents.wf/schema/config.json",
  "herdr": { "session": "awf" },
  "projects": {
    "~/dev/awf": {
      "herdr": { "session": "awf-dev" },
      "workflows": { "review": { "herdr": { "session": "awf-dev-review" } } }
    }
  },
  "workflows": {
    "review": { "herdr": { "session": "awf-review" } }
  }
}
```

- At `~/.awf/config.json`. Absent is the same as `{}`.
- Read once per command, as bytes from a regular file (`lstat`; a link, a directory or a device is
  refused), capped at 1 MB. Never read again in that command.
- JSON, checked with `additionalProperties: false`, `$schema` allowed. A file that does not parse,
  an unknown key or a wrong type fails the command before anything starts, naming the file, the key,
  the nearest known key and this awf's version. No `version` field, as `awf-lab.json` has none; a
  renamed key is refused by name with its replacement.
- `projects` keys are absolute paths or `~/…`, each a repository's main checkout. `workflows` keys
  are `meta.name`s. A key that matches nothing is not an error, since the operator may write it
  before the workflow exists; `awf config` lists entries that matched nothing on this machine.

### Which entries apply

- **The project** is the repository holding the run's working directory (`--cwd`, else the
  shell's), named by its main checkout: the parent of `git rev-parse --path-format=absolute
  --git-common-dir`, so every worktree of it is the same project. Outside a repository, or if git
  fails, no project entry applies.
- **The workflow** is the loaded workflow's `meta.name`.
- The order, each over the last: the top level, `projects.{project}`, `workflows.{name}`,
  `projects.{project}.workflows.{name}`, then the environment. Objects merge key by key; a key with
  an array replaces the lower one's whole array unless its schema says it concatenates (none yet).

Why a workflow entry over a project's top level: it was written for this workflow; the project's
top level for everything in the project. To make a project win for one workflow, its own
`workflows` entry says so.

### What the engine gets, and what the attempt records

The reader returns, for each key the command uses, defaults included, its value and its source:

```json
"config": {
  "file": "/Users/me/.awf/config.json",
  "values": {
    "herdr.session": { "value": "awf-review", "from": "file", "entry": "workflows.review" }
  }
}
```

- `from` is one of `default`, `environment`, `file`; `entry` names the entry for `file`
  (`top`, `projects.{path}`, `workflows.{name}`, `projects.{path}.workflows.{name}`).
- `file` is absent with `--no-config` or no file. No hash: the values and their sources explain the
  attempt, and a hash would change with every unrelated edit.
- Every key in force is recorded, defaults included, so a record stays unambiguous when a default
  changes later.
- `herdr.session` is per attempt, re-resolved by a continue as `--timeout` is. A key that is fixed
  per run (run root, a workflow sandbox) is recorded in `run.json` and refused on a continue that
  would change it, as `cwd` and `sandbox` are.

### `awf config`

```
file          ~/.awf/config.json
project       ~/dev/awf
workflow      review

herdr.session awf-review   workflows.review

not matched   projects.~/dev/old
```

`--workflow` takes a `meta.name` or a workflow file; without it, workflow entries are not applied.
`--json` prints what the attempt would record. With no file it prints the path awf reads and the
defaults.

### `--no-config`

`awf run --no-config` and `awf allowance --no-config` read no file: defaults and the environment.
`awf-lab` passes it to both, so a trial depends on `awf-lab.json` and its variant, and not on the
operator's file, nor on the scratch home of a contained run.

### Later: the committed project file

Not built here. When a key must be shared through a repository (a team's keep-awake default, a
layout), its design is settled by what the reviews found:

- `{repository}/.awf/config.json`, the repository's top level by `git rev-parse --show-toplevel`,
  never the nearest directory with a file, so a planted `sub/.awf/config.json` cannot shadow it.
- Each key's schema says whether a repository may set it; a granting key there is refused, never
  ignored. A restricting key may be honoured in the restricting direction only.
- Read as the user file is: a regular file under the repository's real path, size-capped, read once.
- Sandboxes hide the repository's whole `.awf/` directory, created first if absent, so an agent
  cannot create a file that is not there yet.
- No local twin in the working tree; per-checkout choices stay in the user file's `projects`.

Alternatives rejected:

- `.awf.config`, or `.awf/config.local.json`, in the working tree: a repository can commit it, an
  agent that can write the project can write it, a worktree starts without it, and a tarball has no
  git status to refuse it by.
- The project from the invocation directory: with nothing read from the repository, there is no
  trust reason to prefer it, and `--cwd` is already what names the project for the run root.
- A `{workflow}` template in the session name: no prior art, names only.
- Profiles chosen by flag: a value one must remember to pass is a flag with extra steps.
- Warn and ignore unknown keys: a misspelt key silently does nothing, and one machine's file has no
  older reader to break.
- An environment variable per key: settled against in `eval-cli-config.md`.
- The schema in contract: the file is not a published type; the record field is.
- `--config {file}` to read another file: no one needs it yet; `--no-config` is what the lab needs.

## Tasks at a glance

- [ ] 1. `~/.awf/config.json` read, ordered and passed in, with `--no-config`
- [ ] 2. `awf config`, and the attempt records the config

## Open questions

- **Q1** (task 1). One user file with `projects` entries, instead of a file in the project
  directory as first asked (`.awf.config`)? A committed project file comes later, with a key a team
  must share.
- **Q2** (task 1). A workflow entry over a project's top level, as above?

## To measure

None: every input is a file, a variable and `git rev-parse`, all testable without agents.

## Task execution rule

Process one task at a time. Every task repeats the checklist shown under its details. Do not begin
the next task because the current implementation merely compiles: its design must be recorded, its
diff reviewed by subagents, findings resolved, and focused verification complete.

After all tasks are complete, run story-level verification and request human review of the complete
deliverable.

## Task details

### 1. `~/.awf/config.json` read, ordered and passed in, with `--no-config`

Outcome: `herdr.session` set in the file, at any scope, places a run's agents; the environment still
wins; `--no-config` reads nothing; the lab passes it.

Execution:

- [ ] Plan: inspect the relevant code and tests, settle the cleanest module, interface, seam,
  invariants, failure behavior, and focused proof, and record material alternatives before coding.
- [ ] Implement: make only this task's coherent change and add focused tests with it.
- [ ] Review: have two read-only subagents review this task's actual diff and test output—one for
  architecture and scope, one for correctness and proof.
- [ ] Resolve: fix or explicitly disposition every material finding; request targeted re-review
  when a fix changes the selected architecture.
- [ ] Verify: run this task's focused checks and satisfy every `Done when` item before checking the
  task in `Tasks at a glance` or starting the next task.

Work:

- `operator-config.ts`, its generated schema, the boundary rule; `--no-config` on `awf run` and
  `awf allowance`; `runSession` from the result; the lab's argv.

Done when:

- Tests: each of the four entries beats those before it, and the environment beats all; a worktree
  matches its main checkout's entry; outside a repository no project entry applies; an unparsable
  file, an unknown key, a wrong type and a symlinked file each fail before the run, naming file and
  key; `--no-config` reads nothing; the lab passes it to both commands.
- `bun run scripts/check-boundaries.ts` refuses an `operator-config` import from the engine's run
  path.

### 2. `awf config`, and the attempt records the config

Outcome: the operator sees what a run would use and why before running it, and each attempt keeps
what it used.

Execution:

- [ ] Plan: inspect the relevant code and tests and record the architecture and focused proof.
- [ ] Implement: make only this task's coherent change and add focused tests with it.
- [ ] Review: obtain architecture/scope and correctness/proof subagent reviews of the actual diff.
- [ ] Resolve: disposition findings and obtain targeted re-review after material design changes.
- [ ] Verify: satisfy every `Done when` item before checking this task.

Work:

- `awf config` and its `--json`; `AttemptRecord.config?` in contract; writing it.

Done when:

- Tests: `awf config` prints each value with its entry and the entries that matched nothing; its
  `--json` equals what an attempt records; an attempt from before this story still reads; a continue
  records its own config.

Tasks are checkpoints, not a file-by-file edit script. The implementation agent may adjust the
implementation without changing their outcomes, order, or the story's scope.

## Verification

Automated:

- [ ] The focused tests under each task.
- [ ] `bun test`
- [ ] `bunx tsc --noEmit`
- [ ] `bun run scripts/check-boundaries.ts`
- [ ] `bun run check`

Manual or live evaluation:

- [ ] None needed: no agent behaviour changes beyond [[024-herdr-run-session]]'s.

## Review record

### Design review, 2026-10-05

Three read-only reviews of the combined draft. Taken here: architecture: split from the session
work; the schema in the engine, not contract; a checkable boundary; a smaller record (optional
field, no hashes, a closed source, defaults recorded, per-run keys in `run.json`); `awf allowance`
under the lab. Security: a file in the working tree can be committed or planted, so per-project
choices live in the user file; regular files only, read once; the committed file's design deferred
with its constraints. Operator experience: worktrees share a project's entries; `awf config` shows
the file and unmatched entries; no `awf config set`.

Not taken: dropping per-workflow entries (architecture review) — the operator asked for them, and
`herdr.session` per workflow is the reason for this story.

### Task 1

- Architecture and scope:
- Correctness and proof:

### Task 2

- Architecture and scope:
- Correctness and proof:

## Readiness

- [x] Outcome and boundaries are concrete.
- [x] Relevant implementation, callers, and tests are mapped.
- [x] Evidence and research support the proposed design.
- [ ] Expensive interface, record-format, and stage-gate decisions are settled. (Q1, Q2; the record
  field.)
- [x] Tasks are ordered, coherent, and independently verifiable.
- [ ] Open questions are resolved or explicitly moved out of scope.

## Implementation notes

## Human review

- [ ] Every task is complete and story-level verification passes.
- [ ] Set the story status to `awaiting-human-review` and present the outcome, architecture
  decisions, task-level subagent findings and dispositions, exact verification results, deviations,
  and remaining risks.
- [ ] Record the human's explicit approval or requested changes here.
- [ ] If changes are requested, return to the affected task and repeat its review and verification.
- [ ] Only after explicit approval, mark the story `done` and update `Stories at a glance`.
