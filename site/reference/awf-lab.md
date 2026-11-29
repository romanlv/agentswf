---
title: awf-lab
description: "Every awf-lab command, file and rule: datasets, env.ts, keys, graders, compare, verdicts, exit codes, the box, the loop and what the lab keeps."
outline: [2, 3]
---

# awf-lab

`awf-lab` runs a workflow on cases whose answers are known, grades the results, compares versions
and runs the improvement loop. [Evals](/guide/evals) and [Autoresearch](/guide/autoresearch)
teach it. This page is the reference.

## Install {#install}

The lab is not on npm yet. It runs from a clone of the agents.wf repository:

```sh
git clone https://github.com/romanlv/agentswf && cd agentswf && bun install
(cd packages/lab && bun link)          # registers @agentswf/lab on this machine
(cd packages/agentswf && bun link)     # needed for the box and the loop, which no release has yet
```

In your project, which must be a git repository with at least one commit:

```sh
bun link @agentswf/lab
bun link agentswf                      # or bun add agentswf (0.1.1 or later), without the box and the loop
bun add -d typescript                  # the lab type-checks env.ts with your tsc
```

The lab keeps its runs in a store named by the project's first commit, so runs made before that
commit drop out of view once it exists. Every command runs as `bunx awf-lab`.
`awf-lab {command} --help` prints that command's flags and exit codes.

Before the first trial, `run` checks each folder of code it will run: `env.ts` type-checks with
that folder's `tsc`, `@agentswf/lab` resolves, its `awf` is 0.1.1 or later, and `judgeAgent`
is set when a key has criteria. A miss exits 2.

## Words {#words}

| Word | Means |
| --- | --- |
| workspace | `evals/` with `awf-lab.json`, in your project |
| dataset | a folder of `evals/` with `dataset.json`, `env.ts` and `cases/` |
| case | one input, and its **key**: what a good result looks like |
| trial | one run of the workflow on one case |
| facts | the flat values `observe` reads off a trial |
| grader | what turns a trial into a verdict or numbers |
| lab run | one `awf-lab run`, with all its trials; each trial is a workflow's own run |
| verdict | a case's, from its trials: passed, failed, flaky or unclear |
| column | one version of the code under one set of parameters; the first is the **reference**. Each other column's comparison with it is better, worse, tie or undecided |

A lab run is named by its id, `20261117-142233-a3f9`, or by its last four characters,
`awf-lab report a3f9`. A trial is named by its workflow run's id, `20261117T142240Z-c13b6e75`,
which `report --case` lists. A bare `report` or `score` takes your checkout's newest lab run, not
another worktree's.

## Commands {#commands}

| Command | Does | Agents |
| --- | --- | --- |
| `case new {dataset}/{case}` | writes a case folder and its key's marker; the first time, also `awf-lab.json`, `dataset.json` and a stub `env.ts` | no |
| `run` | runs each case, each trial, in each column, and grades it | yes |
| `run --answer` | grades each case's [known answer](#known-answer) instead of running the workflow | no |
| `report [{run}] [--case {name}]` | the last lab run again, or the one named; one case in full | no |
| `score [{run}]` | grades kept trials again, without running them | when a grader uses them |
| `capture {trial id} (--good \| --needs-work "{note}")` | a new case from a trial, or from a real run by its `awf run` id | no |
| `label {trial id} (--good \| --needs-work "{note}" \| --clear)` | your verdict on a trial | no |
| `loop {name}` | the [loop](#loop) | yes |
| `runs` | the lab runs kept, newest first | no |

The stub `env.ts` starts with a line saying it is a stub, and `run` refuses it until you delete
that line. The stub key's `expect` is commented out: a case grades nothing until `expect` or
`must` says something. Only one `run` or `score` runs at a time on a machine.

### `run` {#run}

```text
<!--@include: @/../packages/lab/src/help/run.txt-->
```

### `report` {#report-command}

```text
<!--@include: @/../packages/lab/src/help/report.txt-->
```

### `score` {#score}

```text
<!--@include: @/../packages/lab/src/help/score.txt-->
```

Each command takes only its own flags, and `awf-lab {command} --help` prints the same text.

## Files {#files}

```text
evals/
  awf-lab.json             the workspace
  {dataset}/
    dataset.json           settings for every case
    env.ts                 how a case is run, and what is read off it
    graders.ts             optional: code graders, and compare
    graders/               optional: grader workflows
    capture.ts             optional: turns a real run into cases
    files/                 optional: files every case shares
    cases/{case}/
      input.json           optional: small values, such as today's date
      files/               optional: the case's own files, over the shared ones
      key.md               the key
      key/                 optional: files a grader needs
        answer/            optional: the known answer
```

### `awf-lab.json` {#awf-lab-json}

| Field | Means |
| --- | --- |
| `kind` | `"awf.lab-workspace/1"` |
| `judgeAgent` | `{ harness, model, voters? }`: the agent that judges `must` and `must-not`; needed once a key has them. `voters` is odd, up to 9; 3 unless set |
| `store` | where the lab keeps its runs, instead of `~/.awf/lab/` |
| `records` | a folder inside `evals/` that each lab run's records are copied to, to be committed |
| `hide` | paths the box hides as it hides keys, for committed files that quote one |
| `reuseIgnore` | paths that shape no trial, such as `["docs/"]`: a change there keeps kept trials reusable. The box hides them too |

### `dataset.json` {#dataset-json}

| Field | Means |
| --- | --- |
| `kind` | `"awf.case-dataset/0"` |
| `sandbox` | required. `"workflow"`: the agents run in the sandboxes the workflow opens. `{ "lab": "srt" }`: each whole trial runs in [the box](#the-box) |
| `agentReach` | required. `{ network: [domains], webSearch?, sockets? }`: what agents may reach beyond their model. Under `"workflow"` it is checked after each trial, and a trial whose agents went further, or ran with no sandbox, errors; in the box it is the box's network |
| `timeout`, `setupTimeout` | the workflow's limit, `30m` unless set; `setup`'s and `observe`'s, `10m` |
| `realHosts` | hosts the workflow's own code may `fetch` for real |
| `pass` | the bar for every case: `"all"`, or a fraction such as `"2/3"` |
| `concurrency` | trials that may run at once, across cases and columns; 1 unless set. Set it to what the agents' accounts allow at once |
| `holdout` | cases kept for a final check: left out of `run`, `--failed` and the loop's tuning |
| `keep` | paths saved from the trial's folder after it, for graders |
| `graders` | `"name"`, an export of `graders.ts`, or `{ grader: "name", onDemand }`; or `{ workflow: "graders/x.ts", readsFacts?, onDemand?, timeout? }`. `onDemand` runs only under `score --grader` and never decides |
| `reuseDays` | days a kept trial may stand in for a new one; 14, or 0 for never |
| `judgeAgent` | the dataset's own judge, over the workspace's |

### `key.md` {#key-md}

```markdown
---
kind: awf.case-key/0
marker: lantern-copper-walrus-tangerine
expect:
  action: "refund"
  amount: 24
  _turns_blocked: 0
must:
  - the reply apologises for the chipped lid
must-not:
  - the reply blames the customer
tags: [damage]
---

Why this case exists.
```

| Field | Means |
| --- | --- |
| `marker` | random words `case new` writes. If they turn up where the workflow ran, the trial is leaked. It catches a copied key, not one read and reworded |
| `expect` | facts and their values. A string matches exactly. A number may be a bound: `{ max: 3 }`, `{ min: 1 }` or both. A name starting `_` is a [run fact](#run-facts) |
| `must`, `must-not` | sentences the judge decides. Edit one and it is judged again |
| `pass` | this case's bar, over the dataset's |
| `known-failing` | `true`: the case is expected to fail, and its verdict doesn't change the exit code. One that passes at three trials or more is reported "now passing" |
| `draft` | `true`: never graded. `capture` writes it |
| `tags` | words the report groups cases by and `--tags` picks them by; no grader reads them |

The key is read strictly: an unknown field is refused, and `no` is not a boolean.

### Run facts {#run-facts}

The lab counts each trial's turns from the run's own record. A key names them in `expect`;
`observe` may not return them, and any other `_` name is refused when the key is read.

| Fact | Counts |
| --- | --- |
| `_turns` | every turn of the run |
| `_turns_{outcome}` | the turns that ended so: `_turns_answered`, `_turns_unanswered`, `_turns_blocked`, `_turns_timed_out`, `_turns_failed`, `_turns_cancelled` |
| `_turns_by_{agent}` | the turns the workflow started for that agent, over every nested call and attempt; 0 for one opened that took none |

A nudge is part of its turn, and a compaction is no turn. A turn a message to the agent started
counts in `_turns` and its outcome's, not in the agent's. An agent's name is as the workflow gave
it, quoted in YAML when it holds `@` or `.`; a misspelt one shows only at run time, as
`facts-missing`.

## `env.ts` {#env-ts}

```ts
import { defineEnv } from "@agentswf/lab";

export default defineEnv({
  workflow: () => import("../../workflow"),
  setup(trial) {
    return { argv: [trial.input.ticket], observe: (result) => ({ action: result.action }) };
  },
});
```

- **`workflow(trial)`** loads the workflow. It is the only way `env.ts` may reach the workflow's
  code: a module imported at the top of `env.ts` loads before the fakes, and keeps the real
  functions. Import types with `import type`. It may load a copy `setup` made in `trial.scratch`,
  for a workflow that finds its project from its own file; mock that copy's modules. A workflow
  with `events` can't be run on a case.
- **`setup(trial)`** builds the case's world and returns what the trial runs. It may set
  `process.env`, which only this trial sees.
- **`observe(result, { stages })`** returns the facts: strings, numbers, booleans or `null`.
  `null` says the workflow gave nothing; `undefined` is a mistake in `env.ts` and errors the
  trial. A non-empty `error` fact fails the trial as the workflow's.

What `setup` returns:

| Field | Means |
| --- | --- |
| `observe` | required: reads the facts |
| `argv` | the workflow's arguments, as `awf run {file} -- {argv}` gives them |
| `stages` | `{ stage: value }`, or `{ stage: () => value }` to build it when the stage is entered: those stages return the value instead of running, side effects included, so `setup` recreates what later code reads |
| `until` | stop once this stage returns; `observe`'s `result` is then `null`, so annotate it `Result \| null` |
| `answer` | `(known) => ({ result, stages? })`: applies the [known answer](#known-answer) |

A stage named in `stages` or `until` that the run never enters, misspelt or skipped by the
workflow, is noted "never reached" on the case's report line, beside the fakes never called; the
trial is graded on what the run returned.

`setup` and `workflow` get the trial: one run of the case, with its own scratch folder and fakes.
`input` and `dir` are the case's, the same for each of its trials. What `trial` gives:

| Call | Does |
| --- | --- |
| `trial.input`, `trial.dir` | `input.json`, or `{}`; the built case folder |
| `trial.readJson(name)`, `trial.readText(name)` | a file of the case, over the dataset's shared files |
| `trial.scratch`, `trial.root` | the trial's empty working folder; your code's folder |
| `trial.params` | the trial's parameters, from `--param` and `--vary` |
| `trial.mock(module, fakes, { real? })` | replaces every function the module exports, as `jest.mock(path)` with no factory does, and returns their `bun:test` mocks. Unlike jest, a call to one not faked errors the trial instead of returning `undefined`, even if the workflow catches the error. Unlike Bun's `mock.module`, it takes the imported module, not its path, so the fakes are typed, and nothing is left real by omission. `real` keeps named ones real; classes stay real unless faked. `node:*` and `bun` can't be mocked |
| `trial.fake<T>(fakes)` | a strict typed stand-in for an object, such as a client a factory returns: a member not given is refused when called |
| `trial.mockFetch(routes)`, `trial.mockFetch.requests` | answers the workflow's `fetch` by `"{METHOD} {URL pattern}"`, each route with a literal host, and records the requests. A host no route names is refused unless it is in `realHosts` or the case lets it through with `trial.mockFetch.allow(host)`, for a live host its `input.json` names; under the lab's box the box's own network still decides what it reaches. A client on Node's `http` or `Bun.fetch` isn't seen: mock its module |
| `await trial.require(what, check)` | a precondition, in `setup`: if `check` is falsy or throws, the trial errors before the workflow runs |
| `trial.cleanup(fn)` | runs after `observe`, even when the run failed |

A module that reads a setting from `process.env` as it loads, and throws without it, is never
imported at the top of `env.ts`: `setup` sets `process.env`, `await import`s the module, and
passes it to `trial.mock`, which keeps the fakes strict and typed. Only a module that does more as it
loads, such as connecting, needs `mock.module` before its import.

A fake or route never called is listed on the case's report line. Don't fake the date with
`setSystemTime`, which freezes the engine too; fake the workflow's own clock function. Two cases
in a row that fail a precondition stop the lab run: the environment isn't ready, and the rest
would fail alike.

## Graders {#graders}

Graders run cheapest first: `expect`, then code graders, then grader workflows and the judge,
which are skipped once a trial has failed. Which graders decide is read from the current
`dataset.json` and key; other grades show as "not in the verdict". Each grader returns:

| Field | Means |
| --- | --- |
| `verdict` | `"passed"`, `"failed"` or `"undecided"` |
| `numbers` | `{ name: { count, of } }`, summed across trials, or `{ name: { value } }`, shown as a median |
| `reasons` | `[{ about, text }]`, shown in the report |
| `parts` | one per thing judged, each with its label, why, and votes |
| `notApplies` | alone: the grader doesn't apply to this trial |

- **A code grader** is an export of `graders.ts`, `defineGrader({ version?, readsFacts?, grade })`.
  `grade` gets the case (its folder, input, key without the marker, and `key/`), the workflow's
  result, the saved files, the trial's folder (`null` under `score`) and its parameters, and with
  `readsFacts` the facts and stages' values. It runs in a process in your checkout.
- **A grader workflow** is a workflow in `graders/`, run with `awf run`. It reads its trial with
  `gradeCase()` from `@agentswf/lab`, including its own earlier parts, so it can judge only
  what changed, and returns the same fields. Its cost is grading's.
- **The judge** decides each `must` and `must-not` with the agent `judgeAgent` names. Each voter
  is given one sentence; a majority decides, and fewer agreeing is `unsettled`. A sentence judged
  from saved files is marked "read, not run".
- **Versions.** A code grader's `version`, or a grader workflow's `meta.version`, is semver,
  `1.0.0` when absent. Bump the minor when it judges differently, and `score` grades again; a
  patch says it judges the same.

`score` grades a kept trial again when its grade is missing or errored, the part of the key the
grader reads changed, or the grader's `{major}.{minor}` or the judge's agent changed. A trial
whose case input changed is left, with "run it again".

## `compare` {#compare}

A dataset says what "better" means by exporting `compare` from `graders.ts`:

```ts
import { better } from "@agentswf/lab";

export const compare = better.paired({
  version: "1.0.0",
  primary: "passed",
  guards: [{ metric: "cost", margin: 0.01 }],
});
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
| `version` | semver, shown beside every verdict |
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
paired by case. **`defineComparison({ version, compare })`** is a rule of your own: `compare`
gets `{ reference, column, planned }`, each trial with its `passed`, `numbers`, `cost` and
`seconds`, and returns `{ verdict, stop, reason, metrics }`. `stop` matters only to the loop:
`run` runs every trial it planned. Its optional `room({ reference, planned })` says, from the
start's trials alone, how many cases a column could still win and how many it must:
`{ canWin, needed, what }`. `better.paired` on `passed` gives one (a case the start passed in
every trial can't be won; `needed` is `minWon`); on any other primary it can't tell. A `compare`
runs in a process in your checkout.

## Outcomes, verdicts and exit codes {#outcomes}

A trial's outcome is the first of these that applies:

| Outcome | When |
| --- | --- |
| leaked | the marker, or a copy of a `key/` file other than `key/answer/`, turned up |
| errored | the trial measured nothing about the workflow. The report says whose it was: the **dataset's** (`env.ts` threw, a fake missing, a precondition failed, reach), **grading's** (a grader threw), the **harness's** (the agent's harness stopped it), the **provider's** (a login was missing; tried once more), or the **lab's** |
| stopped | the workflow stopped itself with `wf.stop`; it counts as failed in the case's verdict |
| failed | a grader failed it, or the workflow failed or timed out. A turn that timed out or went unanswered is the workflow's failure |
| undecided | a grader couldn't tell |
| passed | every grader with a verdict passed it |
| graded by numbers | the graders gave numbers only |
| not graded | no grader applies, or the key is a draft |

A case's verdict over T trials, with `pass` bar b: **passed** when at least b × T passed;
**failed** when more than half failed; **flaky** when some passed and some failed;
**unclear** otherwise. The report shows each case's last five verdicts: `✓` passed, `✗` failed,
`~` flaky, `?` unclear. They come from earlier lab runs of your checkout's column under the same
parameters, on this machine; a lab run that only reused trials adds none.

### Exit codes {#exit-codes}

From the reference column only, the first that applies:

| Code | Means |
| --- | --- |
| 4 | the lab broke, or a trial errored by the lab or was cancelled |
| 2 | refused before any trial: a usage error, or a folder missing what it needs |
| 1 | a case that must pass failed |
| 3 | the lab run stopped on preconditions, and no other trial is broken |
| 5 | a trial errored by the dataset, by grading or by the harness, or leaked |
| 3 | a case is flaky or unclear, the lab run stopped on its budget, or nothing was graded |
| 0 | every case that must pass passed |

A known-failing case's verdict never changes the code; a trial of it that errors or leaks still
does.

## The report {#report}

The report lists each case that didn't pass, with its passes, the first failing check and its
history, then the totals: verdicts, trials (errored by whom, leaked), median time and estimated
cost per trial with grading's apart, each grader's pooled numbers and median time per stage. It
says when grades are out of date, with the `score` command. `report --case {name}` shows each
trial's result, facts, votes and reasons, and the command for its agents' logs.

Cases are the independent units: a case's trials are never pooled as if independent. Each
interval is 95%.

- **Cases passed**, with an interval: `5/7 cases passed, 95% 36–92%`.
- With several trials a case, the **mean of each case's pass fraction**, and **pass^k** (cases
  whose k trials all passed) and **pass@k** (cases where any passed).
- With columns, each column's **difference from the reference on the same cases**: "no
  difference shown" until at least six cases changed the same way. Then `compare`'s verdict.
- With tags, a line per tag.

## Reuse {#reuse}

A kept trial stands in for a new one, for `reuseDays`, while nothing that shaped it changed. The
lab compares one fingerprint over:

- your code: every file git would hold, except each dataset's cases, keys, `dataset.json`,
  graders and `capture.ts`, `awf-lab.json`, the records folder and `reuseIgnore`'s paths, so
  `env.ts` and what it imports count;
- the parameters and the built case;
- the trial settings: `sandbox`, `agentReach`, the timeouts, `realHosts` and `keep` in
  `dataset.json`, and `hide` in `awf-lab.json`;
- the `agentswf` version, and the lab's own.

`reuseIgnore` is your claim that a path shapes no trial: a round's notes written into `docs/`
then no longer discard every kept trial. Under the lab's box it is checked, since the box hides
those paths and a trial that reads one fails; under `"sandbox": "workflow"` it isn't, and a wrong
entry reuses stale trials, so `--fresh` is the fix. It can't help a change to one variant's file,
which every column's code holds: compare that with `--against`.

A key, grader or bar changes no trial: the lab run grades reused trials again where needed.
Errored, leaked and stopped trials are never reused. Outside git nothing is. More trials than
before runs only the difference.

## Labels and capture {#labels}

`label` keeps your verdict on a trial, on its workflow run, so a reused copy keeps it; a newer
label replaces an older one. The report gives the lab's agreement with your labels: of the trials
you marked good, how many it passed; of those you marked needs-work, how many it failed, each
disagreement with your note. The judge is marked "not checked against a person" until ten trials
it graded are labelled, three of them needs-work.

`capture {trial id}` copies a trial's case into a new one, and labels the trial with its mark.
With `--good`, the key's `expect` is drafted from the trial's facts; strings over 60 characters
are left commented out, since prose won't match word for word. Given an `awf run` id, `capture`
calls the dataset's `capture.ts`, `defineCapture(({ run, root }) => cases)`, to build cases from
a real run; `--good` then needs a run whose last attempt completed. A captured key is a draft
until you remove `draft: true`.

## The known answer {#known-answer}

A case may keep a known right answer in `key/answer/`, as any files. `run --answer` runs `setup`,
then `setup`'s `answer(known)` in place of the workflow, where `known.dir` is a copy of
`key/answer/`, then `observe`, `expect` and the code graders. No agent runs: one that runs errors
the trial (`answer-agents`), as does a case with `key/answer/` whose `setup` returns no `answer`
(`answer-missing`). Run facts are left out of `expect`, since an answer took no path.

A known answer that fails means the case is wrong, not the workflow. `run --answer` checks
held-out cases too, and exits 3 when no case it picked has an answer. The answer is never given
to a grader or built into a case. Under `"sandbox": "workflow"` nothing stops a workflow that
copies one: keep a dataset whose agents can reach your repository in the box.

## The box {#the-box}

With `"sandbox": { "lab": "srt" }`, each whole trial, `env.ts`, the workflow and its agents,
runs as `awf run --in` in one [srt](/guide/sandboxes) sandbox. It is built on macOS's srt.

- **It reads** your code's folder and the case's folder, plus what awf adds: the system, Bun,
  awf, each harness you're logged in to, and what `node_modules` links lead to.
- **It doesn't see** `.git`, any case's `key.md` or `key/`, files git ignores but `node_modules`
  (such as `.env`), the records folder, `hide`'s paths, the lab's store or your home folder.
- **It writes** only the trial's own folders.
- **It reaches** `agentReach.network`, `realHosts` and each logged-in harness's model domains.
  `agentReach.webSearch` keeps the agents' web search; without it, it is off.
- **Logins**: claude through `CLAUDE_CODE_OAUTH_TOKEN`, cursor through `CURSOR_API_KEY`, codex
  and pi through a copy of their `auth.json`, written back after the trial when refreshed. Your
  harness state is never in the box.

The workflow's own sandboxes are set aside inside the box: srt doesn't nest, so its agents run in
the box instead.

## The loop {#loop}

```sh
awf-lab loop {name} --program {file} --budget {usd} [flags]   # start
awf-lab loop {name}                                           # resume
awf-lab loop {name} --final --budget {usd}                    # the kept code on the held-out cases
awf-lab loop {name} --patch                                   # the kept code against the start
```

It needs `"sandbox": { "lab": "srt" }` and a `compare`. Every loop command first checks the
tuning cases' [known answers](#known-answer), and is refused while one fails (exit 2).

```text
<!--@include: @/../packages/lab/src/help/loop.txt-->
```

A resume takes each start flag it isn't given from the loop's record, and refuses one that
differs; `--rounds` and `--allowance` belong to each command. When it stops:
[When it stops](/guide/autoresearch#when-it-stops). The stall counts only the tries of the current
command.

- **The start** is a copy of what git would hold in your repository, uncommitted changes
  included, less the datasets' cases, the records folder and `hide`'s paths, with your installs
  linked.
- **The tuning cases** run in an order seeded by the loop's name. Errored and leaked trials are
  left out of the proposer's feedback, and up to ten are listed for you; with no trial of the
  workflow's to read, the command stops, exit 3.
- **The spread**: if `compare` tells the start apart from itself, the loop warns that its
  verdicts are noise-prone, and suggests a new loop with a higher `--trials`.
- **The room**: after the spread, when `compare` has a `room` and it says fewer cases can be won
  than are needed, the loop stops before its first try, exit 3: no try could be kept, however
  good. Add cases the workflow fails, or lower `minWon`.
- **The scope check** refuses a try that changed nothing, changed `evals/` or `node_modules`, put
  a tuning key's marker or about forty characters of its text in a changed file, or wrote a file
  git doesn't see.
- **`--final`** runs under the loop's `--param` and `--trials`. Each check is recorded, and a
  second one says it was asked again. **`--patch`** exits 1 when nothing was kept.

What the loop keeps, in the store under `loops/{name}/`:

| File | Holds |
| --- | --- |
| `loop.json`, `program.md`, `cap.jsonl` | how it was started, and each cap a resume set |
| `spread.json` | the start run twice: the cases that came out differently |
| `tries/{n}/try.json` | the try's decision, why, and its estimate |
| `tries/{n}/proposal.json` | the proposer's hypothesis |
| `tries/{n}/change.patch` | the try's change against the code it started from |
| `tries/{n}/code/`, `tries/{n}/bundle/` | the try's copy of the code, and what the proposer read |
| `finals/{k}.json` | each `--final` check |

With `records` set, all of it but the code and bundles is also written to
`{records}/loops/{name}/`. A clone rebuilds the code from the start commit and the changes, so
the loop goes on there; a loop started from uncommitted changes can't be rebuilt.

## What is kept {#store}

The **store** is one folder per project, `~/.awf/lab/{project}-{first commit}/`, shared by every
worktree and clone of it on the machine. It holds each lab run, each trial's record and saved
files, every grade, the labels, the workflows' own run folders and the loops. A record the lab
can't read leaves its lab run out of history, and `runs` names it.

With **`records`** set in `awf-lab.json`, `run`, `score` and `label` also copy what grading needs
into that folder of `evals/`, to be committed: each lab run, its trials' records and saved files,
their grades and the labels, one file each so two branches never write the same one. Agents'
logs stay in the store, since a grader's run can fill them with a key. Every command reads the
records back into the store first, so a fresh clone sees the committed runs and reuses their
trials. Records hold real inputs and results ([the catch](/guide/evals#the-catches)).

The records are version `/1`; `key.md`, `dataset.json` and the JSON reports are `/0`. An older
record is left out, never converted.
