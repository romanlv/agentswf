# Cases: the reference

The rules of `awf-lab` as built: how a dataset is laid out, what `env.ts` can do, how
trials run and are graded, and what the report and exit code mean. Story
[044](../../../docs/stories/044-cases-for-a-workflow.md) says why it works this way and what is
still to come. A worked example is [`examples/refund-desk`](../../../examples/refund-desk/README.md).

## A first dataset

1. Your project is a git repository with at least one commit: the lab keeps its runs in
   `~/.awf/lab/`, in a store named by the project's first commit, so runs made before it vanish
   from view once it is made. Add `agentswf` from npm (`bun add agentswf`, 0.1.1 or later) and
   `typescript` (`bun add -d typescript`): the lab checks `env.ts` with the project's `tsc`.
   `@agentswf/lab` is not on npm yet: in a clone of this repository run `bun install`, then
   `bun link` in its `packages/lab`, which registers it with bun on this machine, and
   `bun link @agentswf/lab` in the project. The lab's own box (`"sandbox": { "lab": "srt" }`) and
   `loop` need `awf run --in`, which no released `agentswf` has yet: for those, link `agentswf`
   from the clone too, `bun link` in its `packages/agentswf` and `bun link agentswf` in the
   project. Every command here is run as `bunx awf-lab`.
2. `bunx awf-lab case new {dataset}/{case}` writes `evals/awf-lab.json`, the dataset's
   `dataset.json`, a stub `env.ts` and the case's `key.md`.
3. Fill `env.ts` and delete its first line: `run` refuses the stub until then. `setup` turns the
   case's `input.json` into the workflow's argv, which the workflow's `prepare` parses as it does
   on the command line:

   ```ts
   import { defineEnv } from "@agentswf/lab/cases";

   export default defineEnv({
     // the workflow's prepare: ({ argv }) => ({ n: Number(argv[0]) })
     workflow: () => import("../../app/workflow"),
     setup(c) {
       const input: { n: number } = c.input;
       return { argv: [String(input.n)], observe: (result) => ({ answer: result.answer }) };
     },
   });
   ```

4. Write the case's `input.json` (`{ "n": 41 }`) and uncomment `expect` in its `key.md`
   (`answer: 42`): the stub key grades nothing until `expect` or `must` says something.
5. `bunx awf-lab run`.

## A dataset

```text
evals/                         in your project, beside your workflows
  awf-lab.json                 marks the folder; names the judge's model
  mail/                        a dataset: a folder of evals/ holding dataset.json
    dataset.json               the sandbox setting, agents' reach, timeouts, graders
    files/                     what every case shares
    env.ts                     each case's world, and what to read off after the run
    graders.ts                 optional: the dataset's own code graders
    graders/                   optional: grader workflows
    capture.ts                 optional: turns a real run into cases
    cases/trip-form/
      input.json               optional: small facts, such as today's date
      files/                   optional: what env.ts reads, such as the email
      key.md                   what a good result looks like
      key/                     optional: files a grader needs
        answer/                optional: the known answer, which run --answer applies
```

A **trial** is one run of the workflow on one case. A **run** is one `awf-lab run`, with all its
trials. A **column** is one folder of code under one set of parameters: your checkout, each
`--against` folder, and each combination of `--vary`'s values. The **reference column** is your
checkout under `--param` and each `--vary`'s first value: the exit code, history and `--failed`
are its.

## Commands

| Command | Does |
| --- | --- |
| `case new {dataset}/{case}` | a case folder and its key's marker; the first time also `awf-lab.json`, `dataset.json` and a stub `env.ts` |
| `run [--dataset {name}] [--cases a,b] [--failed] [--trials n] [--against {folder}] [--tags a,b] [--holdout] [--param k=v] [--vary k=a,b] [--fresh] [--dry-run] [--budget {usd}] [--json] [--yes]` | each case, each trial, in each column, in throwaway folders, graded against its key; a trial kept from before stands in when nothing that shaped it changed |
| `run --answer [--dataset {name}] [--cases a,b] [--tags a,b] [--dry-run] [--json] [--yes]` | each case's known answer in place of the workflow, one trial each: see [the known answer](#the-known-answer) |
| `report [{run}] [--case {name}] [--json \| --md]` | the last run again, or the one named; one case in full; Markdown to paste |
| `score [{run}] [--grader {name} \| --judge {harness}/{model} [--voters n]] [--tags a,b] [--dry-run] [--budget {usd}] [--yes] [--json]` | grade kept trials again without running them |
| `capture {trial id} (--good \| --needs-work "{note}") [--dataset {name}]` | a new case from a past trial, or from a real run by its awf run id, its key a draft |
| `label {trial id} (--good \| --needs-work "{note}" \| --clear)` | the person's verdict on a trial |
| `loop {name} [--budget {usd}] [--program {file}] [--proposer {harness}/{model}] [--rounds n] [--trials n] [--cases a,b] [--param k=v] [--allowance {pct\|off}] [--no-spread] [--dataset {name}]` | a proposer changes a copy of the code, kept only when `compare` says better; `--budget` starts it, and a resume keeps its cap without one |
| `loop {name} --final --budget {usd}`, `loop {name} --patch` | the kept code against the start on the holdout, once; or as a patch |
| `runs` | the runs kept, newest first |

A run is named by its id, the time it began and four random hex digits
(`20261117-142233-a3f9`), or by those last four (`awf-lab report a3f9`). A trial is named by its
workflow run's id (`20261117T142240Z-c13b6e75`), which `report --case` lists: `label` and
`capture` take it, and refuse a run's id, as `report` and `score` refuse a trial's.

A command takes only its own flags: another command's is refused, naming whose it is, and a
misspelt one names the flag it is near. `loop` takes the flags of the form `--final` or `--patch`
picks. `run` and `runs` take no words. `awf-lab {command} --help` prints that command's synopsis,
its flags and its exit codes; `awf-lab help` or `--help`, every command's.

`run` and `score` print a plan, with an estimate from earlier trials or grades when there are some,
and ask at a terminal unless `--yes`. When their input is not a terminal, as in CI or a pipe, they
don't ask: they run. `loop` asks nothing; its `--budget` is required. `--dry-run` prints the plan
alone. `--budget {usd}` stops `run` starting trials once this run's estimates reach it, and `score`
before a costly grader: the report says how many were not run, and the exit is 3 unless it was
worse already. A run's estimates are its own trials' workflow runs and every grade made while it
ran, a reused trial's included; a grade `score` makes later is not the run's. A run killed before
it finished ends, for this, where the next run started. `run --json` prints the report as
`report --json` does.

`run` starts trial 1 of every case, in every column, then trial 2, one at a time unless
`dataset.json`'s `concurrency` lets several run at once; each prints its line as it ends. A trial
is graded in its own slot, and the report's order does not depend on which ended first. Under
`--budget`, the trials already running finish, so a run with several at once can pass it by
their estimates.

Trials of two cases in a row, in the order they end, that failed a precondition (`c.require`)
stop `run` starting trials, as `--budget` does: the environment isn't ready, and the rest would
fail the same way. The run record says `stopped: "precondition"`, the report names the last
trial's precondition, and the exit is 3 unless a case failed, the lab broke, or a trial is broken
otherwise (5). One case failing one, in every column or every trial, errors those trials, and the
run goes on.

## `env.ts`

```ts
import { defineEnv } from "@agentswf/lab/cases";
import * as mail from "../../school-mail/mail";

export default defineEnv({
  workflow: () => import("../../school-mail/workflow"),   // lazily, after the mocks exist
  setup(c) {
    const inbox = c.fake<mail.Mailbox>({ read: async () => c.json("email.json"), reply: async () => {} });
    c.mock(mail, { agentmailMailbox: async () => inbox });
    return {
      observe: (result) => ({ relevant: result.items[0]?.relevant ?? null, reply: inbox.reply.mock.calls[0]?.[1]?.text ?? null }),
    };
  },
});
```

- **`workflow(c)`**: the workflow as it ships. It may import a copy `setup` made in `c.scratch`
  (for a workflow that finds its project from its own file's folder); mock that copy's modules,
  not your checkout's.
- **`setup(c)`** builds the case's world and returns `{ observe, argv?, stages?, until?, answer? }`.
  It may set `process.env`, which only the trial's process sees. `answer` is for
  [the known answer](#the-known-answer).
- **`observe(result, { stages })`** returns the **facts**: a flat object of strings, numbers,
  booleans and `null`. It never asserts; the key does. `undefined` is a wiring mistake
  (`facts-missing`), `null` says the workflow gave nothing. A name starting `_` is refused
  (`fact-type`): those are run facts, which the lab reads itself. Under `until`, `result` is
  `null`: annotate `observe(result: Result | null)`.
- **`stages`** gives a stage its value instead of running its work (side effects included, so
  `setup` recreates what later code reads); **`until`** stops the workflow once that stage
  returned. A name found nowhere in the workflow's source errors the trial (`stage-missing`); a
  real stage never entered is noted "never reached".

**The one rule**: `env.ts` reaches the workflow only through `workflow: () => import(…)`, and
imports its types with `import type`. A module it imports statically loads before the mocks and
keeps real copies of what it took. A workflow already loaded before `setup` is refused.

### `c`

| Call | Does |
| --- | --- |
| `c.json(name)`, `c.text(name)` | read the case's files over the dataset's shared ones; synchronous |
| `c.input`, `c.dir` | `input.json` (`{}` without it); the built case folder |
| `c.scratch`, `c.root` | the trial's empty working folder; the code folder |
| `c.mock(module, fakes, { real? })` | every function export replaced; the unfaked ones refuse |
| `c.fake<T>(fakes, { name? })` | a strict typed stand-in for an object a factory returns |
| `c.http(routes)`, `c.http.requests` | answers the workflow's `fetch` by `"{METHOD} {URLPattern}"` |
| `c.cleanup(fn)` | teardown, after `observe`, even when the run fails |
| `await c.require(what, check)` | a precondition, in `setup`: `check` returns a value or a promise; falsy or a throw errors the trial before the workflow runs |
| `c.params` | the trial's parameters, `{ name: "value" }`; `{}` without `--param` or `--vary` |

- **`c.mock`** is `spyOn` on each export, typed by the module, so a wrong fake is a type error. A
  call to an export not faked throws "no fake for mail.delete in this case" and errors the trial
  as the dataset's, even if the workflow catches it. Classes stay real unless faked; pure helpers
  stay real when named in `real`; `node:*` and `bun` are refused. It returns plain `bun:test`
  mocks.
- **`c.fake`** refuses a member not given when called; reading `then`, `toJSON` or a symbol gives
  `undefined`, so it can be awaited and logged.
- **Unused**: a fake or route never called is listed on the case's report line, unless `observe`
  read its calls.
- **`c.http`**: the lab's `fetch` replaces `globalThis.fetch` in every trial, from a preload. A
  host a route names is strict; any other host is refused unless it is the engine's own or in
  `realHosts`. Every route names a literal host. A unix-socket `fetch` goes through, recorded. A
  client on Node's `http` or `Bun.fetch` is not seen: mock its module.
- **`c.require`** names what must hold before the workflow runs: the site answers, the config is
  one the checkout accepts, a name is fresh. A falsy value or a throw errors the trial as the
  dataset's, code `precondition`, reason `precondition "{what}" failed: {message}`, even if
  `setup` caught it; the workflow never runs. It gives back what `check` returned. Called outside
  `setup` it is a wiring mistake, and errors the trial as the dataset's. One not awaited still
  counts: failed by the time `setup` returns, the workflow never runs; failed later, the trial
  errors as `precondition` at its end. One `setup` caught before it threw is why the trial
  errored. Two cases' in a row stop the run (see `run` above).
- **Not here**: `expect` (return a fact) and `setSystemTime` (it freezes the engine too; fake the
  day through the workflow's own clock function).

### Where a workflow touches the world

| The call is made by | Faked with |
| --- | --- |
| the workflow's own code | `c.mock`, `c.http` |
| a tool the workflow gives its agents | the same: tool handlers run in the trial's process |
| a command the workflow's code starts (`gh`, `git push`) | wrap it in a module of the workflow's and mock that |
| an agent's own commands (`curl`, a CLI) | not faked; their reach is checked against `agentReach` |

The model is never faked: it is what a case measures. Give agents a service as tools, not as a
command, and cases can fake it.

### The known answer

A case may hold a known-good answer in `key/answer/`, any files: the op a real run built, a
recorded result. `awf-lab run --answer` applies it in place of the workflow, then runs `observe`
and grades: one that fails there is the case's fault (a key that names a fact otherwise, a config
the checkout refuses), caught before a round spends on it.

```ts
setup(c) {
  const built = join(c.scratch, "op.ts");
  return {
    observe: () => ({ op: readFileSync(built, "utf8") }),
    // What the workflow would have done, had it built the known answer.
    answer: (known) => {
      copyFileSync(join(known.dir, "op.ts"), built);
      return { result: { op: readFileSync(built, "utf8") } };
    },
  };
},
```

- **`answer(known)`** applies the answer to the case's world, as the workflow would (copy a file
  into `c.scratch`, call the fakes), and returns `{ result, stages? }`, which `observe` reads as the
  workflow's. `known.dir` is a copy of `key/answer/`. `setup` runs first, so `c.require` holds; the
  workflow is never imported.
- **The answer trial**: one per case that has an answer, on your checkout, under `concurrency`,
  phase `answer` in place of `body`. It is graded by `expect` and the code graders only, never the
  judge or a grader workflow, so it costs nothing and takes no `--budget`. `expect` leaves out the
  key's [run facts](#run-facts): they check the path a workflow's run took, and an answer took none.
  An `expect` naming only run facts grades nothing of the answer: with no code grader, `not graded`. One whose run had an
  agent (a turn in its logs, or an agent or model in its accounting) errors as the dataset's,
  `answer-agents`, said to be `in setup or answer` since the record can't tell which; a case with
  `key/answer/` whose `setup` returns no `answer` errors as `answer-missing`. A throw in `answer`
  is the dataset's.
- **Lines and exit**: a line a case (`{case}: the known answer passes`, `… fails: {why}: the
  case's to fix`, `… errored in {phase} ({code}): {reason}`), and `run --answer` exits as `run`
  does, 3 when no case picked has an answer; it takes none of `run`'s other flags, and checks
  held-out cases too.
- **The record** is an ordinary run with `answer: true`, kept in the store and never written into
  the records, which `report {run}` reads as any run and history, `--failed`, reuse, estimates and
  a bare `score` leave out; `score {run}` grades it when named (a judge that fails a known-good
  answer is the judge's fault), and `capture` and `label` refuse its trials.
- **What the answer is not**: under `key/`, it is never built into a case, not given to any
  grader, nor in a grader's key digest: adding one grades nothing again. Its files are not searched
  for by the leak search, since a correct build writes the same bytes and an agent's tool calls
  quote them in the logs; the marker search stays. Boxed, the box hides them; under `"sandbox":
  "workflow"`, nothing catches a workflow that copies one, so keep a dataset whose agents can reach
  your repository boxed, or keep answers out of it.
- **The loop** checks its tuning cases' answers before each command's first step, a new loop's
  before anything of it is written: one that fails or errors refuses the loop (exit 2), naming the
  cases, since a loop's tuning set is fixed; the lab breaking on one stops it as the lab's (exit
  4). The check runs your checkout's `env.ts`, while the tries run the start's copy of it: on a
  resumed loop whose checkout has moved on, the two can differ.

## `key.md`

```markdown
---
kind: awf.case-key/0
marker: lantern-copper-walrus-tangerine
expect:
  relevant: true
  children: "Daniel"
must:
  - the summary gives the deadline for the form and the money, Tuesday November 3
must-not:
  - the summary presents the grade 5 spring trip as something to act on
---

Why this case exists.
```

- **`expect`**: facts and the exact values they must have. Strings are quoted, and a string is
  always matched exactly. A number fact may be given a bound instead, a map: `{ max: 3 }` (at
  most), `{ min: 1 }` (at least) or both, `{ min: 1, max: 3 }`; one with neither, or a `min` past
  its `max`, is refused when the key is read. A bound on a fact `observe` returned as no number is
  `fact-type`, and `null` against one fails, as against a value. `error` is reserved: a non-empty
  `error` fact fails the trial as the workflow's. A name starting `_` is a run fact, below, never
  one of `observe`'s.
- **`must`, `must-not`**: criteria, sentences the judge decides. A criterion is known by its text:
  edit it and it is judged again.
- **Optional**: `known-failing: true`, `pass: 2/3` (this case's bar), `draft: true` (never
  graded), `captured` (written by `capture`), and `tags: [forms, school]`, plain words the report
  groups cases by and `--tags` picks them by. No grader reads tags: editing them grades nothing.
- **`marker`**: random words `case new` writes, a tripwire for a leaked key.
- Read strictly (YAML 1.2 core): an unknown field is refused, and `no` is not a boolean.

### Run facts

After a trial, the lab reads the run's own record (`awf logs`) and keeps, beside `observe`'s
facts, how many turns the path took. Only `expect` reads them, when the key names one; the
report's `--case` view and the loop's proposer show them with the facts, the proposer with the
trial's time and each stage's. They are counts, never times: a time differs run to run.

| Fact | Means |
| --- | --- |
| `_turns` | every turn the run took |
| `_turns_{outcome}` | the turns that ended so, each 0 or more: `_turns_answered`, `_turns_unanswered`, `_turns_blocked`, `_turns_timed_out`, `_turns_failed`, `_turns_cancelled` |
| `_turns_by_{agent}` | the turns the workflow started for that agent: a check loop's rounds are its checker's turns |

What a turn counts: one operation, as its line in the run's record settled. A nudge is part of
its turn, never one of its own; a compaction is no turn. A turn a message to the agent started
(its line's `cause`) counts in `_turns` and its outcome's, not its agent's. An agent's turns are
counted by its name over the whole run: every nested call and every attempt. An agent the run
opened that took no turn is 0.

Names: an outcome's `-` is written `_` (`timed-out` is `_turns_timed_out`); an agent's name is
as the workflow gave it, so one with `@` or `.` is quoted in YAML. The key is read against these
names: any other `_` name (`_turn_blocked`, `_ms`) is refused there, as is a run fact given
anything but a number or a bound. An agent's name can't be checked until the run: one the run
never opened, such as a typo, is `facts-missing`.

```yaml
expect:
  _turns_blocked: 0
  _turns_timed_out: 0
  _turns_by_checker: { max: 3 }
  "_turns_by_review@2": { min: 1 }
```

They are kept in the trial record, so `score` grades a key that names one on a kept trial without
running it. A trial kept before the lab read them has none: a key naming one errors it as
grading's `facts-missing`, `kept before the lab read run facts; run it again`.

## `dataset.json` and `awf-lab.json`

`dataset.json` (`kind: awf.case-dataset/0`):

| Field | Means |
| --- | --- |
| `sandbox` | required; `"workflow"`: trust the sandboxes the workflow opens; `{ "lab": "srt" }`: the lab's box around each whole trial |
| `agentReach` | required; `{ network: [domains], webSearch?, sockets? }`: what agents may reach beyond their model domains |
| `timeout`, `setupTimeout` | the body's limit (`30m`), and `setup`'s and `observe`'s (`10m`) |
| `realHosts` | hosts the workflow's own code may reach for real |
| `pass` | the bar for every case: `"all"` or a fraction up to 1, such as `"2/3"` |
| `reuseDays` | how many days a kept trial may stand in for a new one; 14, 0 never |
| `concurrency` | how many trials of a run may run at once, across its cases and columns; 1. Each trial has its own folders, box and run; set it to what the agents' accounts allow at once |
| `holdout` | cases set aside for a final check: `run`, `--failed` and history leave them out; `run --holdout` runs them alone |
| `keep` | paths saved from the scratch folder, for graders |
| `graders` | `"name"` (a `graders.ts` export), `{ grader, onDemand }`, or `{ workflow: "graders/x.ts", readsFacts?, onDemand?, timeout? }` |
| `judgeAgent` | `{ harness, model }` for the criteria judge, over the workspace's |

`awf-lab.json` (`kind: awf.lab-workspace/1`): `judgeAgent`; `store` in place of the default;
`records`, a folder inside `evals/` that each run's records are also written to, to be committed;
`hide`, paths of the code folder, relative to it, that the lab's box hides as it hides keys, for
tracked files that hold or quote one.

## A trial

1. The lab builds a case folder (the shared files, the case's own, `input.json`; never the key)
   and an empty scratch folder, outside the repository, and looks for the marker there.
2. It starts the code folder's own `awf`: `bun --no-env-file --preload {fetch} {awf bin} run
   --json --quiet --cwd {scratch} --run-root {store} --timeout {backstop} evals/{dataset}/env.ts`.
3. In that one process: `setup`, the workflow, `observe`, teardown. The phase, refused calls,
   unused mocks and the facts go to the trial file (`AWF_LAB_TRIAL`), read whatever the ending.
4. The lab checks every agent's sandbox against `agentReach`, looks for the marker again (scratch
   folder, result, saved files, the agents' logs), saves `keep`, grades, and deletes both folders.

- **Before the first trial**, each folder is checked: `env.ts` type-checks with that folder's
  `tsc`, `@agentswf/lab/cases` resolves, its `awf` is at least 0.1.1 and writes records the lab
  reads, and `judgeAgent` is set when keys have criteria. A miss exits 2.
- **Timeouts are per phase**, timed by `defineEnv`; `--timeout` is a backstop. On a timeout or a
  cancel, teardown still runs.
- **The reach check**: an agent with no sandbox, a sandbox domain beyond `agentReach` and the
  agent's model domains, web search or sockets not allowed (cursor always counts as web search):
  the trial errors as `reach`. It checks after the fact; it is not a wall.
- **Order**: trial 1 of every case and column, then trial 2. One `run` or `score` at a time per
  machine, under a lock in `~/.awf/lab/`.

## Outcomes, verdicts, exit codes

A trial's outcome, the first that applies:

| Outcome | When |
| --- | --- |
| leaked | the marker, or a copy of a `key/` file, turned up |
| errored | the **dataset's** (`setup`/`observe`/teardown threw or timed out, a refused call, `reach`, `prepare` refused the argv, `fact-type`: a fact no string, number, boolean or null, or of another type than the key's value; `facts-missing`: a fact undefined, or one the key's `expect` names that `observe` never returned, or a run fact the run's record gave no value for; `stage-missing`, a given value its schema refused, `precondition`: a `c.require` that failed; `answer-missing` and `answer-agents`, an answer trial's), **grading's** (a grader threw or timed out; under `score`, `expect`'s `fact-type` and `facts-missing` against a key changed since the trial ran), the **harness's** (the run's last settled turn ended `blocked` or `failed`, and then the workflow's body failed or the workflow stopped itself: the harness stopped the agent, so no change to the workflow is shown to fix it; not the body's timeout, nor an `error` fact), the **provider's** (a missing login; or one lost on that last failed turn, when the workflow's error or stop quotes the turn's reason, `… needs a login …`: the run's turn line holds no reason, so a workflow that drops it leaves a lost login the harness's; tried once more), or the **lab's** |
| failed | a grader failed it, or the workflow erred: its body failed, timed out or stopped, or `error` was set; a turn that timed out or went unanswered stays the workflow's, as does a graded failure whatever its turns |
| undecided | a grader could not tell |
| passed | every grader with a verdict passed it |
| graded by numbers | graders gave numbers only |
| not graded | no grader applies, or the key is a draft |

A case's verdict, with T trials, a bar b, need = ceil(b × T), p passed, f failed: **passed** when
p ≥ need; **failed** when f > T/2; **flaky** when it has both passes and failures; **unclear**
otherwise. History shows the case's last five verdicts in the reference column, oldest first, each
a mark: `✓` passed, `✗` failed, `~` flaky, `?` unclear. They come from earlier runs with a column
of your checkout, by its path on this machine, under the same parameters; a run that only reused
trials adds none. History, and a report of an older run, read each trial by its newest grades, so
a `score` since it ran changes them. Runs from another machine's records show in `runs` and `report {run}`,
not in history. A known-failing case that passes at three trials or more is "now passing".
`--failed` runs the cases whose newest verdict was failed, flaky or unclear again, at that run's
trial count, and always fresh: the trials that failed are never its answer.

Exit codes, from the reference column alone: **4** the lab broke, or a trial errored by the lab
or was cancelled, before any other; **0** every case that must pass passed; **1** one failed;
**5** none failed, but a trial errored by the dataset, by grading or by the harness, or leaked;
**3** flaky, unclear, partial, a budget stop, a stop on preconditions (over a 5 only when every
broken trial failed a precondition), or nothing graded; **2** refused before any trial. Known-failing cases
never change it by their verdict.

## Grading

A grader is given the case (folder, input, key without its marker, `key/`), the result, the saved
files, the scratch folder during the trial, `params`, and with `readsFacts` the facts and stages'
values. It returns `verdict?`, `numbers?` (`{ count, of }` summed per column, or `{ value }`
shown as a median), `reasons`, `parts?` (one per thing judged, with `label`, `why`, `settled`,
`votes`), or `notApplies` alone. `key/answer/` is reserved for [the known answer](#the-known-answer):
no grader sees it.

- **Code graders**: `defineGrader({ grade, readsFacts?, version? })` exports of `graders.ts`, run
  in a helper process in your checkout, never in the lab's.
- **Grader workflows**: files in `graders/`, run with your checkout's `awf run`, reading a grade
  folder through `gradeCase()`: `grade.json`, `case/`, `key.json`, `key/`, `result.json`,
  `facts.json`, `kept/`, and `previous.json` (its earlier parts, so it judges only what changed).
  Their cost is grading's.
- **Built in**: `expect`, and `criteria`, the lab's judge: three voters per criterion unless
  `judgeAgent` gives `voters` (odd, up to 9), each given it alone; a majority of them decides, a
  split is counted, fewer agreeing is `unsettled`.
  A criterion judged from saved files is marked "read, not run". It is judged only on changed
  criteria when its version and `judgeAgent` are unchanged.
- **Order, cheap first**: `expect`, code graders, then grader workflows and the judge, which are
  skipped once a trial failed ("not judged").
- **Who decides** is read from the current `dataset.json` and key: `expect` when the key has
  values, each dataset grader not `onDemand`, the judge when there are criteria. Other grades are
  shown as "not in the verdict".
- **Versions**: each grader declares semver (`defineGrader`'s `version`, a workflow's
  `meta.version`, `1.0.0` when absent). A minor bump means it judges differently.

**`score`** grades kept trials again, never running `env.ts`: a grader with no grade, an errored
one, a changed key digest (the part of the key it reads), a changed `{major}.{minor}`, or for the
judge a changed `judgeAgent`. A trial whose case input changed is left, with "run it again".
`--budget` stops before a costly grader once the estimates reach it (exit 3).

**Judges compared, `score --judge {harness}/{model} [--voters n]`**: the kept trials' criteria
judged again by another judge, beside the one `judgeAgent` names. Its grades are kept with its
agent and voters, marked `beside`, and never decide: the verdict stays the configured judge's.
The report gives each beside judge's trials, grading cost and how often its verdict differs, and
with labels each judge's agreement with the person and its cost, the deciding one marked; a judge
asked again grades only what changed. Switching judges is an edit of `judgeAgent`.

## `--against {folder}`

Another checkout of the project, with its own install. Its `env.ts`, code and `awf` run; its
cases, keys, `dataset.json` and graders are never read, so what counts as a pass comes from your
checkout. The report puts columns side by side: verdicts, time and cost, numbers, the cases that
came out differently (largest first), "also fails in {column}". When the columns ran different
cases, as a `--budget` that stopped the run leaves them, each short column names its cases not
run, once. With no trial passed or failed in any column, as when every case is graded by numbers
only, the pass and fail lines (came out differently, more passes, rates) are left out. Which
column is better is [`compare`](#compare-what-better-means)'s.

## Reuse

A trial kept from an earlier run stands in for a new one, within `reuseDays`, when nothing that
shaped it changed. That is one digest over: the code (every file git would hold in the folder,
less each dataset's cases, keys, `dataset.json`, graders and `capture.ts`, `awf-lab.json` and the
records folder; `env.ts` and what it imports stay in), the parameters, the built case, the trial
settings of `dataset.json` (`sandbox`, `agentReach`, the timeouts, `realHosts`, `keep`), the
folder's `agentswf` version and the lab's own trial code. Outside git, nothing is reused.

- What only grades is left out, so a key, grader or bar edit runs nothing: the run grades the
  reused trials again where their grades are out of date, as `score` would.
- Never an errored, leaked or stopped trial. A copy is never counted twice: asking for more trials
  runs only the difference. `--fresh` runs every trial anew.
- A reused trial is not copied: the new run's folder holds `reused.json`, a pointer to where it
  ran, and its grades stay one list there, whichever run grades it again. One workflow run stands
  for one trial of one column, so two columns that shape trials alike (a clone at the same
  commit) each get their own. The plan counts reused trials and prices grading them again; that
  grading counts towards `--budget`. The report gives their cost apart.
- The model behind a name can change without the lab knowing: that is what the window is for.

## Parameters: `--param` and `--vary`

`--param {name}={value}` sets a parameter for every trial; `--vary {name}={a,b}` makes a column for
each value, and with more than one, every combination, in each folder. `env.ts` reads them as
`c.params` (the lab passes them in `AWF_LAB_PARAMS`) and turns them into argv or a module to load;
graders get them as `params`. A name is a letter then letters, digits, `-` or `_`; a value is a
string. A column is named by the folder and the parameters that differ, such as `model=b` or
`against 1 model=b`. A setting with many named combinations, such as review variants, is one
parameter whose value `env.ts` looks up in its own table: `--vary variant=lenses,fork`.

## Labels

A grade is only as good as its agreement with the person, and that drifts as criteria, prompts
and models change, so it is measured on every report.

- **`awf-lab label {trial id} --good`**, or **`--needs-work "{note}"`**: the person's verdict on
  one trial, found by its id, its workflow run's (`report --case` prints each trial's, with the
  command).
  The person runs it, or tells a coding agent what was wrong. `--clear` takes it back; a newer
  label replaces an older. `capture` of a trial labels it with its mark.
- Labels are kept in `{store}/labels/{dataset}.jsonl`, one line each (the trial's workflow run
  id as `runId`, not the lab's run id), and in the records folder when it is set, a file each. A label is on the workflow run, so a reused copy keeps it, and a `score` that
  grades again shows at once whether the lab now agrees more.
- **Agreement**, on the run's labeled trials: of those marked good, how many the lab passed; of
  those marked needs-work, how many it failed, given apart, since a lab that passes everything
  agrees with a mostly good set. The same for each deciding grader, the judge by its agent and
  version; each disagreement is listed with its note. `report --json` gives it as `labels`.
- **The judge's mark**: the report says "not checked against a person" until the person labeled
  10 trials of the dataset that the current judge (its agent and `{major}.{minor}`) graded, 3 of
  them needs-work, counted across runs.
- A label is the verdict on the trial, not on each criterion; the note says why.

## `capture`

- **A trial's run**: its case's files and input are copied; with `--good`, `expect` is drafted
  from its facts (strings over 60 characters left commented: prose won't match word for word).
- **A real run** in `.awf/runs/{workflow}/{id}`: the dataset's `capture.ts`, a
  `defineCapture(({ run, root }) => cases)`, rebuilds one or more cases from it in the helper
  process. `--good` needs a run whose last attempt completed.
- The key is a draft: remove `draft: true` once it says what a good result is.

## The report

One line per case that did not pass, with its passes, the first failing check and its reason, and
its history; "passed, with notes" for unused mocks or stages never reached; "not graded" with why
(the key is a draft, or has no expect, must or must-not). Then case verdicts and trial counts
(errored by whom, undecided, leaked, splits), each only when there are some, median time and cost
per trial with grading's cost apart (no cost when the workflow ran no agents), each dataset
grader's pooled numbers, median time per stage, the judge and whether it shares a family with the
workflow's model, and grades out of date. Runs history leaves out are named by `runs`, not in each
report. `report --case` shows each trial's result, facts, votes and reasons, and the command for its
agents' logs. `--json` output is `awf.case-report/0`; schemas are in `schema/`. After `run`'s own
plan, which named the dataset, the code and the parameters, its report starts at the run's id.

## Rates: how sure

Cases are the independent units: a case's trials share its input and are never pooled as if
independent. Each interval is 95%.

- **Cases passed**, with Wilson's interval: `5/7 cases passed, 95% 36–92%`.
- With more than one trial a case, **the mean of each case's pass fraction**, its interval from
  the spread across cases (Student's t); at k trials a case, **pass^k** (cases whose k trials all
  passed: what a workflow that must work every time is judged on) and **pass@k** (any passed).
- With columns, each column's rates and its **difference from the reference on the same cases**:
  the mean change in pass fraction, an interval from the per-case changes, and "no difference
  shown" unless a sign test on the cases that changed says so (p < 0.05: six cases one way at
  the least). Two columns' own intervals can overlap while the paired difference is clear.
- **By tag**: a line per tag, its cases passed in each column, and its failing cases.

## `compare`: what "better" means

A dataset says it by exporting `compare` from `graders.ts`, built with `@agentswf/lab/cases`:

```ts
import { better } from "@agentswf/lab/cases";

export const compare = better.paired({
  primary: "match.recall",
  guards: [{ metric: "cost", margin: 0.05 }],
  metrics: { "match.recall": { onFailure: 0 } },
});
```

- **`better.paired({ primary, guards?, tiebreak?, … })`**: a sequential paired rule on per-case
  means: "worse" as soon as it shows, "better" only past an O'Brien–Fleming bound at the planned
  looks, guards that may not get worse by their margin, tie-breakers. Undecided once the plan has
  run, its reason ends with what more cases would do, at the spread so far: about how many would
  pass the bound or show a guard within its margin, how many more won would meet the floor, or
  that a guard's mean is past its margin, which more cases won't change.
- **`better.mean(fn, { direction?, onFailure? })`**: better on the mean of a number of your own per
  trial, paired by case.
- **`defineComparison({ version, compare })`**: your own rule, given `{ reference, column,
  planned }` and returning `{ verdict, stop, reason, metrics }`.
- A metric is `passed` (1 or 0), `cost`, `seconds`, or a grader's number, `{grader}.{number}` (a
  count as its fraction). `cost` and `seconds` are better lower, the rest higher; `metrics` says
  otherwise, and `onFailure` what a trial whose workflow failed scores (`missing` leaves it out).
  Errored and leaked trials are left out.
- The report gives each column's verdict against the reference, the rule's version, its reason,
  and whether more trials may tell; `report --json` gives it as `compare` on each column. `stop`
  is for a loop's try: `run` still runs every trial it planned. It runs in the helper process in
  your checkout, as code graders do.

## The lab's box: `"sandbox": { "lab": "srt" }`

The whole trial, `awf run --in` with `env.ts`, the workflow's code and its agents, runs in one
srt box, so code an agent wrote reads no key. awf makes the box: it carries each harness login you
have in, as it does a sandboxed agent's, and writes a refreshed token back after. The lab decides
what the box reaches. srt does not nest, so the workflow's own sandboxes are set aside and its
agents run in the box, launched as sandboxed agents are.

- **Reads**: the code folder and the case folder; awf adds the system, bun, awf, each harness
  you're logged in to, and what the workflow's `node_modules` links lead to.
- **Hidden inside them**: `.git` (history holds committed keys), every case's `key.md` and `key/`,
  what git ignores but `node_modules` (a `.env`), the records folder, `hide`'s paths, the store;
  the home folder whole.
- **Writes**: the scratch folder and the trial file's folder; awf adds the trial's run root, its
  box's home and temp folder, the engine's sockets, and the folder under `/tmp` where cursor locks
  a resume, which your own cursor shares. The run's records move into the store after.
- **Network**: `agentReach.network` and `realHosts`; awf adds each logged-in harness's model
  domains.
- **Logins**: the box's home is its own. claude logs in with `CLAUDE_CODE_OAUTH_TOKEN`, cursor
  with `CURSOR_API_KEY`, and codex and pi with a copy of their `auth.json`, refreshed back to
  yours after the trial unless yours changed meanwhile. Your harness state, which can hold earlier
  judging's transcripts, is never in the box.
- **Reach**: the box is each agent's reach, recorded as the trial's with `agentReach.network`.
  `agentReach.webSearch` keeps the agents' model-side web tools; without it they are off.
- Docker is not built yet; macOS's srt is.

## The loop: `awf-lab loop {name}`

A proposer agent changes a copy of your code, the copy runs against the code it changed, and it
is kept only when the dataset's `compare` says better. It needs `"sandbox": { "lab": "srt" }` and
a `compare` in `graders.ts`, and runs until its estimates reach `--budget`, which starting one
needs.

1. **The first run** names `--program`, the operator's steering, which the proposer reads every
   try, and copies your repository as it stands into the store: what git would hold, less each
   dataset's `cases/` and the records folder, its installs linked. The start is the incumbent.
   Each run of `loop` first checks the tuning cases' [known answers](#the-known-answer), a new
   loop's before anything is written, and is refused (exit 2) while one fails.
2. **The start's spread**, once, before try 1: the start runs twice on the tuning cases, as two
   columns of the same code (`the same code again`), every case. The line `the start twice:
   {primary} {difference}, {k} of {n} cases differed ({names})` says how far its outcome moves on
   its own (M7). If `compare` calls the start better or worse than itself, the loop warns `… its
   verdicts are noise-prone at {n} trials; start another loop with a higher --trials` (a resume
   can't change them), again in each command's closing block, and goes on: the spread stops
   nothing and sets no trials. The cases that differed go to the proposer in `rules.json` as
   `unsteady`, and each try's reason adds `({k} of the cases it won or lost also differed between
   two runs of the start)`, or `(none of them differed between two runs of the start)`. It costs
   one more run of the start, counted toward the cap (which can stop it, exit 3, `by the start's
   spread`), and a cut one runs again on resume, reusing what finished. Once recorded it stands.
   `--no-spread` skips it, recorded so; each try's reason then says `the start's spread not
   measured`.
3. **Each try**: the incumbent runs on the tuning cases, the dataset's cases but the holdout, in
   an order seeded by the loop's name (`--cases` picks some); its trials are reused where nothing
   changed. The proposer, in the lab's box, reads a bundle (the program, each tuning trial's facts,
   outcome and every grader's verdict, numbers, reasons and parts, the earlier tries, the rules)
   of the trials whose outcome is the workflow's: an errored or leaked one is left out, since no
   change to the workflow fixes it, and the loop lists those for a person (`try {n}: {k} trials
   not the workflow's, left out of the proposer's feedback:`, a line each, up to ten)
   and changes a clone of the incumbent's code; it may write the clone but not its `evals/`. The
   change is committed as the try. The graders' reasons and parts may quote a tuning case's key,
   as `expect`'s "the key wants" and a criterion's text do: the tuning cases are what the proposer
   learns from. A held-out case, its key and its trials never reach it, and neither box reads a
   key of the workspace, wherever the code it runs sits. With no trial the workflow's, the
   proposer isn't run: the command ends, exit 3, the try undecided.
4. **The scope check**, in code, before anything runs: a try that changed nothing, anything under
   `evals/` or an install, put a tuning key's marker or about fifty characters of its words in a
   changed file (forty-character windows, ten apart), or wrote a file git doesn't see is refused.
   A known answer's words are not among them: a built answer may share the workflow's own code.
5. **The run**: the incumbent and the try, as two columns, case by case in the seeded order, each
   case's trials in both started before the next, until `compare` says stop, given only the cases
   both ran; under `concurrency`, a case is checked once it and every case before it ended, and
   the trials running then finish. On `better` the try is the incumbent; otherwise it is discarded.
6. **Stops**: the cap (exit 3), checked before each run and before the proposer; three tries in
   a row that kept nothing, which stop the command but not the loop (look at them, then run it
   again and it goes on); the rounds (`--rounds`, 1 unless told). The cap counts the
   proposer's and the trials' estimates, summed from each try's records as it goes: the runs it
   started, read from the store, and each proposer run's estimate, so a cut loses none of it. A
   run that printed no record, as one cut short, is priced from its folder.
   A run stops starting trials once the cap is reached, so its last trial may cross it. A try
   the cap stops is left undecided; a larger `--budget` on `loop {name}` raises the cap and
   resumes it. A run, the incumbent's or the try's, that two precondition failures stop ends the
   command too (exit 3), naming the precondition, the try undecided: once it holds, `loop {name}`
   resumes as after a cut.
   `--allowance` waits before each step while a plan window the proposer, or a `harness/model`
   parameter, draws on is that far used (90% unless told; `off`).

`loop {name}` again resumes: a try cut short after its proposal runs with it; before, it is
proposed again, its estimate from before still counted. A resume takes from `loop.json` each flag
it was started with that it isn't given (`--dataset`, `--cases`, `--trials`, `--param`,
`--proposer`) and keeps the cap unless `--budget` sets another, and says so in one line: `loop
{name} resumes as loop.json has it`, with `, its cap {usd}` when no `--budget` was given. A flag
given that differs from the record is refused, naming both values (each `--param` as given, in
any order); so is a loop whose dataset's holdout or `graders.ts` changed, or whose tuning case is
gone: its tries are judged alike. `--rounds` and `--allowance` are each command's own. A loop
takes no `--tags`, `--against`, `--vary`, `--failed`, `--fresh` or `--holdout`; `--final` takes
only `--budget`, and `--patch` nothing.
`--final --budget {usd}` runs the kept code against the start on the held-out cases, under the
loop's `--param` and `--trials`, each check recorded (a second says it was asked again; one a precondition stop
cut short is no check, recorded nothing, and exits 3); `--patch` prints the
kept code against the start. Records: `{store}/loops/{name}/loop.json`, `program.md`,
`cap.jsonl` (a cap a resume set), `tries/{n}/` (`code/`, `bundle/`, `runs.json`,
`proposer.jsonl`, `proposal.json`, `change.patch`, the try's change against its parent's code,
`try.json`), `spread.json` with `spread/runs.json`, `finals/{k}.json`; their schemas are
`schema/case-{loop,try,proposal,final,spread}.schema.json`.

With `records` set, each loop command also writes the loop's own files into
`{records}/loops/{name}/`: all of the above but the code, the bundles and the proposer's runs. A
store that lacks them, as on a clone, reads them back, and builds the code again from the start
commit and each change it needs, so the loop goes on, `--patch` and `--final` included, wherever
the project is cloned. A loop started from uncommitted changes can't be built again: it goes on
where it started. A loop of the same name started elsewhere, or a try decided otherwise in the
records, is refused.

## The key stays hidden, and how far

`key.md` and `key/` are never copied into a case or scratch folder, and no trial record holds
them; an answer trial alone reads a copy of `key/answer/`, beside its folders. A grader workflow's run, in the store, does. The marker is searched before and after each
trial, git history included; a trial where it turns up is leaked and not counted. It catches a
copied key, not one read and reworded. A workflow whose agents work inside your repository can
read a committed key from git history: keep its agents' folders outside it.

## What is kept

The store, one per project: `~/.awf/lab/{project}-{first commit}/`, named by the main checkout's
folder and the repository's first commit, so every worktree and clone on a machine shares it
(outside git, one per folder). It holds `runs/{id}/run.json`, each trial's `trial.json`, `kept/`
and `scores.jsonl` (every grade, newest last); each built case once, under `inputs/{digest}/`;
and the workflows' runs under `awf-runs/`. A record the lab can't read leaves its run out of
history, and `runs` names it.

**`records`**: with it set, `run`, `score` and `label` write their run into `{records}/runs/{id}/`,
with the runs it reuses: the run, each trial's record or reuse pointer, `kept/`, and its grades as
a `scores/` folder of one-line files; labels go to `{records}/labels/{dataset}/`, a file each, so
two branches that grade or label never touch the same file. Not the built case, which is built
again from the case folder and checked against the trial's digest, nor the agents' logs, which a
grader's run can fill with a key. Every command first reads the records into the store, adding
what it lacks and writing nothing in `evals/`: a fresh clone sees the runs committed and reuses
their trials, and grades made elsewhere come in. A bare `report` or `score` takes your checkout's
newest run, not another worktree's.
Records hold real inputs and results: keep a dataset of private data in a private repository.

The records (`case-run`, `case-trial`, `case-score`, `case-grade`, `case-label`, and the loop's
`case-loop`, `case-try`, `case-proposal`, `case-final` and `case-spread`), `grade.json` and `awf-lab.json` are
`/1`; `key.md`, `dataset.json`, `report --json` (`case-report`) and `score --json`
(`case-scored`) are `/0`. An older version is named and refused or left out, never
converted. agents.wf is in evaluation: the code shapes you write against (`defineEnv`, `c`, a
grader's result, `compare`) may change without a version.
