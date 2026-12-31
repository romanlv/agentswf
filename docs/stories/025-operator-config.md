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

The operator writes their choices once, in `~/.awf/config.json`, instead of exporting variables before
each run. A choice holds everywhere, for one project (every worktree of it), for one workflow, or for
one workflow in one project. `awf config` shows what a run would use and where each value comes from,
and every attempt records what was in force, so a run is explained by its record and not by whatever
the file says later.

The design was drafted 2026-10-06 and reviewed; nothing is built. Stories 024, 026, 039, 041, 044, 045
and 046 have changed what it stands on, so the owner answers the questions below before it can be
`ready`.

## Open questions

- **Q1.** One user file with `projects` entries, instead of a file in the project directory as first
  asked (`.awf.config`)? A committed project file comes later, with a key a team must share.
- **Q2.** A workflow entry over a project's top level, as designed below?
- **Q3.** Follow the lab's layout instead: a committed project file and a git-ignored local one beside
  it, each value recording its file? One shape for both tools reads better; the trust argument (a
  cloned repository is not the operator) still holds for any key that grants.
- **Q4.** Which project does a `projects` entry name? "Project" has three meanings now: for an event run
  the nearest directory holding `.awf/` (`projectOf`, `engine/src/projects.ts`), for the lab's store the
  main checkout's folder and first commit, and in this draft git's common directory.
- **Q5.** `--workspace` and `--keep-panes` as keys: a flag over the file, and the resolved value written
  into `run.json`'s `panes` as today, so a wake still needs no file?
- **Q6.** Where is an attempt's config recorded: a `config` field on `ClaimedAttempt`, as drafted, or a line
  in `run.jsonl` (ADR 0014)? `ClaimedAttempt` is public and stable.
- **Q7.** Across engines: is the file read by the global `awf` before it hands over to the project's
  `agentswf` (ADR 0015), or by the project's engine? And does an older engine refuse a key it doesn't know,
  as the strict reader below would, or skip it?
- **Q8.** Which `awf` reads the file for a run that `awf tick`, `awf emit` or `awf schedule run` starts in the
  background, that `awf run --in` runs in a box with a home of its own, or that `awf serve` (045) would start?
  Does the box's inner `awf` get values passed in?
- **Q9.** Is `herdr.session` still the first key, now that `AWF_HERDR_SESSION` works and the pane flags
  exist, or is it one a waiting todo needs (keep-awake, the pane flags)?
- **Q10.** Is `--no-config` still needed for the lab, now that a contained trial's `awf` runs in a box whose
  home holds no operator file?

## What awf has today

- No config file. `~/.awf` holds awf's own state (`engine/src/machine.ts`).
- `AWF_HERDR_SESSION` names the run session, `awf` by default (`runSessionName`,
  `engine/src/herdr-run-session.ts`), refused unless Herdr could use the name; `wake.ts` keeps it in a woken
  run's environment. `AWF_COORDINATOR_DIR` and `AWF_CONTROL_ROOT` are the other variables an operator may set.
- Panes are the operator's, as flags: `--workspace {run|origin|name}` and `--keep-panes
  {never|on-failure|always}`, written once into `run.json`'s `panes` and refused on a continue that changes
  them (`panesChanged`, `engine/src/runs.ts`). They are the obvious next keys.
- `cwd` and `sandbox` are fixed per run in `run.json`; `timeout` and `fromStage` are recorded per attempt, in
  the attempt file's `flags`.
- A run has no deadline unless `--timeout` gives one, so a default deadline would be a new behaviour.
- The lab has a config already, shaped differently: `evals/awf-lab.config.ts`, committed, and
  `evals/awf-lab.local.json`, refused unless `git check-ignore` says it is ignored. Each setting records its
  file or `default`, and `awf-lab config` prints them ([`lab-config.md`](../design/lab-config.md)).
- "Settings" already names an agent's model and effort switch (`agent.set()`), so this is **config**.

## Keys waiting on this

Each is one key once this exists, classified when it arrives. "Could a repository set it?" matters only
for the committed file under Later; nothing a repository writes is read until then.

| From | Key | Could a repository set it? | Scope |
| --- | --- | --- | --- |
| [[run-through-sleep]] | keep the machine awake | yes | run |
| [[permissions#Nobody asks a human]] | an agent's permission mode | no: grants | attempt |
| [[agent-own-config]] | a host agent on the operator's harness setup or a clean one | no: grants | run or agent |
| [[live-spend-limits]] | a spend threshold | lowering only | attempt |
| messaging limits ([`messaging.md`](../design/messaging.md)) | how much agents may send | lowering only | attempt |
| [[unattended-runs]] | what marks a run nobody watches, its default placement | not decided | run |
| [[047-reap-crash-leftovers]] | a woken attempt's deadline | not decided | attempt |
| [[workflow-in-sandbox]] | the workflow in `docker:{image}` | no: grants | run |
| [[030-otel-export]] | where spans go | no: sends data out | attempt |
| [[026-pane-layout]] | how agents are grouped | yes | attempt |
| [[stopped-run-recovery]] | keep a failed run's state | yes | attempt |
| run root | where runs go | no: writes elsewhere | run |
| aliases | which models runtimes resolve to | no: chooses spend | run |

## Design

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
- JSON, checked with `additionalProperties: false`, `$schema` allowed. A file that does not parse, an
  unknown key or a wrong type fails the command before anything starts, naming the file, the key, the
  nearest known key and this awf's version. No `version` field; a renamed key is refused by name with its
  replacement.
- `projects` keys are absolute paths or `~/…`, each a repository's main checkout. `workflows` keys are
  `meta.name`s. A key that matches nothing is not an error, since the operator may write it before the
  workflow exists; `awf config` lists entries that matched nothing on this machine.
- No key may hold a secret: those stay in the environment or `.env`.

**The config is the operator command's input.** `awf` reads the file, checks it and passes values to the
engine, which never reads it ([`foundation.md`](../foundation.md) §7). A boundary check holds that.

### Which entries apply

- **The project** is the repository holding the run's working directory (`--cwd`, else the shell's), named
  by its main checkout: the parent of `git rev-parse --path-format=absolute --git-common-dir`, so every
  worktree of it is the same project. Outside a repository, or if git fails, no project entry applies.
- **The workflow** is the loaded workflow's `meta.name`.
- **The order**, each over the last: the top level, `projects.{project}`, `workflows.{name}`,
  `projects.{project}.workflows.{name}`, then the environment. Objects merge key by key; an array replaces
  the lower one's whole array unless its schema says it concatenates (none yet).

A workflow entry wins over a project's top level because it was written for this workflow, and the
project's top level for everything in the project. To make a project win for one workflow, its own
`workflows` entry says so.

### What the engine gets, and what the attempt records

For each key the command uses, defaults included, its value and its source:

```json
"config": {
  "file": "/Users/me/.awf/config.json",
  "values": {
    "herdr.session": { "value": "awf-review", "from": "file", "entry": "workflows.review" }
  }
}
```

- `from` is `default`, `environment` or `file`; `entry` names the entry for `file` (`top`,
  `projects.{path}`, `workflows.{name}`, `projects.{path}.workflows.{name}`).
- `file` is absent with `--no-config` or no file. No hash: it would change with every unrelated edit, and
  the values and their sources explain the attempt.
- Defaults are recorded too, so a record stays unambiguous when a default changes later.
- `herdr.session` is per attempt, re-resolved by a continue as `--timeout` is. A key fixed per run (run
  root, a workflow sandbox) is recorded in `run.json` and refused on a continue that would change it.
- The field is optional in the contract, so attempts from before still read (Q6).

### `awf config [--workflow {name|file}] [--json]`

```
file          ~/.awf/config.json
project       ~/dev/awf
workflow      review

herdr.session awf-review   workflows.review

not matched   projects.~/dev/old
```

Without `--workflow`, workflow entries are not applied. `--json` prints what the attempt would record.
With no file it prints the path awf reads and the defaults.

### `--no-config`

`awf run --no-config` and `awf allowance --no-config` read no file: defaults and the environment. `awf-lab`
passes it to both, so a trial depends on the lab's config and its variant, not on the operator's file (Q10).

### Where it goes

- A new `packages/engine/src/operator-config.ts`: the TypeBox schema, the reader, the order and the result;
  it generates `packages/engine/schema/config.schema.json`. The schema is not in contract: the file is the
  operator command's input, not a published type; the record field is.
- `run-command.ts` and `operator-cli.ts` read it once the workflow is loaded and the working directory
  known. `workflow-runner`, `run-prepare` and `operator-runtime` take values, never a path, and
  `scripts/check-boundaries.ts` refuses the import.
- The lab passes `--no-config` where it starts `awf run` and `awf allowance`.

### Later: the committed project file

Not built here. When a key must be shared through a repository (a team's keep-awake default, a layout), the
reviews settled its design:

- `{repository}/.awf/config.json`, at `git rev-parse --show-toplevel`, never the nearest directory with a
  file, so a planted `sub/.awf/config.json` cannot shadow it.
- Each key's schema says whether a repository may set it; a granting key there is refused, never ignored. A
  restricting key may be honoured in the restricting direction only.
- Read as the user file is: a regular file under the repository's real path, size-capped, read once.
- Sandboxes hide the repository's whole `.awf/` directory, created first if absent, so an agent cannot
  create a file that is not there yet.
- No local twin in the working tree; per-checkout choices stay in the user file's `projects`.

## Rejected

- `.awf.config`, or `.awf/config.local.json`, in the working tree: a repository can commit it, and so choose
  for whoever runs awf in it; an agent that can write the project can write it; a new worktree starts without
  it; a tarball has no git status to refuse it by. Codex keeps per-project choices in its user file too
  (`[projects."{path}"]`), and git and jj keep repository config out of the checkout. Q3 reopens this.
- The project from the invocation directory: with nothing read from the repository there is no trust reason
  to prefer it, and `--cwd` already names the project for the run root.
- A `{workflow}` template in the session name: no prior art, names only.
- Profiles chosen by flag: a value one must remember to pass is a flag with extra steps. Matches that depend
  on order (ssh `Host`, git `includeIf`) age badly too; maps keyed by a stable name age best.
- Warn and ignore unknown keys: a misspelt key silently does nothing.
- An environment variable per key: Claude Code, Herdr and Terraform each have a few named variables, none one
  per key.
- `--config {file}`: no one needs it yet.
- `awf config set`: the operator and their agents edit JSON, and `awf config` says where.
- A workflow choosing its own Herdr session: placement is the only host detail a workflow sees
  ([`design/README.md`](../design/README.md)).
- Dropping per-workflow entries, as one review asked: the operator asked for them, and `herdr.session` per
  workflow is the reason for this story.

## Tasks

- [ ] **1. `~/.awf/config.json` read, ordered and passed in, with `--no-config`.** Tests show:
  - each of the four entries beats those before it, and the environment beats all;
  - a worktree matches its main checkout's entry, and outside a repository no project entry applies;
  - an unparsable file, an unknown key, a wrong type and a symlinked file each fail before the run, naming
    file and key;
  - `--no-config` reads nothing, and the lab passes it to both commands;
  - `check-boundaries` refuses an `operator-config` import from the engine's run path.
- [ ] **2. `awf config`, and the attempt records the config.** Tests show:
  - each value printed with its entry, and the entries that matched nothing;
  - `--json` equals what an attempt records;
  - an attempt from before this story still reads, and a continue records its own config.
