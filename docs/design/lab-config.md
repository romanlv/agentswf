---
title: The lab's files and commands
type: design
status: draft
---

# The lab's files and commands

What a person writes to evaluate a workflow with `awf-lab`, and the commands that use it, designed
as if nothing existed yet.
**Draft 7, 2026-11-28. Nothing here is built.** It describes the
target, not a migration. Moving today's datasets to it is a task in
[[044-cases-for-a-workflow|story 044]].

It borrows from other eval and test tools: typed config from Vitest, Playwright, Braintrust and
Inspect AI; how a case runs kept apart from how it's graded, from the OpenAI Evals API; and
self-describing cases, from Harbor and LangSmith.

## What the lab has to be told

Before any file format, these are the facts only the person knows:

1. **Which code is under test.** The project the lab runs in.
2. **Where the cases are.** Any number of folders, in this repository or outside it. Some of
   them are private.
3. **How a case becomes a run.** Which workflow, what a case's input turns into (files, fakes,
   arguments), where the run stops, and which facts are read off it.
4. **What else shapes a run.** The sandbox, its network, time limits, parameters.
5. **How a run is graded.** Facts against values, rules written once, sentences an agent judges,
   and how many trials must pass.
6. **What "better" means**, when two versions are compared.
7. **When a change matters.** Which edits make kept trials and grades stale. Only the person
   knows that a reworded comment doesn't, and a reworded prompt does.
8. **This machine's settings.** Where results are kept, and how many trials run at once.
9. **For the loop**, the brief and what a try may change.

Each fact is written once, in one place. The rest of this document gives each one its place.

## Principles

1. **Code is configured in code, and data is only data.** Anything that names a function, a
   module or a workflow is typed TypeScript, imported rather than named by a string. Cases are
   files and front matter, so a data repository holds no code and needs no install.
2. **How a trial runs is kept apart from how it's graded.** They change for different reasons,
   carry different versions, and come from different checkouts in a comparison. So they're
   separate files.
3. **The code points at the data.** Cases can sit beside the code or in other repositories. A
   data repository never names the project it's for.
4. **A case describes itself.** Holdout, tags and pass rule are in its key, so no other file lists
   case names.
5. **Versions are declared, not derived.** The person says when a trial or a grader has changed
   in a way that matters, by its `version`. The lab never second-guesses that by looking at the
   code.
6. **One precedence order, and each value traceable to its file.** A field that belongs to one
   level is a type error at the others.
7. **Strict.** An unknown field, parameter or flag is refused, never ignored.
8. **No format markers in files people write**, such as today's `kind`. Types check the
   TypeScript, and a `$schema` checks the one JSON file. Records the lab writes keep theirs.
9. **Each run records its resolved settings.** A resume or a report reads them back, rather than
   working them out again from files that may have changed.

## The words

- An **eval folder** says how cases are run and graded: `trial.ts`, `grading.ts`, and optionally
  `graders/`, `capture.ts` and a loop's `brief.md`.
- A **data folder** holds cases: `cases/`, and optionally `shared/`, input every case gets.
- A **dataset** is a name, an eval folder and a data folder. It is what `--dataset` picks.
- A **grader** decides whether a trial passed, or gives it numbers. Some graders are code, some
  are agents.

## The files

```text
my-project/
  evals/
    awf-lab.config.ts         optional: project settings, loops, and datasets whose data is elsewhere
    awf-lab.local.json        git-ignored: this machine's settings, datasets and loops
    decide/                   an eval folder that is also its data folder: the dataset "decide"
      trial.ts
      grading.ts
      graders/tone.ts         optional: a grader workflow
      capture.ts              optional: turns a real run's input into a case
      brief.md                optional: what a loop's proposer is asked to improve
      shared/                 optional
      cases/
        day-30/
          input/              what the trial is given
          key.md              everything about the case the trial must not see
          key/                optional: files graders need; key/answer/ is a known right result
    review/                   an eval folder with no cases/: only datasets that name it use it
      trial.ts
      grading.ts
```

**Finding datasets.** A folder in `evals/` with a `trial.ts` is an eval folder. If it also has
`cases/`, it is a dataset of its own name. Every other dataset is an entry in the config or the
local file. An entry with a folder dataset's name adds to it, for example its `params` or
`records`, with `eval` and `data` defaulting to the folder. In the same way, a local entry with a
config entry's name adds to it, which gives a public dataset a private `params` value. The two
are combined field by field, and parameter by parameter, and where both set one the local value
wins. `awf-lab config` shows which file each value came from.

**Which checkout decides.** Everything that measures comes from the checkout that ran the
command: the dataset list, the data folders, `grading.ts`, `graders/`, `compare`, the config and the
local file. Only the code under test comes from each column. Another column (`--against`), or a
loop's copy, runs its own code with the `trial.ts` at the same path in it. So every column is
judged by the same rules.

### trial.ts

Everything that shapes a trial.

```ts
import { defineTrial, required } from "@agentswf/lab";

export default defineTrial({
  version: "3.2.0",
  workflow: () => import("../../workflow"),

  params: { model: "claude-haiku-5-5", helpdesk: required() },
  sandbox: {
    by: "lab",                             // the default; "workflow" trusts the workflow's own sandboxes
    provider: "srt",
    network: { agents: [], code: [], webSearch: false, sockets: [] },
  },
  limits: { setup: "2m", run: "5m", after: "2m" },  // the defaults are 10m, 30m, 10m
  save: ["findings.json"],

  async setup(trial) {
    const ticket = await trial.readJson("ticket.json");
    return {
      argv: [ticket.id, "--model", trial.params.model],
      stages: { read: () => ticket },
      stopAfterStage: "decide",
      observe: (_result, { stages }) => ({ action: stages.decide.action }),
      answer: (known) => ({ result: known.json("decision.json") }),
    };
  },
});
```

- **`version`** says when kept trials go stale. Bump it when a change to the workflow, `setup`, a
  fake or anything else a trial runs should rerun trials. [How versions work](#versions).
- **`params`** declares every parameter, each with its default or `required()`. `trial.params` is
  typed from it, and a parameter not declared here is refused.
- **`sandbox`** holds everything about isolation in one object, under the name the rest of awf
  uses:
  - `by` says who isolates the trial.
  - `by: "lab"`: the lab runs the whole trial (setup, the workflow and every agent) inside one
    sandbox. The trial sees only its case's input, as [below](#a-case).
  - `by: "workflow"`: the lab adds no sandbox. The workflow's agents run in whatever sandboxes
    the workflow gives them, and the network is checked after each trial instead of enforced.
  - `provider` names the lab's sandbox, `"srt"` by default. It's used only with `by: "lab"`.
  - `network.agents` is where an agent's own commands may go besides its model. `network.code`
    is where the workflow's code may go unfaked. `webSearch` and `sockets` are the agents' too.
    All are closed by default, so reaching further errors the trial.
- **`limits`** names each phase it limits: `setup`, the workflow's `run`, and `after` for
  `observe` and cleanup.
- **`save`** lists files copied out of the trial's folder when it ends, before the folder is
  deleted. A grader that reads the trial, rather than only its facts, grades those copies, so
  `score` can grade it again a week later. Today it's called `keep`.
- **`stages`** fakes stages: each returns the value given instead of running.
  **`stopAfterStage`** ends the run once that stage returns, so the stages after it never run, and
  `observe`'s `result` is `null`. Together they test one stage on its own. Today it's called
  `until`.
- **A stage named in `stages` or `stopAfterStage` that the run never enters errors the trial**, as
  the dataset's mistake (exit 5), instead of being noted "never reached". A workflow's stages
  are named only as it runs, so the lab can't check them before a trial starts. A case whose
  workflow should end before that stage leaves it out of what `setup` returns for that case.
- **`setup`**, `trial.mockFetch`, `trial.mock`, preconditions, `observe` and `answer` otherwise
  work as they do today. `answer(known)` stands in for the workflow under `case check`, and
  `observe` reads the facts after it.

### grading.ts

Everything that decides a grade. A change here reruns no trial: `awf-lab score` grades the kept
trials again, with each grader whose version or settings changed, or that errored.

```ts
import { better, defineGrading, sentences, workflowGrader } from "@agentswf/lab";
import { amountNamed } from "./graders/amount";

export default defineGrading({
  graders: [
    amountNamed,
    workflowGrader(() => import("./graders/tone"), { name: "tone", version: "2.0.0", reads: "trial" }),
    sentences({ agent: "claude/claude-sonnet-5-5", voters: 3, version: "1.0.0" }),
  ],
  pass: "2/3",
  compare: better.paired({ primary: "passed", guards: [{ metric: "cost", margin: 0.01 }] }),
});
```

A trial is graded by the key's `expect` first, and then by `graders`, in the order listed. Once
one fails the trial, the graders after it don't run, so list the cheap ones first.

There are three kinds of grader, and each says what it is once, where it's made:

- **A code grader**, `defineGrader`: a function, for a rule that holds for every case.
- **A grader workflow**, `workflowGrader`: a workflow whose agents decide what code can't, such
  as whether a reply is polite.
- **`sentences`**: the lab's own grader for the key's `must` and `must-not` sentences. Each
  sentence is put to `voters` agents, and the majority decides. Today this is called the judge,
  and it's set apart from the graders. It's only a grader with one job. Listing it puts it in
  order with the others, and gives it a version like theirs. A key with sentences in a dataset
  that lists no `sentences`, other than a `manual` one, is refused.

Each takes a `version`, a `name`, `reads` (`"facts"` if it grades from the record alone,
`"trial"` if it needs the saved files), and `manual: true` if it runs only when asked. A code
grader and a grader workflow must be given a `name`. A `sentences` grader is named `sentences`
unless given one, and a second `sentences` in a dataset must be given its own:

```ts
export const amountNamed = defineGrader({ name: "amount-named", version: "1.0.0", reads: "facts", grade: (t) => ... });
```

### A case

```md
---
expect:
  action: refund
  amount: { min: 24, max: 25 }
must:
  - the reply apologises for the broken kettle
pass: 2/3
holdout: true
tags: [damage]
marker: copper lantern fourteen
---

Delivered exactly 30 days ago, the last day the policy allows. Day 30 counts.
```

- **`input/`** is the case's input, and with `shared/` it's all `setup` reads. Values a single
  case needs, such as a ticket id, go here as files too.
- **`key.md`** holds what the trial must not see:
  - its answer: `expect`, `must` and `must-not`;
  - how it's graded: `pass`, which overrides `grading.ts`'s, and `known-failing`, a case expected
    to fail whose verdict doesn't change the exit code;
  - how it's picked: `holdout`, `tags` and `draft`;
  - the `marker` that `case new` writes.

  The body is notes for people, and the lab never reads it. Editing a key grades again and reruns
  no trial.
- **`key/`** holds files graders need. `key/answer/` is a known right result, which `case check`
  grades with no agent running.
- **With `by: "lab"`, a trial sees only its own case's `input/` and the dataset's
  `shared/`.** The sandbox hides every other data folder and case, every key, the grading files of
  every eval folder, the config and local files, `ignore`, and every repository's history. The
  marker and copies of `key/` files are still looked for in each trial's folders. With
  `by: "workflow"` none of this is enforced, and the marker check is all that remains.

### awf-lab.config.ts

This file is optional. It holds the project's settings, its [loops](#a-loop), and datasets whose
data is kept elsewhere.

It sits in `evals/`, beside the local file, so everything the lab is told is in one folder. The
lab finds the project as it does today, by the nearest `evals/` here or above. Being in `evals/`
also puts both files where a try may never change anything and the sandbox hides everything.
Paths in them are relative to `evals/`. The globs in `ignore` and `edit` are relative to the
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

- **`ignore`** lists files that aren't code under test, such as docs. The trial's sandbox hides
  them, and a loop's copy leaves them out. It has nothing to do with reuse, which only the
  version decides. Today this is `hide`.
- **A dataset entry** has `eval`, `data`, and optionally `params`, which override the
  `trial.ts` defaults, and `records`.
- **`records`** is a folder, usually in the data's repository, where a copy of the dataset's
  records is kept, so that another clone reuses its trials. The lab writes them under
  `{records}/{project}/`, so two projects that share a data repository never mix their records.
  Records are data, so they belong with the data.

### awf-lab.local.json

This machine's settings, datasets and loops, private ones included. It's JSON because it holds
only paths and values, so a script can read it without running anything.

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

- **It must be git-ignored.** The lab checks this with `git check-ignore`, and refuses to read the
  file otherwise. `awf-lab case new` writes the ignore line the first time. An untracked file
  isn't enough: `git add -A` would commit it.
- **The trial's sandbox and a loop's copy never include it.**
- **`store`** is where every run, trial, label and loop of the project is kept: one place, so
  `runs`, `report`, labels and the loop's lock see everything. It defaults to
  `~/.awf/lab/{project}`, outside every repository, with `{project}` named as today, from the main
  checkout's folder and the first commit. The config can set it too, and the local file wins.
- **`concurrency`** depends on the machine and the account, so it's here and not in `trial.ts`.
  It's 1 unless set, as today, and `--concurrency` overrides it.
- **`allowance`** is how full the plan's usage window may get before a loop pauses: 90% unless
  set, and `--allowance` on `loop run` overrides it.

### A loop

A loop is named in the config, like a dataset:

```ts
loops: {
  desk: {
    dataset: "tricky",
    brief: "./tricky/brief.md",
    edit: {
      allow: ["workflow.ts", "prompts/**", "src/**"],
      deny: ["src/billing/**", "**/*.test.ts", "package.json"],
    },
    proposer: "claude/claude-sonnet-5-5",   // the default
    trials: 1,                              // per case, in each try's run
    params: { model: "claude-haiku-5-5" },
    cases: ["day-30", "set-broken"],        // optional: tune on these cases only
    tags: ["damage"],                       // optional: only the cases with these tags
    spread: true,                           // the default: run the start twice first, to see its noise
  },
},
```

`awf-lab loop run desk` starts it, or goes on from where it stopped. Everything that defines the loop
is in its entry. The budget and the rounds stay [flags](#improving), because they belong to one
command, not to the loop. A private loop is an entry in the local file.

The entry is read once, when the loop starts, and its record keeps what it said. A resume refuses
an entry that changed since, as it refuses a changed holdout or grader. `awf-lab loop run desk --new`
keeps the old loop's record and starts again from the entry as it is now. `awf-lab runs` lists
both, and `loop run`, `loop final` and `loop patch` act on the newest. One entry can start many loops,
so the config doesn't fill with dead names.

- **`brief`** is plain prose for the proposer: what to improve, and what is known about the
  problem. Today it's called the program. "Brief" says what it is.
- **`edit`** says which files a try may edit. A file may be edited only if `allow` matches it and
  `deny` doesn't, so `deny` wins. A try that edits anything else is refused before it runs. The
  proposer is shown both lists, so it doesn't spend tries on files it can't touch.
  - **`allow` is required.** Every loop names its scope, and "anything" is written out as
    `["**"]`, a choice the config shows.
  - **`deny` is optional.** It earns its place when `allow` is broad, such as "all of `src/`
    except billing". It's also where to name what an optimizer shouldn't push on: tests, model or
    timeout settings, the lockfile.

  `edit` is in the config, where the lab reads it, rather than in the brief, which only the
  proposer reads.

Some files are always denied, without being listed: `evals/`, which holds the config and the
local file, `node_modules`, files git ignores, and a key's text copied into code. A try changes
the workflow, never how it's measured, and `trial.ts` is part of the measuring. `awf-lab config`
shows a loop's resolved lists, the built-in ones included.

## Versions

Two kinds of thing carry a version, each written where it's defined:

| What | Where | A new version means |
| --- | --- | --- |
| the trial | `defineTrial({ version })` | its kept trials are stale |
| a grader | `defineGrader`, `workflowGrader`, `sentences` | its grades are stale; `score` grades again, and no trial runs |

The trial's version covers everything it runs, the workflow included. One version is enough,
because the person bumps it for any change that should rerun trials, wherever the change is. The
lab never imports the workflow to read a version of its own. A grader workflow's version is the
one `workflowGrader` gives it.

**A version is semver**, `MAJOR.MINOR.PATCH`, with an optional pre-release tag and build part:
`3.2.0`, `3.3.0-tone-rubric`, `3.2.1+typo`. It's matched on its major, minor and pre-release tag:

| Change | Example | Kept trials or grades |
| --- | --- | --- |
| major or minor | `3.2.0` → `3.3.0` | stale |
| pre-release tag | `3.3.0` → `3.3.0-tone-rubric` | stale, and kept apart from every other tag |
| patch | `3.2.0` → `3.2.1` | still used: the change is recorded as one that doesn't matter |
| build part | `3.2.0` → `3.2.0+typo` | still used: a note |

That's the rule graders follow today, now applied to the trial too.

**On a branch, bump with a pre-release tag** that names the change, such as `3.3.0-tone-rubric`.
Two branches that each bump from `3.2.0` then don't share trials, unless they pick the same tag.
At the merge, keep the tag and main reuses the branch's trials, which is right after a
fast-forward. Drop it to `3.3.0` and main runs them fresh. Either way, the choice shows in the
diff. The lab doesn't read git to make it, and doesn't check the tag against the branch's name.

A version is written by hand, or returned by a function called once per command, in each column's
own checkout, such as `version: () => pkg.version`. A value that isn't semver is refused. A version
is required, and `case new` writes `1.0.0` into the `trial.ts` and each grader it creates, so a
first eval has nothing to set.

**What a kept trial is reused by.** A trial is reused while all of these match, for at most
`reuse.days`:

- the trial's version, as above;
- the versions of `agentswf` and `@agentswf/lab`, matched exactly, so an upgrade reruns trials;
- the resolved trial settings, as values: params, `sandbox`, `limits` and `save`, wherever they
  were written;
- the case's input, its `input/` and the dataset's `shared/`, by their content. A case is data,
  with no one to version it, and an edited input is a different case.

Nothing else is checked. The lab doesn't look at the code to second-guess the version. A change
the person didn't version reuses the trials, and `--fresh` runs them again.

**What a kept grade is reused by**: the grader's version, and its settings as values. So a
`sentences` grader with another `agent` or `voters` grades again without a bump.

The key and `compare` are in neither. Editing a key grades again, and a new `compare` only decides
again. `compare` keeps the version it has today, which is shown beside every verdict, so two
verdicts can be told apart.

**Columns.** Two columns in one command with the same version and the same resolved settings are
refused, since they would share each other's kept trials: "both columns are version 3.2: bump it
in the one you changed". `--vary` columns differ by a parameter, so they're never refused. An
`--against` column always needs a different version from the checkout it's compared with,
because the lab doesn't look at the code to see that it differs. That bump isn't busywork. If the
change is kept, the new version goes with it.

**A loop doesn't use the person's version.** A loop's copy and each try are new code by
definition. The loop versions its starting code by the loop's id, and each try by the loop's id
and the try's number. These are the lab's own ids, not semver, and replace the trial's version in
those columns. No version function is called there, and no one bumps anything during a loop. A
`loop run --new` never shares trials with the loop before it. The cost is that a new loop's first
feedback run reuses none of the person's kept trials. That buys a reference that is surely the code the loop copied.

**What's left to the person**: two checkouts that pick the same version for different code share
trials, because the store is shared. A tag that names the change makes that rare.

## Resolving a setting

Most fields are set in exactly one file. Where more than one level can set a field, the later
level wins:

| Field | Lab default | Config | Eval folder | Dataset entry | Local file | Loop entry | Key | CLI |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `pass` | every trial | no | `grading.ts` | no | no | no | yes | no |
| `params` | none | no | `trial.ts` defaults | yes | in its entries | yes | no | `--param`, `--vary` on `run` |
| `trials` | 1 | no | no | no | no | yes | no | `--trials` on `run` |
| `limits` | 10m, 30m, 10m | no | `trial.ts` | no | no | no | no | `--limit {phase}={duration}` on `run`, new |
| `store` | `~/.awf/lab/{project}` | yes | no | no | yes | no | no | no |
| `concurrency` | 1 | no | no | no | yes | no | no | `--concurrency` on `run`, `score` and the loop's |
| `allowance` | 90% | no | no | no | yes | no | no | `--allowance` on `loop run` |

A dataset entry sits in the config or the local file, and a loop entry's values apply to that
loop's runs only. `reuse` and `ignore` are in the config
only.

[`awf-lab config`](#looking-around) prints every resolved value and the file it came from, as
`git config --show-origin` does. The same values are written into each run's record.

## The commands

The commands follow from the files. What a dataset, a grader or a loop *is* lives in the files,
so a command says only what to do this time: which cases, how many trials, how much to spend.
The grammar has one rule: a command is a verb, or a noun followed by its verb (`case new`,
`loop run`), and a flag only modifies what the verb does. No flag switches a command to another
job.

```text
awf-lab [-C {folder}] {command}

Write cases
  case new {dataset}/{case}                       a case folder and its key; the first time, the eval folder's stubs
  case capture {id} (--good | --needs-work "…")   a case from a trial, or from a real run through capture.ts
  case check                                      every case's key, and its known answer, with no agent
Run and grade
  run                                             the workflow on the cases, graded
  score [{run}]                                   a run's kept trials graded again, with no trial run
  report [{run}]                                  a run's report again, or a loop's, or one case in full
  label {trial id} (--good | --needs-work "…")    your verdict on a trial
Improve
  loop run {name}                                 start or go on with a loop, from its entry
  loop final {name}                               the kept code against the start, on the held-out cases
  loop patch {name}                               the kept code against the start, as a patch
Look around
  runs                                            the runs and loops kept, newest first
  config                                          every dataset and loop, and every resolved setting
```

`-C {folder}` runs as if started in that folder, as `git -C` does. The project is found from
there, by the nearest `evals/` at or above it, and a relative path in a flag, such as
`--against ../desk-new`, is read from there too. Today's `--config {file}` is dropped, because the
config now has exactly one place.

### Flags shared between commands

A flag means the same thing on every command that takes it:

| Flags | On | Meaning |
| --- | --- | --- |
| `--dataset {name}` | `run`, `case check`, `case capture`, `runs`, `config` | which dataset, needed only when there's more than one. `loop` never takes it, because its entry names the dataset, and `score`, `report` and `label` take it from the run or trial they're given |
| `--cases {a,b}`, `--tags {a,b}` | `run`, `score`, `case check` | only these cases. On `score` they pick within the run |
| `--failed`, `--holdout` | `run` | `--failed`: only the cases whose newest verdict was failed, flaky, unclear or errored, with that run's trial count and none reused. A `known-failing` case is never picked. `--holdout`: only the held-out cases, which `run` otherwise leaves out |
| `--trials {n}`, `--param {name}={value}`, `--fresh`, `--limit {phase}={duration}` | `run` | how this run's trials run |
| `--dry-run`, `--budget {usd}`, `--concurrency {n}` | `run`, `score`, `loop run`, `loop final` | the plan before paid work |
| `--yes` | `run`, `score` | no question before the work |
| `--json` | every command that prints a result | the result as JSON: a run's report is `awf.case-report/1`, and with `--dry-run` it's the plan |
| `--good`, `--needs-work "{note}"` | `label`, `case capture` | a person's verdict, given the same way wherever one is asked for |

**The plan.** Before paid work, `run`, `score`, `loop run` and `loop final` print what they will
run and an estimate from earlier trials. `run` and `score` then ask. `--dry-run` prints the plan and stops. `--yes`
skips the question, and there is none when the input isn't a terminal. `--budget` stops starting
work once the estimates reach it, and the work already running finishes. On `run` and `score` it's
optional. A loop runs unattended for many tries, so `loop run` and `loop final` require it, and
never ask: the cap is the person's answer, given up front.

`run`, `score`, `loop run` and `loop final` take the store while their trials or grader workflows
run, one command at a time. A second one is refused with exit 2, and told which command holds the
store. A loop takes the store for each run of trials and lets go between them, while its proposer
works and while it pauses on `--allowance`, so a long loop doesn't block every checkout. When the
store is busy at a loop's next run, the loop waits for it instead of being refused.

`{run}` is a run's id or its last four characters. Left out, it's the newest run, never a loop.

`--cases` and `--tags` together pick the cases that match both, on every command and in a loop's
entry.

Every command's `--json` has its own format, named in its help.

### Writing cases

- **`case new {dataset}/{case}`** writes the case's folder with `input/` and a `key.md` holding a
  fresh marker. The first time in a dataset, it also writes the eval folder's `trial.ts` and
  `grading.ts` stubs at `1.0.0`, and the ignore line for the local file.
- **`case capture {id}`** turns a trial, or a real `awf run` through the dataset's `capture.ts`,
  into a new case. Its key is a `draft: true`, with `expect` drafted from the facts and the note
  of `--needs-work` in its body. A draft is never graded until a person removes that line.
- **`case check`** checks the cases, not the workflow, and every case, held-out and drafts
  included:
  - each key parses and carries its marker;
  - a key with `must` or `must-not` belongs to a dataset whose `grading.ts` lists a `sentences`
    grader that isn't `manual`;
  - each case with a `key/answer/` gets that answer graded by `expect` and the code graders, with
    no agent running. A failure is the case's to fix.

  It exits 1 if a case failed a check, and 0 when every case passed, including when no case has
  an answer. It spends nothing, so it has no plan. This is today's `run --answer`, which was a
  mode of `run` that ran no workflow.

### Running and grading

- **`run`** runs the workflow on the cases, grades each trial, and reports. A comparison adds
  columns:
  - `--against {folder}` adds another checkout's code, repeatable;
  - `--vary {name}={a,b}` adds a column per value, repeatable, with every combination run.

  Your checkout, under each `--vary`'s first value, is the reference. The exit code and `--failed`
  follow it.
- **`score [{run}]`** grades a run's kept trials again, with each grader whose version or settings
  changed, or that errored. `--grader {name}` grades with that grader alone, a `manual` one
  included.
- **Trying another grader** is a second grader in `grading.ts`, marked `manual`, such as a second
  `sentences` with another agent and its own `name`. Adding a manual grader makes no
  existing grade stale, and a manual grader never decides a verdict. The report gives each agent
  grader's agreement with the labels, and its cost. That replaces today's `score --judge` and
  `--voters`.
- **`report [{run}]`** prints a run's report again. `--case {name}` prints one case in full: each
  trial with its id, facts and grades. `--md` prints Markdown, for a pull request. `report --loop
  {name or id}` prints a loop's report instead: each try, what was decided, and the total of the
  estimates so far. A name means the newest loop from that entry, and an id from `runs` means any
  of them. A loop's report exits 0.
- **`label {trial id}`** records your verdict on a trial, and `--clear` removes it. Agent graders
  are checked against these labels.

### Improving

A loop's [entry](#a-loop) defines it: its dataset, brief, files it may edit, proposer, trials,
parameters and cases. The commands only act on it:

- **`loop run {name}`** starts the loop, or goes on with the newest one, for up to `--rounds`
  tries, 1 by default. `--new` starts a new loop from the entry as it is now, and keeps the old
  one's record. Every `loop run`, a resume included, first checks the tuning cases' known answers,
  as `case check` does, and is refused while one fails.
- **`loop final {name}`** runs the kept code against the start, once, on the held-out cases,
  under the loop's parameters and trials. It first checks the held-out cases' known answers in
  the same way.
- **`loop patch {name}`** prints the kept code's difference from the start, as a patch.
  `loop final` and `loop patch` act on the newest loop from the entry, since `--new` supersedes the
  one before it. An older loop is still read with `report --loop {id}`. It spends
  nothing.

`--budget` caps one command's estimates, as on `run` and `score`. A loop has no budget of its own
to remember, and its total so far is in its report. `--allowance {pct|off}`, on `loop run` only,
pauses while the plan's usage window is that full, 90% unless the local file says otherwise.

### Looking around

- **`runs`** lists the runs and loops kept, newest first, with each one's id, dataset, columns and
  verdicts. `--dataset` lists one dataset's.
- **`config`** loads and type-checks everything the lab reads: the config, the local file, every
  `trial.ts` and `grading.ts`, and every loop entry and its globs. An error exits 2, naming the
  file and field. Without a flag, it lists every dataset and loop, and the file that defines each.
  `--dataset {name}` or `--loop {name}`, with `--case {name}` for one case, prints every resolved
  value and the file it came from, the built-in `edit` denials included.

`--case {name}`, one case shown in full, is singular on purpose, beside `--cases {a,b}`, which
picks cases to run.

### Exit codes

The commands that judge cases share one table: `run`, `score`, `report` and `case check`.

| Code | Means |
| --- | --- |
| 0 | every case that must pass passed |
| 1 | a case that must pass failed. For `case check`, a key or a known answer failed |
| 2 | refused before any work |
| 3 | not settled: a flaky or unclear case, a stop on the budget or on preconditions, a partial run, or nothing graded |
| 4 | the lab broke, or a trial errored for the lab's reasons. It says nothing about the workflow |
| 5 | a trial errored for the dataset's, a grader's or the harness's reasons, or leaked |

The loop's commands have their own:

| Code | Means |
| --- | --- |
| 0 | done, whatever was decided. A try whose cases failed, a stall, and a `final` that was worse or undecided are all results |
| 1 | `loop final` or `loop patch`: nothing kept, so nothing to check or patch. A `loop run` that kept nothing exits 0 |
| 2 | refused: an unknown flag, a changed entry, a failing known answer |
| 3 | stopped on the budget or on preconditions, or with nothing to read, when no trial was the workflow's |
| 4 | the lab broke |

The other commands, `case new`, `case capture`, `label`, `runs` and `config`, exit 0 when done, 2
when refused, and 4 when the lab broke.

### From today's commands

| Today | In this design |
| --- | --- |
| `--config {file}` | `-C {folder}`, since the config has one place |
| `case new` | `case new`, which also writes the version stubs |
| `capture` | `case capture` |
| `run --answer` | `case check`, which also checks every key. Its `--dry-run` and `--yes` are dropped, since it spends nothing |
| `run`'s flags | the same, plus `--limit` and `--concurrency`. `--failed` now also picks errored cases |
| `score --judge`, `--voters` | a `manual` grader in `grading.ts`, then `score --grader` |
| `score --tags` | `--cases` and `--tags` |
| `report`, `report --case`, `--md`, `--json` | the same, plus `report --loop` |
| `label` | the same |
| `runs` | the same, with loops and `--dataset` |
| `loop {name}` | `loop run {name}` |
| `loop --final`, `--patch` | `loop final`, `loop patch` |
| `loop --rounds`, `--allowance` | the same, on `loop run` |
| `loop --program`, `--proposer`, `--trials`, `--cases`, `--param`, `--no-spread`, `--dataset` | fields of the loop's entry |
| `loop --budget` as the loop's own cap, kept across resumes | `--budget` for each command |
| none | `config`, and `loop run --new` |

## What stays as it is

Labels, and the check of agent graders against them; capture from a trial or a real run;
`--against` and `--vary`; budgets and estimates, except that a loop's cap is now per command;
preconditions; numeric grades; and the records'
own format. This document changes where things are written and when a kept trial is reused, not
what the lab does with them.

## What this keeps private

- **A data repository holds no code.** Nothing in it runs.
- **Private names, paths and parameters live in one git-ignored file**, which the lab refuses to
  read unless git ignores it.
- **Records sit outside every repository**, in the store, unless a dataset keeps a copy with its
  data.
- **With `by: "lab"`, a trial sees only its own case's input.**
- **A try can't change how it's measured.** `evals/`, the config and the local file included, is
  always out of its reach.

## Two projects, worked through

**refund-desk** keeps everything in one repository. Three folders under `evals/`, each with its
`trial.ts`, `grading.ts` and `cases/`, and no config file. Two of them set `by: "workflow"`,
because the desk's agent works on no repository.

**A review workflow with public and private data** keeps one eval folder, `evals/review/`, and no
cases of its own. The config lists the public `reviewbench` dataset, whose data is a sibling
folder. Each researcher's local file adds the private datasets from their own data repositories,
each keeping its records there. The code and the research stay in one repository, and every
dataset points at it from the code side.

## Not taken

- **Reuse decided by a checksum of the code.** Any edit, a comment included, would rerun every
  trial, and the person can't say "this change doesn't matter".
- **A checksum as a safety net beside the version.** It's unreliable both ways. It misses what
  changes a trial outside the files, such as a dependency, an environment value or the model behind
  a name. It flags edits that change nothing. A warning that's often wrong gets ignored, and it
  costs file lists, exclusion rules and a second rule for reuse.
- **The branch name in the reuse key.** Every new branch and every merge would start with no
  kept trials, to prevent a rare collision. A pre-release tag does the same job when the person
  wants it.
- **One file for both running and grading.** They version separately, and in a comparison they
  come from different checkouts.
- **A judge set apart from the graders.** It's a grader that reads the key's sentences.
- **JSON or YAML for anything that names code**, such as a grader named by its export's string.
- **Variants as a cross product in the config.** A comparison is a command, and the run records
  it.
- **A holdout list in config.** It goes stale, and puts case names in config.
- **Per-case parameters in the key.** The key would then shape the trial, and it's the one file a
  trial must never see. A case's own values are input.
- **A store per dataset.** It would split runs, labels and the loop's lock. One store, with a
  copy of the records kept with the data, does both jobs.
- **Data pointing at code.** Every data repository would need updating when the code moves.

## Settled

- **Names are nouns:** `trial.ts` and `defineTrial`, `grading.ts` and `defineGrading`.
  `defineGrader` stays for one grader, since `grading.ts` also holds `pass` and `compare`.
- **`sandbox.by` defaults to `"lab"`**: the whole trial runs in the lab's sandbox unless a
  dataset says `by: "workflow"`.
- **The config and the local file sit in `evals/`**, as `evals/awf-lab.config.ts` and
  `evals/awf-lab.local.json`.
- **A loop's `edit` has `allow` and `deny`**, and `allow` is required.
- **A version is required** on the trial and on every grader. `case new` writes `1.0.0`.
- **Reuse follows the version, never the code**: a semver version, with no checksum of the code
  and no branch name.
- **`stopAfterStage`** replaces `until`, and a stage named in `stages` or `stopAfterStage` that
  the run never enters errors the trial.
- **A case's input is matched by its content**, with no version. A case is data, and the key,
  the one place a version could go, must never shape the trial.

No questions are open.
