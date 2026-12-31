---
title: awf-lab
description: "Every awf-lab command, file and rule: target.ts, grading.ts, cases and keys, the config and local files, versions and reuse, compare, verdicts, exit codes, the box, the loop and what the lab keeps."
outline: [2, 3]
---

# awf-lab

`awf-lab` runs a workflow on cases whose answers are known, grades the results, compares versions
and runs the improvement loop. [Evals](/guide/evals) and [Autoresearch](/guide/autoresearch)
teach it. This page is the reference.

## Install {#install}

In your project, which must be a git repository with at least one commit:

```sh
bun add -d agentswf @agentswf/lab typescript   # the lab type-checks target.ts and grading.ts with your tsc
```

`@agentswf/lab` and `agentswf` are released together, at one version: keep them at the same one.
Every command runs as `bun awf-lab`, which runs the project's own install and stops with
`Script not found` where there is none, and `bun awf-lab {command} --help` prints that command's
flags and exit codes.

Before the first trial, `run` checks each folder of code it will run: its `agentswf` is the lab's
release or later, `@agentswf/lab` resolves to the copy of the lab running, and `target.ts` and
`grading.ts` type-check with that folder's `tsc`. A miss exits 2; when the copy running is not the
project's, such as a global `awf-lab` that `bun run` found, the check names both.

## Words {#words}

| Word | Means |
| --- | --- |
| eval folder | a folder with `target.ts` and `grading.ts`: how cases are run and graded |
| target | `target.ts`: how a case becomes a run of the workflow, with its sandbox and limits |
| data folder | a folder with `cases/`, and optionally `shared/`, input every case gets, or the part its key names |
| dataset | a name, an eval folder and a data folder; what `--dataset` picks |
| case | one input, and its **key**: what a good result looks like |
| trial | one run of the workflow on one case |
| trial id | a trial's name, its workflow run's id; `trialId` in the JSON |
| trial record | what a trial leaves for grading: what the workflow and its stages returned, the fakes' calls, the requests, and `evidence` |
| facts | the flat values `grading.ts`'s `facts` reads off a trial record |
| grader | what gives a trial its own verdict (passed, failed or undecided) or numbers |
| lab run | one `awf-lab run`, with all its trials; each trial is a workflow's own `awf run`. `labRun` in the JSON; the commands and the report call it a run |
| verdict | a case's, from its trials: passed, failed, flaky or unclear. A grader gives its own on one trial: passed, failed or undecided |
| column | one version of the code under one set of parameters; the first is the **reference** |
| decision | `compare`'s answer on a column against the reference: better, worse, tie or undecided |

A lab run is named by its id, `20261117-142233-a3f9`, or by its last four characters,
`awf-lab report a3f9`. A trial is named by its trial id, its workflow run's id,
`20261117T142240Z-c13b6e75`, which `report --case` lists. A bare `report` or `score` takes your checkout's newest run that no
loop made.

## Commands {#commands}

```text
<!--@include: @/../packages/lab/src/help/awf-lab.txt-->
```

A command is a verb, or a noun and its verb (`case new`, `loop run`). Each command takes only its
own flags, and an unknown one is refused. An older form (`--config`, `capture`, `loop --final`) is
refused with a line naming what replaced it.

### Flags shared between commands {#shared-flags}

A flag means the same thing on every command that takes it.

| Flags | On | Means |
| --- | --- | --- |
| `-C {folder}` | every command | run as if started in that folder, as `git -C` does |
| `--dataset {name}` | `run`, `case check`, `case capture`, `runs`, `config` | which dataset, needed only when there's more than one; without it, `case check` checks every one. `score`, `report`, `label` and `case pin` take it from the run or trial, and a loop from its entry |
| `--cases {a,b}`, `--tags {a,b}` | `run`, `score`, `case check` | only these cases; together, the cases that match both. On `score` they pick within the run, and on `case check` with no `--dataset` across every dataset |
| `--dry-run`, `--budget {usd}` | `run`, `score`, `loop run`, `loop final` | the plan before paid work |
| `--concurrency {n}` | `run`, `score`, `loop run`, `loop final` | trials or grader workflows at once, over the local file's `concurrency` |
| `--yes` | `run`, `score` | no question before the work |
| `--json` | every command that prints a result | the result as JSON, in the format its help names |
| `--good`, `--needs-work "{note}"` | `label`, `case capture` | your mark on a trial |

**The plan.** Before paid work, `run`, `score`, `loop run` and `loop final` print what they will
run and an estimate from earlier trials. `run` and `score` then ask, on a terminal; `--yes` skips
the question. `--dry-run` prints the plan and stops. `--budget` stops starting work once the
estimates reach it, and the work already running finishes. A loop runs unattended, so `loop run`
and `loop final` require `--budget` (but under `--dry-run`) and never ask.

**The lock.** `run`, `score`, `case capture`, `case pin`, `loop run` and `loop final` hold the
project's store while they work, one command at a time. A second one is refused with exit 2,
naming the command that holds it. A loop holds the store for each run of trials and lets go
between them, while its proposer works and while it pauses; when the store is busy at its next
run, it waits.

### `case` {#case}

```text
<!--@include: @/../packages/lab/src/help/case.txt-->
```

The stub `target.ts` starts with a line saying it is a stub, and `run` refuses it until you delete
that line. The stub key says `draft: true` and its `expect` is commented out: a case grades
nothing until you write `expect` or `must` and remove `draft: true`. [Known good records](#known-good) has more on `case pin` and `case check`,
and [Labels and capture](#labels) on `case capture`.

### `run` {#run}

```text
<!--@include: @/../packages/lab/src/help/run.txt-->
```

### `score` {#score}

```text
<!--@include: @/../packages/lab/src/help/score.txt-->
```

### `report` {#report-command}

```text
<!--@include: @/../packages/lab/src/help/report.txt-->
```

### `label` {#label}

```text
<!--@include: @/../packages/lab/src/help/label.txt-->
```

### `runs` {#runs}

```text
<!--@include: @/../packages/lab/src/help/runs.txt-->
```

A run or loop whose records the lab can't read, such as one from an older lab, is left out, and
`runs` counts them in one line; `--json` names them.

### `config` {#config}

```text
<!--@include: @/../packages/lab/src/help/config.txt-->
```

Without a flag, `config` names the project, the folder holding `evals/`, and lists each dataset
and loop with the file that defines it. `config --dataset tricky` prints each resolved value
beside the file it came from, as `git config --show-origin` does:

```text
dataset tricky
  params.model               claude-haiku-5-5                        evals/tricky/target.ts
  sandbox.by                 lab                                     evals/tricky/target.ts
  sandbox.network.agents     none                                    default
  limits.workflow            5m                                      evals/tricky/target.ts
  pass                       all                                     default
  compare                    set                                     evals/tricky/grading.ts
  concurrency                1                                       default
```

## Files {#files}

```text
my-project/
  evals/
    awf-lab.config.ts         optional: project settings, loops, and datasets whose data is elsewhere
    awf-lab.local.json        optional, git-ignored: this machine's settings, datasets and loops
    decide/                   an eval folder that is also its data folder: the dataset "decide"
      target.ts               how a case becomes a run
      grading.ts              how a trial is graded
      graders/tone.ts         optional: a grader workflow
      capture.ts              optional: turns a real run's input into cases
      brief.md                optional: what a loop's proposer is asked to improve
      shared/                 optional: input every case gets, or the part its key names
      cases/
        day-30/
          input/              what the trial is given
          key.md              everything about the case the trial must not see
          key/                optional: files graders need
            good/record.json  optional: the known good record
    review/                   an eval folder with no cases/: only datasets that name it use it
      target.ts
      grading.ts
```

**Finding datasets.** The project is the folder holding the nearest `evals/`, from where the
command starts or above. A project with several workflows can keep each one's evals beside it,
`workflows/{name}/evals/`, and run the lab from that workflow's folder; the code is still the
nearest folder holding `node_modules/agentswf`. `case new` with no `evals/` yet makes one in that
folder, not beside a workflow, so make a workflow's own `evals/` first. A folder in `evals/` with a `target.ts` is an eval folder; if it also has
`cases/`, it is a dataset of its own name. Every other dataset is an entry in the config or the
local file, naming its `eval` and `data` folders. An entry with a folder dataset's name adds to
it, and a local entry with a config entry's name adds to that, field by field and `params`
parameter by parameter, the local value winning.

**Which checkout decides.** Everything that measures comes from the checkout that ran the
command: the dataset list, the data folders, `grading.ts`, `graders/`, `compare`, the config and the
local file. Only the code under test comes from each column. An `--against` column runs its own
code with the `target.ts` at the same path in it, under that file's version, sandbox and limits,
so every column is judged by the same rules.

## `target.ts` {#target-ts}

The target: how a case becomes a run of your workflow, and everything else that shapes a trial.

```ts
import { $ } from "bun";
import { defineTarget, required } from "@agentswf/lab";

export default defineTarget({
  version: "3.2.0",
  workflow: () => import("../../workflow"),
  params: { model: "claude-haiku-5-5", helpdesk: required() },
  sandbox: { by: "lab", network: { agents: ["registry.npmjs.org"] } },
  limits: { setup: "2m", workflow: "5m" },

  async setup(trial) {
    const ticket = trial.readJson("ticket.json");
    return {
      argv: [ticket.id, "--model", trial.params.model],
      stubStages: { read: () => ticket },
      stopAfterStage: "decide",
      evidence: async () => ({
        files: ["findings.json"],
        values: { testsPass: (await $`bun test`.cwd(trial.scratch).nothrow()).exitCode === 0 },
      }),
    };
  },
});
```

A trial runs in three steps: `setup` builds the case's world, the workflow runs in it, and
`evidence` gathers what grading needs before the world is deleted. The lab then writes the
[trial record](#trial-record). Nothing after that touches the world.

| Field | Means |
| --- | --- |
| `version` | required semver: when kept trials go stale. Bump it for any change to the workflow, `setup`, a fake or anything else a trial runs that should rerun trials. A function, `() => pkg.version`, is called once per command. [Versions](#versions) |
| `workflow(trial)` | loads the workflow, as it ships. It is the only way `target.ts` may reach the workflow's code: a module imported at the top of `target.ts` loads before the fakes, and keeps the real functions. Import types with `import type`. It may load a copy `setup` made in `trial.scratch`, for a workflow that finds its project from its own file; mock that copy's modules. A workflow with `events` is run on a case by its `event`, [below](#event) |
| `setup(trial)` | builds the case's world: reads its input, starts the fakes, checks preconditions. It may set `process.env`, which only this trial sees. It returns what the run needs, below |
| `params` | every parameter, each with its default or `required()`. `trial.params` is typed from it; a parameter not declared here is refused, and a `required()` one with no value refuses the run |
| `sandbox` | who isolates the trial, and where it may go; [below](#sandbox) |
| `limits` | `{ setup, workflow, after }`: `setup`'s limit, the workflow's, and `evidence`'s and cleanup's; `10m`, `30m` and `10m` unless set. `after` also limits `facts`, the code graders, `compare` and `capture.ts`; a grader workflow's default timeout is `workflow` |

What `setup` returns, each part optional:

| Field | Means |
| --- | --- |
| `argv` | the workflow's arguments, as `awf run {file} -- {argv}` gives them |
| `event` | `{ runId, name, data, eventId? }`: for a workflow with `events`, which takes no `argv`, the event that starts its run, as `awf emit --id {runId} {name} {data}` sends it; [below](#event) |
| `stubStages` | `{ stage: value }`, or `{ stage: () => value }` to build it when the stage is entered: those stages return the value instead of running, side effects included, so `setup` recreates what later code reads |
| `stopAfterStage` | end the run once this stage returns. The stages after it never run, and the workflow returns no result |
| `evidence({ result, stages })` | runs once, in the world, after the workflow ends however it ended. `result` is `undefined` unless it returned, and `stages` holds what its own stages returned. It returns `{ files?, values? }`: `files`, paths or globs in `trial.scratch` to copy out for graders that read the trial; `values`, raw JSON for `facts` to read. It gathers and never grades |

**A stage named in `stubStages` or `stopAfterStage` that the run never enters** errors the trial
as the dataset's (exit 5) and stops the run, since it is nearly always a misspelt stage and would
repeat in every case. This applies when the workflow ended without an error. A case whose
workflow should end before that stage leaves it out of what `setup` returns for that case.

**When something throws.** A workflow that throws or runs past `limits.workflow` fails the trial as
the workflow's: the record keeps the error, `evidence` still runs, and no grader runs. An
`evidence` that throws or runs past `limits.after` errors the trial as the dataset's.

### A workflow an event starts {#event}

A workflow with `events` is run on a case by the event that starts it, never by `argv`. A
`setup` that returns both, or no `event` for such a workflow, or one for a workflow without
`events`, errors the trial as the dataset's.

| Field | Means |
| --- | --- |
| `runId` | the run's id, as its sender names it with `awf emit --id`: the workflow reads it as `wf.runId`. Letters, digits, `.`, `_`, `@` and `-` |
| `name` | one of the workflow's `starts`, or of its `events` when it has no `starts` |
| `data` | checked against that event's schema |
| `eventId` | the event's id, as `awf emit --event-id` gives it, for a workflow that names a stage by it; absent, awf makes one, `awf.` and random hex |

Before the workflow runs, a name it doesn't declare or doesn't start on, or data its schema
refuses, errors the trial as the dataset's, code `events`. The workflow's `prepare` gets no
arguments, as a run an event starts does, and its `id(args)` isn't called. The workflow gets the
event as `wf.started`, `from` `operator`, and the first wait on it takes it: `wf.receive()`, or a
`wf.select` or `wf.race` with a branch on `wf.signal` of its name.

The trial is still a plain `awf run`, one attempt that never parks, and no other event reaches it.
What only an event run could give errors the trial at once as the dataset's, code `events`,
rather than wait out `limits.workflow`:

- **A wait on a later event**: a `wf.receive()` after the one that took the start event, even
  with a `wf.timer` set, and a `wf.select` or `wf.race` with a branch on any `wf.signal` once the
  start event is taken. Making a signal is fine; only a wait on it errors.
- **An agent opened with `keepAlive`**, which only a run that parks takes. A case can't run such
  a workflow.

So a case covers the phase before the workflow's first such wait, and `stopAfterStage` ends the
run there. The rest works as in any run without events, which isn't quite an event run:

- `agent.start()`, and a wait whose branch is an agent or a participant, are refused by awf and
  fail the trial as the workflow's.
- `prepare` and `wf.cwd` see the trial's folder, `trial.scratch`, not the workflow's project.
- `wf.emit`'s sender is the trial's run, and `wf.started` has no `source`.

### The trial {#trial}

`setup` and `workflow` get the trial: one run of the case, with its own scratch folder and fakes.
`input` and `dir` are the case's, the same for each of its trials.

| Call | Does |
| --- | --- |
| `trial.dir` | the built case folder: the data folder's `shared/`, or what the key's `shared` names of it, with the case's `input/` over it |
| `trial.input` | `input.json` in that folder, parsed, or `{}` |
| `trial.readJson(name)`, `trial.readText(name)` | a file of that folder |
| `trial.scratch`, `trial.root` | the trial's empty working folder, the run's `--cwd`; your code's folder, or the `--against` one |
| `trial.params` | the trial's parameters, each a string |
| `trial.mock(name, module, fakes, { real? })` | replaces every function the module exports, as `jest.mock(path)` with no factory does, and returns their `bun:test` mocks. Unlike jest, a call to one not faked errors the trial instead of returning `undefined`, even if the workflow catches the error. Unlike Bun's `mock.module`, it takes the imported module, not its path, so the fakes are typed, and nothing is left real by omission. `real` keeps named ones real; classes stay real unless faked. The record keeps the calls under `name`. `node:*` and `bun` can't be mocked |
| `trial.fake<T>(fakes, { name? })` | a strict typed stand-in for an object, such as a client a factory returns: a member not given is refused when called. Its calls are kept under `name`, `fake`, `fake2` and on unless given |
| `trial.mockFetch(routes)`, `trial.mockFetch.requests` | answers the workflow's `fetch` by `"{METHOD} {URL pattern}"`, each route with a literal host, and records the requests. A host no route names is refused unless it is in `sandbox.network.code` or the case lets it through with `trial.mockFetch.allow(host)`, for a live host its input names; in the box, the box's network still decides what it reaches. A client on Node's `http` or `Bun.fetch` isn't seen: mock its module |
| `await trial.require(what, check)` | a precondition, in `setup`: if `check` is falsy or throws, the trial errors as the dataset's before the workflow runs |
| `trial.cleanup(fn)` | runs after `evidence`, even when the run failed; the last given runs first |

A name is used once across `trial.mock` and `trial.fake`. A module that reads a setting from
`process.env` as it loads, and throws without it, is never imported at the top of `target.ts`:
`setup` sets `process.env`, `await import`s the module, and passes it to `trial.mock`. Only a
module that does more as it loads, such as connecting, needs `mock.module` before its import.

A fake or route never called is listed on the case's report line. Don't fake the date with
`setSystemTime`, which freezes the engine too; fake the workflow's own clock function. Two cases
in a row that fail a precondition stop the run: the environment isn't ready, and the rest would
fail alike.

### `sandbox` {#sandbox}

| Field | Means |
| --- | --- |
| `by` | `"lab"`, the default: the lab runs the whole trial, `setup`, the workflow and every agent, inside [the box](#the-box). `"workflow"`: the lab adds no sandbox; the agents run in the sandboxes the workflow opens, and the network is checked after each trial instead of enforced |
| `provider` | the box's sandbox: `"srt"`, the only one and the default; used only with `by: "lab"` |
| `read` | folders the box reads besides your code, read-only, each a path relative to `target.ts`, such as `"../../../other-checkout"`; only with `by: "lab"`. The box hides keys and secrets in each as in your code: [what it hides](#box-read) |
| `network.agents` | domains an agent's own commands may reach besides its model |
| `network.code` | hosts the workflow's own code may `fetch` unfaked |
| `network.webSearch` | `true` keeps the agents' web search. cursor keeps its web tools whatever this says, so without it a trial that runs a cursor agent errors |
| `network.sockets` | host unix sockets an agent may connect to, each a socket or a folder of them |

Everything is closed unless listed, so a trial that reaches further errors as the dataset's.
Under `by: "workflow"`, a trial whose agents ran with no sandbox errors too.

The trial record's `reach` holds what each sandbox was set to allow, not what its agents did:
`webSearch: false` there means their web search was turned off, not that their tool calls were
checked. The record keeps no tool calls.

## The trial record {#trial-record}

What the lab keeps when a trial ends, and all that grading reads:

```jsonc
{
  "result": { "ticket": "t-7", "action": "refund", "refunded": 24 },  // what the workflow returned
  "stages": { "decide": { "action": "refund", "amount": 24, "reply": "…" } },  // what its own stages returned
  "stubbedStages": { "read": { … } },                                 // the values the case gave
  "calls": { "shop": { "refund": [["o-1", 24]], "findOrder": [["o-1"]] } },
  "requests": [{ "method": "POST", "url": "https://helpdesk.example/…/replies", "body": "…" }],
  "values": { "testsPass": true },                                    // from evidence
  "files": ["findings.json"]                                          // from evidence
}
```

- **A run stopped by `stopAfterStage`** has `"stoppedAfter": "decide"` and no `result`.
- **A stubbed stage is never in `stages`.** It is under `stubbedStages`, so a case's own input
  can't be graded as the workflow's work by mistake.
- **`calls`** is `calls.{name}.{function}`, each call's arguments as JSON. An argument JSON can't
  hold, such as a function, is gathered in `evidence` instead.
- The resolved sandbox and limits, cost and timings sit beside the record.

## `grading.ts` {#grading-ts}

Everything that decides a grade, from reading the trial record to the verdict. A change here
reruns no trial: `score` grades the kept records again.

```ts
import { better, defineGrading, sentences, workflowGrader } from "@agentswf/lab";
import type { Ruling } from "../../workflow";
import { amountNamed } from "./graders/amount";
import type target from "./target";

export default defineGrading<typeof target>({
  facts: (record) => {
    const ruling = record.stages.decide as Ruling;
    return { action: ruling.action, amount: ruling.amount };
  },
  graders: [
    amountNamed,
    workflowGrader(() => import("./graders/tone"), { name: "tone", version: "2.0.0", reads: "trial" }),
    sentences({ agent: "claude/claude-sonnet-5-6", voters: 3, version: "1.0.0" }),
  ],
  pass: "2/3",
  compare: better.paired({ primary: "passed", guards: [{ metric: "cost", margin: 0.01 }] }),
});
```

| Field | Means |
| --- | --- |
| `facts(record)` | the [trial record](#trial-record) as flat facts: strings, numbers, booleans or `null`. The key's `expect` checks them, and graders read them. It runs outside the trial, in your checkout, so it can be fixed and run again on kept records. A fact that comes out `undefined`, or a `facts` that throws, errors the trial as the dataset's (`facts-missing`) |
| `graders` | the [graders](#graders), run in this order after `expect` |
| `pass` | the bar for every case: `"all"`, the default, or a fraction such as `"2/3"`; a key's `pass` wins |
| `compare` | what "better" means when two columns are compared; [below](#compare) |

`defineGrading<typeof target>`, with `import type target from "./target"`, types `record.result` as
the workflow's result (`undefined` for a run that stopped) and `record.values` as what `evidence`
returns. The import is type-only, so grading never loads the target or the workflow. The values in
`record.stages` and `record.stubbedStages`, and the arguments in `record.calls`, are `unknown`
and are cast, since a workflow doesn't declare its stages and the calls went through JSON.

### Graders {#graders}

A trial is graded by the key's `expect` first, then by `graders` in the order listed. Once one
fails the trial, the deciding graders after it are skipped, so list the cheap ones first; `score`
grades a skipped one once nothing before it fails. There are three kinds, and each takes a
`version` (semver, required), a `name`, and `manual: true` if it runs only under
`score --grader`:

- **A code grader**, `defineGrader({ name, version, reads, manual?, grade })`, for a rule that
  holds for every case. It runs in a process of its own in your checkout, so it can import your
  code.
- **A grader workflow**, `workflowGrader(() => import("./graders/x"), { name, version, reads,
  manual?, timeout? })`: a workflow, run with `awf run`, whose agents decide what code can't. It
  reads its trial with `gradeCase()` from `@agentswf/lab`, including its own earlier parts, so it
  can judge only what the key's change touched, and returns a grade as its result. Its cost is
  grading's.
- **`sentences({ agent, version, voters?, name?, manual? })`**, the lab's own grader for the key's
  `must` and `must-not`. `agent` is `{harness}/{model}`. Each sentence is put to `voters` agents
  (odd, up to 9; 3 unless set), each given one sentence, the result, the facts, the stages'
  values and the saved files, and the majority decides; fewer agreeing is `unsettled`. A sentence judged from saved files is marked
  "read, not run". It is named `sentences` unless given a `name`, and a second one must be given
  its own. A key with `must` or `must-not` needs a `sentences` grader that isn't `manual`: `run`
  refuses (2) and `case check` fails the case otherwise.

`reads` says what a code grader or grader workflow is given. Every grader gets the case (its
name, folder, input, key without the marker, and `key/`), the facts and the parameters;
`reads: "trial"` adds the result, the stages' values, the trial's working folder (`null` under
`score`) and the saved files.

A **manual** grader never decides a verdict, stops none after it, and makes no grade stale when
added. `score --grader {name}` grades with it alone, and the report gives its agreement with your
labels and with the deciding verdict, and its cost. That's how you try a second judge, such as a
`sentences` on another model with its own `name`, on trials you already have.

Each grader returns:

| Field | Means |
| --- | --- |
| `verdict` | `"passed"`, `"failed"` or `"undecided"` |
| `numbers` | `{ name: { count, of } }`, summed across trials, or `{ name: { value } }`, shown as a median |
| `reasons` | `[{ about, text }]`, shown in the report |
| `parts` | one per thing judged, each with its label, why, and votes |
| `notApplies` | alone: the grader doesn't apply to this trial |

A grader that throws errors the trial as grading's.

### `compare` {#compare}

```ts
compare: better.paired({ primary: "passed", guards: [{ metric: "cost", margin: 0.01 }] }),
```

A **metric** is `passed` (1 or 0), `cost` (the trial's estimate in dollars), `seconds`, or a
grader's number as `{grader}.{name}`, a count read as its fraction. `cost` and `seconds` are
better lower, the rest higher. Errored and leaked trials are left out.

**`better.paired(options)`** compares the two columns case by case, each case's trials averaged
first. It is built for 5 to 40 cases with a few trials each.

| Option | Means |
| --- | --- |
| `primary` | the metric that decides |
| `guards` | `[{ metric, margin }]`: metrics that may not get worse by more than `margin` |
| `metrics` | `{ name: { direction?, onFailure? } }`: which way is better, and what a trial whose workflow failed scores: a number, or `"missing"` to leave it out, the default. `passed` always scores 0 |
| `minWon` | cases the column must win on the primary before it can be better; 6 |
| `looks` | case counts at which "better" may be claimed early, such as `[8, 16]`; the planned count is always the last |
| `minGain` | the smallest gain worth having: at an early look, a column that can no longer reach it stops, undecided |
| `equivalence` | how close to 0 the difference must be shown for a tie |
| `tiebreak` | `[{ metric, margin }]`: decide by these, in order, when the primary is shown equivalent; needs `equivalence` |
| `confidence` | for every interval; 0.95 |

- **Worse** is said as soon as it shows, from 5 cases on.
- **Better** is said only at a planned look, so checking early doesn't make a chance gain look
  real.
- **Tie**, at the planned end: no difference shown; with `equivalence` set, the difference shown
  within it, and undecided otherwise.
- **Undecided**: the reason says roughly how many more cases would settle it.

**`better.mean(fn, { direction?, onFailure? })`** compares the mean of your own number per trial,
paired by case. **`defineComparison({ compare })`** is a rule of your own: `compare` gets
`{ reference, column, planned }`, each trial with its `passed`, `numbers`, `cost` and `seconds`,
and returns its decision, `{ decision, stop, reason, metrics }`, where `decision` is `better`,
`worse`, `tie` or `undecided`. `stop` matters only to the loop: `run` runs every trial it
planned. Its optional `room({ reference, planned })` says, from the
start's trials alone, how many cases a column could still win and how many it must:
`{ canWin, needed, what }`. `better.paired` on `passed` gives one (a case the start passed in
every trial can't be won; `needed` is `minWon`); on any other primary it can't tell.

## A case {#case-folder}

```text
cases/day-30/
  input/               what the trial is given: files, and input.json for small values
  key.md               everything about the case the trial must not see
  key/                 optional: files graders need
    good/record.json   optional: the known good record
```

`input/`, over the data folder's `shared/` or what the key's `shared` names of it, is all `setup` reads. A value one case needs, such as
a ticket id, goes there as a file too.

### `key.md` {#key-md}

```markdown
---
marker: lantern-copper-walrus-tangerine
expect:
  action: "refund"
  amount: { min: 24, max: 25 }
  _turns_blocked: 0
must:
  - the reply apologises for the chipped lid
must-not:
  - the reply blames the customer
pass: 2/3
holdout: true
tags: [damage]
---

Why this case exists.
```

| Field | Means |
| --- | --- |
| `marker` | random words `case new` writes. If they turn up where the workflow ran, the trial is leaked. It catches a copied key, not one read and reworded |
| `expect` | facts and their values. A string matches exactly. A number may be a bound: `{ max: 3 }`, `{ min: 1 }` or both. A name starting `_` is a [run fact](#run-facts) |
| `must`, `must-not` | sentences the [`sentences`](#graders) grader decides. Edit one and it is judged again |
| `pass` | this case's bar, over `grading.ts`'s |
| `known-failing` | `true`: the case is expected to fail, and its verdict doesn't change the exit code. One that passes is reported "now passing", and at fewer than three trials the report says to confirm it with `--trials 3` |
| `holdout` | `true`: kept for a final check. `run` and `--failed` leave it out, `run --holdout` runs it alone, and a loop never tunes on it |
| `tags` | words the report groups cases by and `--tags` picks them by; no grader reads them |
| `shared` | the paths in the data folder's `shared/` this case is built with, each a file or a whole folder, such as `[policy.md, history/01.bundle]`. Left out, the case gets all of `shared/`; `[]`, none of it. A path `shared/` doesn't hold is refused |
| `draft` | `true`: never graded. `case new` and `case capture` write it |
| `captured` | `{ run, mark, note? }`: the trial or `awf run` a captured case came from, by its id, and its mark. `case capture` writes it |

The key is read strictly: an unknown field is refused, and `no` is not a boolean. The body is
notes for people, and the lab never reads it. Editing a key reruns no trial: `score` grades again.

### Run facts {#run-facts}

The lab counts each trial's turns from the run's own record. A key names them in `expect`;
`facts` may not return them, and any other `_` name is refused when the key is read.

| Fact | Counts |
| --- | --- |
| `_turns` | every turn of the run |
| `_turns_{outcome}` | the turns that ended so: `_turns_answered`, `_turns_unanswered`, `_turns_blocked`, `_turns_timed_out`, `_turns_failed`, `_turns_cancelled` |
| `_turns_by_{agent}` | the turns the workflow started for that agent, over every nested call and attempt; 0 for one opened that took none |

A nudge is part of its turn, and a compaction is no turn. A turn a message to the agent started
counts in `_turns` and its outcome's, not in the agent's. An agent's name is as the workflow gave
it, quoted in YAML when it holds `@` or `.`; a misspelt one shows only at run time, as
`facts-missing`.

### Known good records {#known-good}

`key/good/record.json` is a record a person vouches for, in the [trial record](#trial-record)'s
shape, with the files `evidence` saved beside it. Only the parts `facts` and the code graders read
need to be there:

```json
{ "stoppedAfter": "decide", "stages": { "decide": { "action": "refund", "amount": 15, "reply": "…" } } }
```

`case check` grades it with `facts`, `expect` (without run facts, since no run took a path) and
the deciding code graders, so it proves the key and the grading right before anything is spent.
No `setup`, workflow or agent runs, so it takes milliseconds. One that fails, errors or is
undecided means the case is wrong, not the workflow. With no file saved beside the record, a
grader with `reads: "trial"` is left out, and `case check` says so.

The usual way to get one is `case pin {trial id}` on a trial you judged right, so its shape is
the workflow's own; it also labels the trial good. It takes a trial that failed, since that's how
a wrong key is found: you vouch for the trial, and `case check` then fails on the key. It refuses
a trial that errored, leaked, threw, stopped itself or kept no record, and replacing a record
without `--replace`. One written by hand is allowed, for before any trial exists.

Every `loop run` first checks the tuning cases' known good records, and `loop final` the held-out
cases', and is refused (2) while one fails. A known good record is never built into a case, nor
searched for as a leak.

## `awf-lab.config.ts` {#config-file}

Optional: the project's settings, its [loops](#loop), and datasets whose data is elsewhere. Paths
in it are relative to `evals/`; the globs in `ignore` and a loop's `edit` are relative to the
project, as git shows paths.

```ts
import { defineLab } from "@agentswf/lab";

export default defineLab({
  reuse: { days: 14 },
  ignore: ["docs/**"],
  datasets: {
    reviewbench: { eval: "./review", data: "../../reviewbench/data", params: { helpdesk: "none" } },
  },
});
```

| Field | Means |
| --- | --- |
| `store` | where every run of the project is kept, in place of `~/.awf/lab/{project}-{first commit}`; the local file's wins |
| `reuse.days` | days a kept trial may stand in for a new one; 14, or 0 for never |
| `ignore` | files that aren't code under test, such as docs: the box hides them, and a loop's copy leaves them out. It has nothing to do with reuse |
| `datasets` | entries by name: `eval` and `data`, each the folder of the entry's name unless set; `params`, over `target.ts`'s defaults; and `records`, below |
| `loops` | entries by name; [the loop](#loop) |

**`records`** is a folder, usually in the data's repository, where `run`, `score` and `label`
copy the dataset's records, under `{records}/{the project's first commit}/`, so another clone
reuses its trials. [What is kept](#store).

## `awf-lab.local.json` {#local-file}

This machine's settings, datasets and loops, private ones included. It's JSON, so a script can read
it without running anything.

```jsonc
{
  "$schema": "../node_modules/@agentswf/lab/schema/local.json",
  "store": "~/research/lab-store",
  "concurrency": 4,
  "allowance": 80,
  "datasets": {
    "air-1": { "eval": "./review", "data": "../../review-data/air-1",
               "params": { "helpdesk": "gitlab.com/{group}/{repo}" },
               "records": "../../review-data/records/air-1" }
  }
}
```

- **It must be git-ignored.** The lab checks with `git check-ignore`, and refuses to read the file
  otherwise. `case new` writes the line in `evals/.gitignore` when it makes a dataset.
- **The box and a loop's copy never include it.**

| Field | Means |
| --- | --- |
| `store` | as in the config, and over it |
| `concurrency` | trials that may run at once, across cases and columns; 1 unless set. Set it to what the agents' accounts allow at once |
| `allowance` | how full the plan's usage window may get, in percent, before a loop pauses; 90 unless set |
| `datasets`, `loops` | entries, as in the config; one with a config entry's name adds to it |

## Resolving a setting {#resolving}

Most fields are set in one file. Where more than one level can set a field, the later wins:

| Field | Default | Set in, in order |
| --- | --- | --- |
| `pass` | `all` | `grading.ts`, the key |
| `params` | none | `target.ts`'s defaults, the dataset entry, the loop entry, `--param` and `--vary` on `run` |
| `trials` | 1 | the loop entry, `--trials` on `run` |
| `limits` | `10m`, `30m`, `10m` | `target.ts`, `--limit {phase}={duration}` on `run` |
| `store` | `~/.awf/lab/{project}-{first commit}` | the config, the local file |
| `concurrency` | 1 | the local file, `--concurrency` |
| `allowance` | 90% | the local file, `--allowance` on `loop run` |

`reuse` and `ignore` are in the config only. A loop entry's values apply to that loop's runs only.
[`config`](#config) prints every resolved value and the file it came from, and each run records
the values it ran under.

## Versions and reuse {#versions}

Two things carry a version, each written where it is defined:

| What | Where | A new version means |
| --- | --- | --- |
| the target | `defineTarget({ version })` | its kept trials are stale |
| a grader | `defineGrader`, `workflowGrader`, `sentences` | its grades are stale; `score` grades again, and no trial runs |

A version is semver, `MAJOR.MINOR.PATCH`, with an optional pre-release tag and build part, matched
on its major, minor and pre-release tag:

| Change | Example | Kept trials or grades |
| --- | --- | --- |
| major or minor | `3.2.0` → `3.3.0` | stale |
| pre-release tag | `3.3.0` → `3.3.0-tone-rubric` | stale, and kept apart from every other tag |
| patch | `3.2.0` → `3.2.1` | still used: the change is recorded as one that doesn't matter |
| build part | `3.2.0` → `3.2.0+typo` | still used: a note |

**On a branch, bump with a pre-release tag** that names the change, such as `3.3.0-tone-rubric`.
Two branches that each bump from `3.2.0` then don't share trials. At the merge, keep the tag and
main reuses the branch's trials, or drop it to `3.3.0` and main runs them fresh.

**A kept trial is reused**, for at most `reuse.days`, while all of these match:

- the target's version;
- the versions of `agentswf` and `@agentswf/lab`, exactly;
- the resolved parameters, `sandbox` and `limits`, as values (`60s` and `1m` are one limit;
  `sandbox.read` is its paths as written, never what its folders hold);
- the built case, `input/` over `shared/` or what the key names of it, by its content.

The lab never looks at the code. A change you didn't version reuses the trials, and `--fresh`
runs them again. Errored, leaked and stopped trials are never reused, nor one whose workflow
threw, so a fix to the bug shows on the next run, and more trials than before
runs only the difference.

**A kept grade is reused** while the grader's version, its settings (a `sentences` grader's
`agent` and `voters`), the facts it was given and the part of the key it reads stay the same. So
editing `expect` pays no voter again, and a fix to `facts` grades again only where the facts
changed. Facts are never kept for reuse: they're read off the trial record each time grading runs.

**Columns.** Two columns in one command with the same version and the same resolved settings are
refused, since they would share each other's trials. An `--against` column needs a different
version from every other column; `--vary` columns differ by a parameter. A loop doesn't use your
version: it versions its start and each try by its own ids, so a new loop shares no trial with
one before it.

## Outcomes, verdicts and exit codes {#outcomes}

A trial's outcome is the first of these that applies:

| Outcome | When |
| --- | --- |
| leaked | the marker, or a copy of a `key/` file other than `key/good/`, turned up |
| errored | the trial measured nothing about the workflow. The report says whose it was: the **dataset's** (`target.ts` threw, a fake missing, a precondition failed, a stage never entered, reach, `facts-missing`), **grading's** (a grader threw), the **harness's** (the agent's harness stopped it), the **provider's** (a login was missing; tried once more), or the **lab's** |
| stopped | the workflow stopped itself with `wf.stop`; it counts as failed in the case's verdict |
| failed | `expect` or a grader failed it, or the workflow failed or timed out. A turn that timed out or went unanswered is the workflow's failure |
| undecided | a grader couldn't tell |
| passed | every grader with a verdict passed it |
| graded by numbers | the graders gave numbers only |
| not graded | no grader applies, or the key is a draft |

A case's verdict over T trials, with `pass` bar b: **passed** when at least b × T passed;
**failed** when more than half failed; **flaky** when some passed and some failed;
**unclear** otherwise. The report shows each case's last five verdicts: `✓` passed, `✗` failed,
`~` flaky, `?` unclear. They come from earlier runs of your checkout's column under the same
parameters, on this machine; a run that only reused trials adds none.

### Exit codes {#exit-codes}

`run`, `score`, `report` and `case check` judge cases, from the reference column only, and exit
with the first code that applies:

| Code | Means |
| --- | --- |
| 4 | the lab broke, or a trial errored by the lab or was cancelled |
| 2 | refused before any work: a usage error, or a folder missing what it needs |
| 1 | a case that must pass failed. For `case check`, a key or a known good record failed |
| 3 | the run stopped on preconditions, and no other trial is broken |
| 5 | a trial errored by the dataset, by grading or by the harness, or leaked |
| 3 | a case is flaky or unclear, the run stopped on its budget or was partial, or nothing was graded |
| 0 | every case that must pass passed |

A known-failing case's verdict never changes the code; a trial of it that errors or leaks still
does.

The loop's commands have their own:

| Code | Means |
| --- | --- |
| 0 | done, whatever was decided: a discarded try, a stall, and a `final` that was worse or undecided are all results |
| 1 | `loop final` or `loop patch`: nothing kept, so nothing to check or patch |
| 2 | refused: an unknown flag, a changed entry, a failing known good record, or the store held when the loop starts |
| 3 | stopped on the budget or on preconditions, or with nothing to read: no trial was the workflow's, or no try could win enough cases |
| 4 | the lab broke |

`case new`, `case capture`, `case pin`, `label`, `runs`, `config` and `report --loop` exit 0 when
done, 2 when refused, and 4 when the lab broke.

## The report {#report}

The report lists each case that didn't pass, with its passes, the first failing check and its
history, then the totals: verdicts, trials (errored by whom, leaked), median time and estimated
cost per trial with grading's apart (with columns, each column's in its row of the table), the
sentences judged, each grader's pooled numbers and, with one trial a case, the median time per
stage. It says when grades are out of date, with the `score` command, and ends with the exit code
and, when a case didn't pass, the `report --case` command for the first. A run stopped at
`--budget` says how many trials it didn't run; running it again reuses the ones it did.
`report --case {name}` shows each trial's id, result, nonzero run facts, grades and reasons, and,
for a failed trial, what each of its stages returned; then once the commands to label a trial and
open its agents' logs. `report --json` carries the same: the stop, the reference's code, each
column's medians and summed estimates, and each case's trial ids.

Cases are the independent units: a case's trials are never pooled as if independent. Each
interval is a 95% confidence interval, `95% CI`.

- **Cases passed**, with an interval: `5/7 cases passed, 95% CI 36–92%`.
- With several trials a case, the **mean of each case's pass fraction**, left out when it is the
  share of cases passed, as when every case's trials agree, and **pass^k** (cases whose k trials
  all passed) and **pass@k** (cases where any passed).
- With columns, each column's **difference from the reference on the same cases**: "no
  difference shown" until at least six cases changed the same way; when no case came out
  differently, that line alone. Then `compare`'s decision.
- With tags, a line per tag.

## Labels and capture {#labels}

`label` keeps your mark on a trial, good or needs-work, by its trial id, so a reused copy keeps
it; a newer mark replaces an older one. The report gives each agent grader's agreement with your labels: of
the trials you marked good, how many it passed; of those you marked needs-work, how many it
failed, each disagreement with your note. The first deciding `sentences` grader is marked "not
checked against a person" until ten trials it graded are labelled, three of them needs-work.

`case capture {trial id}` copies a trial's case into a new one, and labels the trial with its
mark. With `--good`, the key's `expect` is drafted from the trial's facts, strings over 60
characters left commented out since prose won't match word for word, and the trial's record
becomes the new case's [known good record](#known-good). Given an `awf run` id, `case capture`
calls the dataset's `capture.ts`, `defineCapture(({ run, root }) => cases)`, to build cases from a
real run, each with its `name`, `input`, `files` and drafted `facts`; `--good` then needs a run
whose last attempt completed. A captured key is a draft until you remove `draft: true`.

## The box {#the-box}

With `sandbox: { by: "lab" }`, the default, each whole trial, `target.ts`, the workflow and its
agents, runs as `awf run --in` in one [srt](/guide/sandboxes) sandbox, so it runs where srt does, on
macOS.

- **It reads** your code's folder, the built case folder and the folders `sandbox.read` names,
  plus what awf adds: the system, Bun, awf, each harness you're logged in to, and what
  `node_modules` links lead to.
- **It doesn't see** any case but its own, of which it sees only `input/`, nor any data folder's
  `shared/`: what its case gets of it is in the built case folder. Nor any eval folder's `grading.ts`,
  `graders/`, `capture.ts` and `brief.md`, a loop's brief, the config, `.git` and the git
  directories a worktree's `.git` names (a committed key is in its history), files git ignores but
  `node_modules` (such as `.env` and the local file), the same in each repository inside your code
  (a bare one whole), the records folders, `ignore`'s files, the lab's store or your home folder.
  `target.ts` and what it imports, such as a helper beside the eval folders, stay readable.
- **Your code isn't copied.** The trial runs it where it is, read-only, and `trial.scratch` starts
  empty. A workflow that reads a file beside its own, from `import.meta.dir`, reads your
  checkout's, or the `--against` folder's: an untracked file is there, one git ignores is hidden
  as above. A loop's tries run on a copy holding what git would, tracked and untracked files but
  none it ignores, with your `node_modules` linked in. Data a case needs goes in its
  [case folder](#case-folder) instead.
- **It writes** only the trial's own folders.
- **It reaches** `network.agents`, `network.code` and each logged-in harness's model domains, and
  the sockets `network.sockets` lists. `network.webSearch` keeps the agents' web search.
- **Logins**: claude through `CLAUDE_CODE_OAUTH_TOKEN`, cursor through `CURSOR_API_KEY`, codex
  and pi through a copy of their `auth.json`, written back after the trial when refreshed. Your
  harness state is never in the box.

The workflow's own sandboxes are set aside inside the box: srt doesn't nest, so its agents run in
the box instead. Under `by: "workflow"` nothing is hidden, and the marker check is all that
catches an agent that copies a key: keep a dataset whose agents can reach your repository in the
box.

### Folders beside your code {#box-read}

```ts
sandbox: { read: ["../../.agents", "../../../../billing-api"] },
```

`sandbox.read` lets the box read more than your code: a repository's shared skills, a sibling
checkout. Each folder is read-only, and the box hides in it what it hides in your code, in it and
in any repository inside it:

- its repository's `.git`, and the git directories a worktree's or submodule's `.git` names; a
  bare repository whole;
- what git ignores there but `node_modules`, such as a `.env`;
- every case's `key.md` and `key/`, and each eval folder's `grading.ts`, `graders/`, `capture.ts`
  and `brief.md`, and `evals/awf-lab.config.ts`: another workflow's evals too, and a folder that is
  itself a `cases/`. Names match in any case, as a Mac's disk finds `KEY.md` for `key.md`.

Your code's own hiding still holds when a folder holds your code. A path inside your repository is
read as each column's code holds it, an `--against` worktree's or a loop's copy; one outside it is
the same folder for every column.

A folder is refused when it isn't in a git repository, since nothing then says which of its files
are secrets; when git ignores it; and when it lies in a case folder, a grading file or anything
else the box hides. What the box can't know stays readable: another project's cases' `input/` and
`shared/`, a records folder or loop brief its config puts elsewhere, a secret git tracks, and
what a link inside the folder leads to, such as a `cases/` reached through a link.

## The loop {#loop}

A loop is an entry of `loops` in the config, or in the local file for a private one:

```ts
loops: {
  desk: {
    dataset: "tricky",
    brief: "./tricky/brief.md",
    edit: { allow: ["*.ts"], deny: ["days.ts", "shop.ts", "helpdesk.ts"] },
  },
},
```

| Field | Means |
| --- | --- |
| `dataset` | required: the dataset it tunes on. It needs a `compare` |
| `brief` | required: plain prose for the proposer, relative to `evals/`: what to improve, and what is known about the problem |
| `edit.allow` | required: globs of the files a try may edit; `["**"]` for anything |
| `edit.deny` | globs a try may not edit though `allow` matches them |
| `proposer` | `{harness}/{model}`; `claude/claude-sonnet-5-5` unless set |
| `trials` | trials per case in each try's run; 1 |
| `params` | over `target.ts`'s and the dataset entry's, for every trial of the loop |
| `cases`, `tags` | tune only on these cases, or those with one of these tags, among the cases not held out |
| `spread` | `false` skips running the start twice before the first try; `true` unless set |

`awf-lab config --loop {name}` prints the entry resolved, with the files every try is denied.

```text
<!--@include: @/../packages/lab/src/help/loop.txt-->
```

The entry is read when a loop starts, and the loop's record keeps what it said. A resume refuses
an entry that changed since, naming each field that differs; `loop run {name} --new` starts a
new loop from the entry as it is now, and keeps the one before. A loop's id is
`{name}-{yyyymmdd-hhmmss}` of its start. `loop run`, `final` and `patch` act on the newest loop of
the name, and `report --loop {id}` reads an older one. When it stops:
[When it stops](/guide/autoresearch#when-it-stops). The stall counts only the tries of the current
command.

- **The start** is a copy of what git would hold in your repository, uncommitted changes
  included, less the datasets' cases, the records folders and `ignore`'s files, with your installs
  linked.
- **The tuning cases** run in an order seeded by the loop's name. Errored and leaked trials are
  left out of the proposer's feedback, and up to ten are listed for you; with no trial of the
  workflow's to read, the command stops, exit 3.
- **The spread**: if `compare` tells the start apart from itself, the loop warns that its
  decisions are noise-prone, and suggests a new loop with higher `trials`.
- **The room**: after the spread, when `compare` has a `room` and it says fewer cases can be won
  than are needed, the loop stops before its first try, exit 3: no try could be kept, however
  good. Add cases the workflow fails, or lower `minWon`.
- **The scope check** refuses a try that changed nothing, or changed a file `edit` doesn't allow,
  anything under `evals/` or in a `node_modules`, a file git ignores or one outside the project,
  or put a tuning key's marker or about forty characters of its text in a changed file. The
  proposer is shown both of `edit`'s lists, so it doesn't spend tries on files it can't touch.
- **`loop final`** runs under the loop's `params` and `trials`. Each check is recorded, and a
  second one says it was asked again.

What the loop keeps, in the store under `loops/{id}/`:

| File | Holds |
| --- | --- |
| `loop.json`, `brief.md` | what the entry said when the loop started, and the brief it read |
| `spread.json` | the start run twice: the cases that came out differently |
| `tries/{n}/try.json` | the try's outcome (kept, discarded, refused or failed), `compare`'s decision, why, and its estimated cost |
| `tries/{n}/proposal.json` | the proposer's hypothesis |
| `tries/{n}/change.patch` | the try's change against the code it started from |
| `tries/{n}/code/`, `tries/{n}/bundle/` | the try's copy of the code, and what the proposer read |
| `finals/{k}.json` | each `loop final` check |

With `records` set on its dataset, all of it but the code and bundles is also written to
`loops/{id}/` in the records folder. A clone rebuilds the code from the start commit and the
changes, so the loop goes on there; a loop started from uncommitted changes can't be rebuilt.

## What is kept {#store}

The **store** is one folder per project, `~/.awf/lab/{project}-{first commit}/` unless `store`
says otherwise, shared by every worktree and clone of it on the machine. It holds each run, each
trial's record and saved files, every grade, the labels, the workflows' own run folders and the
loops. Since it is named by the project's first commit, runs made before that commit drop out of
view once it exists.

With **`records`** set on a dataset, `run`, `score` and `label` also copy what grading needs into
that folder, to be committed: each run, its trials' records and saved files, their grades and the
labels, one file each so two branches never write the same one. Agents' logs stay in the store,
since a grader's run can fill them with a key. Every command reads the records back into the
store first, so a fresh clone sees the committed runs and reuses their trials. Records hold real
inputs and results ([the catch](/guide/evals#the-catches)).

The records are version `/1`, and the JSON each command prints with `--json` is published in the
lab's `schema/`. A record the lab can't read, such as an older one, is left out, never converted,
and [`runs`](#runs) counts it.
