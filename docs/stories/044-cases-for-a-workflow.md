---
id: "044"
title: "Run a workflow on cases you wrote, with its services faked, and get a score"
summary: "A person writes cases (an input and what a good result looks like); awf-lab runs the workflow with outside services faked, grades each result, and exits non-zero on a regression. The same cases run on other code or parameters side by side, the person's labels keep the graders honest, and an agent loop can change a workflow, keep what is better and check it on a holdout, for any workflow."
type: story
status: awaiting-human-review
epic: loop
discovered_in: "a conversation about evals built from runs, 2026-11-09"
depends_on: ["008", "010", "011", "013"]
---

# Run a workflow on cases you wrote, with its services faked, and get a score

**How to read this.** "Where it stands" says what is built and what is left. Outcome and How it
works say what the toolset is for; Design and Decisions say how it is shaped and why. The rules
of what is built are in [`site/reference/awf-lab.md`](../../site/reference/awf-lab.md), taught by
[`site/guide/evals.md`](../../site/guide/evals.md) and
[`site/guide/autoresearch.md`](../../site/guide/autoresearch.md); where this story and the
reference differ, the reference is what runs. [[workflow-cases]] is the earlier thinking. Each
task's plan, review and fixes are in the commits on `workflow-cases`.

## Where it stands

2026-11-29, on branch `workflow-cases`, not merged. Tasks 22 to 31 built [[lab-config]]: the lab's files and commands are the design's, with where the build differs in its "As built" section. Awaiting the person's review.

| | |
| --- | --- |
| **Built** | cases with `input/`, `shared/` and keys that carry holdout, tags and `pass`; `trial.ts` (versioned, `sandbox` and `limits`, `setup` returning `stubStages`, `stopAfterStage` and `evidence`, named strict mocks and `fetch` routes) and `grading.ts` (`facts` over the trial record, graders as one ordered list with `sentences` and `manual` ones, `pass`, `compare`); `evals/awf-lab.config.ts` and the git-ignored local file, datasets and loops as entries; known good records, `case pin` and `case check`; one command grammar (`case new\|capture\|pin\|check`, `run`, `score`, `report`, `label`, `loop run\|final\|patch`, `runs`, `config`, `-C`); reuse by version; verdicts, history, both exit tables; `--against`, `--param`, `--vary`, `--limit`; one store per project, records, labels, tags and rates; the lab's box, hiding every other case, key, grading file and the config; the loop (tasks 0, 2, 4, 5, 7 to 17, 19, 21 to 31). Live on the new files: refund-desk, air-1, air-open, workday-web's builds and x-cli's builds; the mail triage moves with the released lab |
| **Next** | the person's review of tasks 22 to 31; then task 6 on a build: a fresh x-cli build, made in a throwaway clone, captured and run; then task 18's browser half once Q16 is decided |
| **Waiting on the person** | task 1, labels on the mail dataset (and with it task 3's check); Q16, how a boxed loop reaches a signed-in browser |

The point of tasks 12 and 14 to 19 is the hill-climb itself, for any workflow: the datasets are
where it is tried, and a round is read for what it shows about the method before its pass rate.
No live loop has kept a try yet (task 19 says why).

## Outcome

Today, when a workflow gets something wrong, you fix the prompt, run it again on whatever is at
hand, and hope. Nothing remembers the email it misjudged last week, and nothing tells you that
your fix broke one it used to get right.

This story gives a workflow's author three loops, each on the one before:

1. **Regressions.** You write cases: an input and a key saying what a good result looks like,
   often starting from a run that went wrong. `awf-lab run` runs the workflow as it ships, with its
   services faked per case, several trials each, and grades every result. A case that must pass
   and fails exits non-zero, in CI or at the keyboard.
2. **Comparisons.** The same cases on other code (`--against` a worktree) or other settings
   (`--vary model=a,b`), side by side in one run, with rates you can trust and, when the dataset
   says what "better" means, a verdict.
3. **Improvement.** An agent changes a copy of the workflow, the lab compares it with the current
   best, keeps it only when better, and checks the winner once on cases it never tuned on, for any
   workflow with cases.

Throughout, the person stays the ground truth: their labels say how often the graders agree with
them, so a judge that drifts shows.

It is built against two workflows that pull in opposite directions: a mail triage
(`school-mail` in `mini-workflows`: seconds and cents a trial, nothing real touched) and
web-to-cli's build (half an hour and dollars a trial, a live site), then autoresearch's review
datasets. The build was first tried on workday-web (task 5); from here it is x-cli's, the CLI
closest to the template (Decisions).

## How it works

```text
evals/mail/cases/trip-form/            one case: input files and key.md
evals/mail/env.ts                       the case's world: mocks, routes, the clock; what to read off
        │
awf-lab run ──▶ for each case × column × trial:
        │         build the case folder (never the key) and a scratch folder
        │         {folder}'s own awf run env.ts        ─▶ result + facts
        │         check agents' reach, search for the key's marker
        │         grade: expect → code graders → grader workflows, the judge
        ▼
report: a verdict per case (passed, failed, flaky, unclear), history, columns, cost; an exit code
```

- **A case** is a folder: the input (files, `input.json`) and `key.md`, with `expect` (exact
  facts code checks) and `must` / `must-not` (sentences a judge decides).
- **`env.ts`**, one per dataset, sets up each case's world as a unit test's setup does, with
  `bun:test` mocks: a fake inbox, `fetch` routes for a site, the case's day. The workflow runs
  unchanged. `observe` returns flat facts; the key is the assertion, so a key edit needs no code.
- **Graders** turn a result into a verdict, numbers and parts. Two are built in (`expect`, the
  criteria judge); a dataset adds its own as code or as a workflow. `score` grades kept trials
  again when a key or grader changes, without running the workflow.
- **Every trial is fresh**: its own process, its own folders, deleted after. Agents' reach is
  checked against `dataset.json` after every trial; a leaked key marks the trial leaked.
- **Nondeterminism is expected**: several trials a case, a flaky verdict apart from failed, and
  history beside each case.

The commands, the file formats and every rule: [`site/reference/awf-lab.md`](../../site/reference/awf-lab.md).

## Scope

In scope: everything under Design, and what is built (the reference). Out of scope:

- Any change to `engine` or `contract` but the small ones the person chose for task 10
  (`awf run --boxed`, `AWF_CONTROL_ROOT`, a start time where `ps` is forbidden). Given stages and
  `until` are the lab's own `wf`.
- Faking what agents' own commands reach inside a sandbox (Q9); their reach is checked instead.
- An engine-enforced ceiling on a workflow's own sandboxes; under `"lab"` the box replaces them.
- Converting the review kind's stored runs; fixtures and keys are converted.
- The lab making a checkout or installing dependencies for `--against`.
- Faking an agent's answer inside a stage: a recorded answer goes stale. A whole stage can be given.
- Workflows with events; keys kept outside the repository.
- What comes after (see "Toward the best toolset").

## Context and evidence

- Practice (Anthropic's "Demystifying evals for AI agents" and its statistics paper, OpenAI's
  eval best practices, promptfoo, Braintrust, LangSmith, Inspect, SWE-bench, Hamel Husain's
  evals FAQ) tells two modes apart: a **regression suite** of cases that should pass nearly
  always, gating on a fixed bar and rerunning only failures; and a **capability experiment** of
  cases expected to fail at first, needing several trials, paired comparisons and error bars.
  All grade the outcome, not the path, use a fresh environment per trial, run cheap graders
  first, read transcripts, and check LLM judges against people.
- At 95% per trial, 12 cases at three trials pass "every trial" together about 16% of the time
  (0.95^36), hence the flaky verdict.
- Three voters on one model and prompt are correlated; requiring all three to agree makes most
  runs unclear, hence a majority.
- The judge cost about 60 times the mail workflow it judged (task 3: $3.53 of grading for $0.06
  of trials), three Sonnet voters per criterion.
- Constraints: the lab runs workflows only through `awf run` (boundary 5); a sandbox may not be
  granted a path in `~/.awf`; a sandbox lets an agent read the git history of the repository it
  works in.

## Code map

- `packages/lab/src/`: `format/` (pure: settings, keys, records), `env/` (`@agentswf/lab`, run in
  the project's process), `lab/` (the lab's side), `judge/` (the criteria judge), `loop/` (the
  proposer), `shared/` (the process seam, `awf-lab.json`, `compare/`), `help/`.
  `packages/lab/AGENTS.md` lists the files allowed I/O.
- Datasets outside the lab: `examples/refund-desk/evals/`; the mail project's `evals/`
  (`mini-workflows`, branch `evals`); autoresearch's `evals/air-1/`; workday-web's `evals/builds`,
  now in airkit's `web-cli/workday` (task 5's evidence); x-cli's `evals/builds` (its own
  repository: twelve cases, a tar per starting state, each case's known answer, `capture.ts`).

## Design

How tasks 9 to 13 were designed; built since, and the reference gives the rules as they run.

### Task 9: parameters, reuse, labels, rates, `compare`

**Parameters and columns** (Q13). `--param k=v` sets a parameter for the run; `--vary k=a,b`,
repeatable, runs every combination. A column is then a folder of code plus a set of parameters,
labelled by its values; `--against` and `--vary` are two ways to add columns. `env.ts` reads them
as `trial.params` (from `AWF_LAB_PARAMS`) and turns them into argv or picks a module; graders get them
too. The **reference column** is your checkout with `--param` and each `--vary`'s first value:
`--failed`, history, the exit code and `compare` read against it.

**One store per project, and records** (Q12). The store becomes `~/.awf/lab/{name}-{id}/`, found
by the repository's first commit, so every worktree and loop copy shares it. With `records` set
in `awf-lab.json`, run, trial, score and label records, with each trial's built case and
`kept/` files, go to that folder inside `evals/`, to be committed, so a fresh clone can reuse and
grade again; the workflows' own run records (the agents' logs) stay in the store, since a
grader's can hold a key. Run
ids become unique across machines. The records folder is kept from agents as `evals/` is.

**Reuse** (Q11). A stored trial is reused, within `reuseDays` (14), when what shaped it is
unchanged: the code (a digest of what git would hold, less records and each dataset's
cases, keys and grading code), the parameters, the case's input, `env.ts`, the trial settings in
`dataset.json`, and the `awf` and lab versions. A key or grader change grades again and runs
nothing. Never an errored or leaked trial. Asking for more trials runs only the difference;
`--fresh` runs new ones. The plan and report count reused trials.

**The person's labels** (added 2026-11-17). A grade is only as good as its agreement with the
person, and that drifts as criteria, prompts and models change, so it is measured on every run.

- **`awf-lab label {run id} (--good | --needs-work "{note}" | --clear)`**: the person's verdict
  on one trial, found by its workflow run's id as `capture` finds it (`report --case` prints each
  trial's). It appends to the dataset's labels file (its workflow run id, the mark, the note, when); the newest
  label of a trial wins. The person runs it, or tells a coding agent what was wrong and it runs
  it. `capture` of a trial labels it. A queue that walks through unlabeled trials, or a web
  interface, comes later on the same record (see "Toward the best toolset").
- **Agreement**: of trials marked good, how many the lab passed; of those marked needs-work, how
  many it failed, given apart (a lab that passes everything agrees with a mostly good set). The
  same per deciding grader, the judge by agent and version. Each disagreement is listed with its
  note.
- The judge's "not checked against a person" mark clears at 10 labeled trials of the dataset that
  the current judge graded, at least 3 of them needs-work (a judge that passes everything can't
  clear it on good ones alone); the report then gives its two agreements instead. It replaces
  the fixed `JUDGE_CHECKED`. Task 1's hand-judging becomes labels on the mail dataset.
- A label is on the trial, not on each criterion; the note says why.

**Tags and rates.** A key may list `tags`, plain words in no grader's key digest; the report gives
a line per tag, and `--tags a,b` picks cases on `run` and `score`. Each column's cases passed come
with a 95% interval (Wilson; cases are the independent units); with several trials, the mean of
each case's pass fraction with an interval from the spread across cases, never from trials pooled
as if independent; and at k trials, **pass^k** (every trial passed: what a workflow that must work
every time is judged on) and **pass@k** (at least one). Between a column and the reference, the
report gives the difference on the same cases, with its own interval from the per-case
differences: two columns' intervals can overlap while the paired difference is clear. Whether
a difference is shown is a sign test on the cases that changed, since an interval from a few
cases' spread says too much; which is better is `compare`'s.

**`compare`** (Q14). A dataset says what "better" means by exporting `compare` from `graders.ts`:
`better.paired({ primary, guards?, tiebreak? })`, the review loop's sequential paired rule, which
stops as soon as it can tell; `better.mean(fn, { onFailure? })`; or its own `defineComparison`.
Per trial it gets `passed`, the graders' numbers, cost and time; a trial with no numbers scores
what `onFailure` says, so a failed review can count 0 recall. It gives each column a verdict
against the reference column, a reason and `stop`, which only a loop's try obeys. It runs in the
helper process.

**Also**: `run --budget`, `--dry-run`, `--json`; `report --md` for pasting.

**Judges compared**, last (the person chose, 2026-11-18). `awf-lab score --judge {harness}/{model}
[--voters n]` grades the kept trials' criteria with another judge too; its grades are kept with
its agent and voters, marked `beside`, and only `judgeAgent`'s decide. The report compares the
judges on the same trials, by agreement with labels and by cost. `judgeAgent` may give `voters`.

### Task 10: the `"lab"` box

`"sandbox": { "lab": "srt" }` or `{ "lab": "docker", "image": … }` runs the whole trial (`awf
run`, `env.ts`, the workflow and its agents) in one box, with the workflow's own sandboxes set
aside (Q10). Inside: the case and scratch folders and the code as the digest lists it plus
`node_modules`; never `.git`, a key, the records, the store, the home folder or `hide`'s paths. It
reaches `agentReach`, the model domains, `realHosts` and the engine's hosts; `"network": "any"`
for a reviewer that needs the web. Made by the provider's own command-line tool, as the review
lab's `docker run` is. The plan checks whether `awf run` works inside srt, else Docker first, and
whether parallel trials become safe. An engine change stops and goes to the person.

### Task 11: the review datasets on cases

autoresearch's fixtures convert into cases: the history written once as a shared bundle cut at
the common ancestor of every case's base, each case a thin bundle; the review `env.ts` restores
the checkout under `"lab"`; the ported grader (`match.ts`) labels each finding as a part, with
recall and precision as numbers; holdouts in `dataset.json`, which `run`, `score` and `report`
leave out; air-1's `compare`. The marker search may need limiting to commits beyond the shared
bundle (M6).

### Task 12: the loop

`awf-lab loop {name}` on any dataset under `"lab"` with a `compare`: a proposer, in the box,
writes a copy of the incumbent kept in the store; code checks nothing under `evals/` changed and
no key text was copied; the try runs case by case against the incumbent, in a seeded order,
until `compare` stops it; it is kept only when better. A spend cap (`--budget`, required), a stall
stop, resume by name, waiting while a plan window it draws on is nearly used
(`--allowance`), and `--final` checks the winner once on the holdout. The incumbent comes
back as a patch. A refund-desk dataset with room to improve proves it before air-1.

### Task 13: one kind

`review/` is deleted; `collect` and `draft-key` become autoresearch's scripts writing cases; each
retired command and flag is refused with what replaced it; the records, `grade.json` and
`awf-lab.json` become `/1`.

### Where building changed the design

The reference describes what is built; these are the places it differs from what was first
proposed, and why.

- **`observe`'s `result` is typed `Result`, not `Result | null`**: TypeScript can't pick a union
  member by whether an async `setup` returns `until`. Under `until` the author annotates it.
- **`defineEnv` takes no type argument and requires `agentswf/workflow` at run time**: an import
  made a project's `tsc` mix the lab's copy of `agentswf` with its own.
- **The engine's `--timeout` sends no signal**, so `defineEnv` times every phase itself and
  handles SIGTERM and `exit` for teardown (M4).
- **The lab needs `agentswf` 0.1.1 or later** in each folder, checked before the first trial.
- **A trial record holds no outcome**: it is computed from the record and the newest grades, so
  `score` never leaves it stale. History recomputes earlier verdicts with the current bars.
- **Graders declare a version** instead of being identified by a code digest, which would miss
  edits to what `graders.ts` imports.
- **Who decides is computed, not stored**: from the current `dataset.json` and key, so putting a
  grader back makes its grades decide again without grading.
- **The judge's key digest is its criteria alone**, its grade folder holds no `expect` or `key/`,
  and a grade records the judge's agent, so a new agent judges everything again. A timed-out voter
  errors the grade rather than leaving a lasting `undecided`.
- **An unreadable old record leaves its run out of history**, named by `runs` and counted in the
  report, instead of stopping every command (found live on the mail project's store).
- **An `--against` folder must have its own install**: one inside your checkout without it would
  have run your code under its name.
- **The plan's estimate counts grading**, which can dwarf the workflow's cost.
- **Given stages are not timed** in time per stage; only stages that ran.
- **`capture`**: a real run's outcome is its last attempt's; prose facts over 60 characters are
  drafted commented; each case is built whole and moved into place.

### What may change, and what may not

- **Costly to change**: the names that pair kept results (a case's and a dataset's folder name, a
  grader's name, a criterion's text), the dataset layout and its reserved names, the exit codes,
  and the files people write (`key.md`, `dataset.json`, `awf-lab.json`). `awf-lab.json` is `/1`
  since task 13, with no converter: a `/0` one is refused, named. The next incompatible change to
  `key.md` or `dataset.json` makes it `/1`.
- **Records** (run, trial, score, grade, label, the loop's) and `awf-lab.json` are `/1` since task 13;
  a `/0` one is refused or left out by name, with no converter (beta).
- **Unstable**: the code shapes people write against (`defineEnv`, `trial`, a grader's result,
  `compare`).

## Toward the best toolset

What this story leaves for later, in the order it would pay off:

- **Error analysis on labels**: needs-work notes grouped into failure modes, which become tags and
  new cases. Today the notes are listed; grouping them is a workflow's job.
- **Cases made by agents**: a workflow that drafts variations of a case along named dimensions and
  writes draft keys for the person to finish. The lab provides `case new` and drafts; generating
  is a workflow, not a lab feature.
- **A shadow run**: another folder's workflow run beside the real one on each real input, the
  differences becoming cases. Builds on `capture`.
- **Labels per criterion**, if trial labels show the judge disagreeing in ways a note can't
  localize.
- **Faking agents' own commands** through an engine route into the sandbox (Q9).
- **A provider's stop told apart from the workflow's failure** (M3): needs a `cause` on the
  engine's attempt record, its own story; task 14 reads it once it exists.
- **A labeling queue and a web interface**: `awf-lab label` with no run id walking through
  unlabeled trials, the case's input beside the result and the lab's verdict shown after the
  person's (blind); later a web interface over the store. Both write the label record `label`
  writes, and read `--json`.

## Decisions

Settled by the owner, newest first:

- **Builds move to x-cli** (2026-11-28). workday-web, now airkit's `web-cli/workday`, is
  customized past the template: it builds in a worktree of a larger repository and commits only
  its folder, and its tenant's quirks fill its ops. A dataset there tests that port as much as
  web-to-cli's build. x-cli is the template at its repository's top, with fourteen real builds in
  its ledger. Task 5's rounds, workday-web's dataset and its findings stay as the evidence they are.
- **The lab's lock is the store's** (2026-11-28): one `run`, `score`, `capture` or answer check at
  a time on a project's store, not on the machine. Machine-wide, an air-1 run in autoresearch held
  up a capture of a workday build for hours, though the two share nothing. The lock keeps a
  dataset's grade folders, which hold keys, from agents of its other runs, and those share its
  store; another project's agents gain nothing from them.
- **History is by case name** (2026-11-28): editing a case's files doesn't clear its history,
  renaming it does. Counting only trials of the case as it is now needs the case's digest in the
  trial record, which keeps only the reuse key; a stale `✗` after a fix is rare and reads as what
  it is.
- **Q17, what the reuse key covers** (2026-11-28; the owner left it to the session, which asked a
  Fable subagent): `awf-lab.json`'s `reuseIgnore` lists paths that shape no trial (`["docs/"]`);
  the code digest leaves them out and the lab's box hides them, so under the box a wrong entry
  fails a trial instead of reusing a stale one. Under `"sandbox": "workflow"` it is the person's
  claim, unchecked. Refused for `evals/` or a path around it, where `env.ts` lives. Rejected: the
  module graph (a trial reads files nothing imports, such as prompts, and the box lets it read the
  whole code folder); leaving `*.md` out by default (prompts are often Markdown); leaving it as it
  was (a round's notes discarded every kept trial). Not addressed: a change to one variant's file
  reruns every column, since every column's code holds it; `--against` compares that.

- **Task 17's design** (2026-11-27; the session's calls, left for the person's review): a case's
  known answer is `key/answer/`, under `key/` so it is never built into a case and the box hides
  it, yet left out of the leak search's file needles, the graders' `key/` and their key digest.
  `setup` returns `answer(known)`, which applies it in place of the workflow, never loaded. It is
  checked by `run --answer` and by the loop before each command's first step (a new loop's before
  anything of it is written), never by `run` itself, and graded by the free graders only (`expect`
  and the code graders): no judge, no grader workflow, no budget, nothing toward a loop's cap.
  `run --answer` exits as `run` does (3 when none has an answer), and its run stays in the store,
  never in the records; a bare `score` skips it, a named one grades it. The start's spread is advisory, not a stop, and never sets
  `--trials`: it warns when `compare` tells the start from itself, feeds `unsteady` to the
  proposer and annotates each try's reason. No `run --spread`: the loop alone measures it.

- **Task 15's run facts** (2026-11-27, as the review left them): the lab reads them from the
  run's logs after the trial, not `observe`, which runs before the run's record is final. They are
  kept in the trial record's own `runFacts`, under `_` names, and only `expect` reads them:
  `_turns` (every turn), `_turns_{outcome}` (each outcome, 0 included, `-` as `_`) and
  `_turns_by_{agent}` (the turns the workflow started, no message's; by name over every call path
  and attempt; 0 for an agent opened that took none). Counts only, no times. A nudge is part of its
  turn. A key's `_` name must be one of these, checked when it is read; `observe` may return none.
  `expect` gives a number fact a bound, a map `{ min, max }`, and a string is always exact. The
  report's case view and the proposer's feedback show them, the feedback with `ms` and `stageMs`.

- **Task 14's design** (2026-11-27, as the review left it): a harness's stop is errored by the
  harness, not failed: when the run's last settled turn ended `blocked` or `failed` and then the
  workflow's body failed or the workflow stopped itself (`wf.stop`); never on the body's timeout
  or an `error` fact (a `timed-out` or `unanswered` turn stays the workflow's; a login lost on that
  turn is the provider's when the workflow's ending quotes the turn's reason; a graded failure
  stays failed, which task 15's `expect` on turns can check), exit 5, never retried, left out of
  `compare`. Preconditions are `await trial.require(what, check)` in `setup`, errored by the dataset
  as `precondition` before the workflow runs; two cases in a row failing one stop the run
  (`stopped: "precondition"`, exit 3 over a 5 only when every broken trial failed one), and a loop
  whose run stops so ends undecided and resumes; a try whose incumbent has no trial the
  workflow's runs no proposer.
  The proposer sees only trials whose outcome is the workflow's; errored and leaked ones are
  listed for a person.

- **Live spend for tasks 11 and 12** (2026-11-18): $25 each, every run given `--budget`.
- **Judges compared beside the one that decides** (2026-11-18): `score --judge` keeps another
  judge's grades with its agent and voters, marked `beside`; only `judgeAgent` decides. Rejected:
  a grader per judge (its identity in names records pair by) and columns of grading (mixes what
  ran with what graded).
- **Labels by command for now** (2026-11-18): `awf-lab label`, a record per label; a queue or web
  interface later on the same record. `labels.md` dropped: it needed syncing and couldn't be blind.
- **Labels, rates with intervals, tags** (2026-11-17), after a review of the design against eval
  practice; labels are given with `awf-lab label` for now, a queue or web interface
  later on the same record. Then the judge becomes a parameter, compared on agreement and cost.
- **Reviews and the loop move onto cases on this branch** (2026-11-16): building them beside the
  design shows what it gets wrong while it can change.
- **Q10, one outer box, `"lab"`**: the whole trial in one sandbox from any provider, keys outside
  it, the workflow's own sandboxes set aside inside (srt doesn't nest on macOS). Building it took a
  small engine change, which the person chose: `awf run --boxed` (task 10's notes).
- **Q11, trials reused when unchanged**, within a window, keyed on separate digests so a key edit
  runs nothing.
- **Q12, one store per project, records committable**.
- **Q13, settings are plain parameters**: `--param`, `--vary`, `trial.params`; no named concept.
  autoresearch's variants become parameter values.
- **Q14, "better" is code, with presets**: `compare` in `graders.ts`; without it, columns and no
  verdict.
- **The review kind's stored runs are not converted** (2026-11-16).
- **The unit of change is a folder of code** (2026-11-14), amended: a setting the workflow reads
  as a parameter is compared in one folder.
- **A case's world is set up in code, as a unit test's is** (2026-11-15), with `bun:test` mocks;
  the workflow runs as it ships.
- **Given stages and `until` through the lab's `wf`** (Q8), no engine change.
- **Agents' own commands are checked, not faked** (Q9).
- **HTTP faked by the lab's own `fetch`, no msw** (2026-11-15).
- **The judge reads the facts**; **criteria are two lists of sentences** (2026-11-15).
- **Graders are pluggable**, code or workflow, the built-in ones graders like any other; each
  declares a version (2026-11-16).
- **Run and score first; compare second** (2026-11-14).

Settled in the design: both sides of a comparison run in one run (paired); keys live beside their
cases with a marker; grade the result, not the path; only the workflow's own errors fail a case;
a mixed result is flaky; the judge decides by majority; mocks are strict and a refusal is the
dataset's to fix; one process per trial; facts, not assertions.

Rejected: comparing against a kept run of `main` (a picker, drift); fakes passed as arguments, or
a variant file per setting (reaches nothing an agent does); network fakes for agents' commands
(a sandbox starts from nothing); record and replay (agents don't repeat requests); agent-env's
gateway and MCP fakes; `--to-stage` in the engine (a new ending for what the lab's `wf` does);
`observe` asserting (stops at the first failure); every trial must pass (most runs fail); all
voters must agree (most runs unclear); the lab making checkouts; dataset code in the lab's own
process; one digest of "the code" for reuse; one table per dataset (poor for a long email);
statistical thresholds for "came out differently" at a few trials (the list is for reading; task
9's intervals and `compare` say how sure).

Left as built, after the review rounds, until use says otherwise: `run` and `score` without a
terminal start without asking; the `/1` loop records keep `spend` and a trial's `runId`; the
lab's I/O files stay an exemption list; `AWF_CONTROL_ROOT` stays documented; `whole-set` keeps
its current scope.

## Tasks at a glance

- [x] 0. The mail triage's evals written against this design
- [ ] 1. By hand: whether a judge agrees with the person (the person's; after task 9, as labels)
- [x] 2. The mail triage runs on cases, graded by `expect`, with a verdict and an exit code
- [ ] 3. Criteria are judged: built; its check against the person waits on task 1
- [x] 4. The same cases on code in another folder
- [x] 5. web-to-cli's build runs on cases: workday-web's `evals/builds`, ten replayed requests, three rounds
- [ ] 6. A past run becomes a case: built; live on the mail triage (2026-11-28), open on a build (x-cli's)
- [x] 7. What reviews and the loop need, set against the design
- [x] 8. Grader workflows and `score`
- [x] 9. Parameters, reuse, labels, rates and `compare` (the live labels are the person's)
- [x] 10. The `"lab"` box (srt; Docker later)
- [x] 11. The review datasets on cases
- [x] 12. The loop, for any dataset
- [x] 13. One kind: the review kind retired, records at `/1`
- [x] 14. Why a trial didn't pass: the case's, the environment's, the harness's or the workflow's
- [x] 15. Facts from the run's own record: turns, their outcomes, rounds
- [x] 16. Trials at once
- [x] 17. A case checked on a known answer, and the start's own spread, before a round
- [ ] 18. The loop on a workflow that drives a signed-in browser (x-cli's build): a resume taking its flags from `loop.json` is done; the browser waits on Q16
- [x] 19. The loop says before its first try when no try could be kept
- [x] 20. The lab is installable: `@agentswf/lab` is released with `agentswf`
- [x] 21. Leftovers from the review kind and the older lab removed; `awf-lab`'s help in text files the site includes
- [x] 22. Eval folders and data folders: `trial.ts`, `grading.ts`, `evals/awf-lab.config.ts`, `evals/awf-lab.local.json`, and `awf-lab config`
- [x] 23. Explicit versions on the trial and every grader, and reuse by version
- [x] 24. A trial ends in a record: `stubStages`, `stopAfterStage`, `evidence`, named mocks, and `facts` in `grading.ts`
- [x] 25. Known good records: `key/good/`, `case pin`, `case capture --good`, and `case check` without `setup`
- [x] 26. Graders as one ordered list, with `sentences` in place of the judge, and `manual` graders
- [x] 27. `sandbox` as one object, `by` defaulting to `"lab"`; `limits` by phase
- [x] 28. The command grammar: noun and verb, shared flags, the plan, the store's lock, exit codes, help
- [x] 29. Loops defined by their entry: `dataset`, `brief`, `edit` with `allow` and `deny`
- [x] 30. Every dataset moved to the new files, but the mail triage's, which waits for the released lab
- [x] 31. The site, the help and the changelog for the new design

Order from here: 6's check on a fresh x-cli build; 18's browser half once Q16 is decided; task 1 waits on the person; 3's last check follows 1 (the judge on its
held-out third).

## Open questions

- **Q16. How a boxed loop reaches a signed-in browser (task 18).** Found: srt 0.0.80 has no
  `mach-register` and no custom-profile option, so Chromium starts in no srt box; srt does allow
  unix sockets (`allowUnixSockets`; awf's `--in` spec takes `sockets`, the lab's `BoxSpec` never
  sets it). x-cli, like workday-web, already drives a host Chromium over one unix socket
  (`core/browser-server.ts`, `XCLI_BROWSER=ws+unix://…`). It has no test tenant: it signs in as
  the person, from their saved session (`.state/contexts/me/auth.json`), which the box hides; its
  ops are reads. Rejected: the trial's host side (the workflow's process and its browser) outside
  srt, its agents inside, since in a loop the workflow's process runs proposer-written code, which
  would run unboxed and could read any key. Two ways remain:
  1. **The trial in srt, only a browser outside**, started by the lab from your checkout
     (`dataset.json` `outside: { browser: { run: [...], ready: "ready" } }`, its script under
     `evals/`, on a socket the box may reach, `agentReach.sockets: true`); `give: [...]` copies
     named files, the session, into the box. No engine, contract or sandbox change, but `outside`
     and `give` are new fields in a file people write. The browser is a door: boxed code driving
     it can `goto("file://…key.md")` or download to host paths, and can `goto` any URL, so the
     session can leave the machine. It needs the browser kept from your files (in a container
     with no mounts, say) and its reach limited to the site, or that egress accepted.
  2. **The trial in Docker**, the box's second provider (not built). A Linux container needs no
     Mach port, so Chromium starts inside the box with the trial, behind the box's own network
     rules and with no new door to your files; only the session is given in. Costs: Docker
     becomes a dependency of a build's loop, the template's browser server and Playwright's
     Chromium must run in a Linux image, and a container's browser looks unlike the person's Mac
     to the site's bot detection.

  Either way, to decide: whether the person's own X session may be given into a box that runs
  proposer-written code; and a browser per trial (separate cookies, a start each) or per run
  (cheaper, state carried between trials and columns). Also: boxed trials run agents headless,
  unlike production, and a whole build still costs more than most caps without `until` or given
  stages.

Answered: Q1–Q9 in the design, Q10–Q14 and Q17 under Decisions; Q15 (task 5's site, cases and
spend): workday-web's sandbox tenant, which is safe to write to, its replay's requests, and a $150
cap for the replay and the lab together.

## To measure

- **M7.** How far one version's outcome moves between rounds on a build: jobs-find passed in 75m
  in the baseline and stopped in 6m in try 1's baseline column, unchanged. Task 17 built the
  measure, each loop's `spread.json`; a build's loop hasn't run it yet.

M1 was answered by task 5's rounds: the build ran to its merge under the lab's run id in every
round, with no sign that it minds.

M6 was answered in task 11: `git grep` over each of a 13,700-commit history's commits took 182 s
a search; reading every object once takes under a second, and also finds a commit no ref reaches.
The search never needs to skip the shared history.

M2–M5 were answered in task 2: the grader interface carries the review scorer (with parts,
labels, votes and `notApplies`); a provider's stop can't be told from the run's records except a
missing login (M3, an engine story); the lab's `wf` runs another workflow's body, agents and
sandboxes included, and times its own phases since the engine's timeout sends no signal; the
folder's own bin runs a trial with the preload and no hand-over.

## Task execution rule

One task at a time, in the order above. Each goes through plan, implement, review (two
subagents: architecture and scope; correctness and proof), resolve, verify; its notes go
in its commits, and what changes the design under Design or Decisions. Tasks 1 and 20 wait on the
person and don't block the rest.

## Task details

Done tasks are in the commits; only what is open, and the evidence behind 14 to 21, is listed.

### 22 to 31: the lab's files and commands

[[lab-config]] (draft 8, `docs/design/lab-config.md`) is the target, designed as if nothing
existed yet; it settles R8. Beta, so each task replaces what it changes, with no shim or
converter, and the datasets move in task 30. Until then the branch's datasets may not run; the
lab's own tests move with each task. Each task's done-when is its section of the design, built,
tested on scripted agents, and the reference's matching section rewritten in task 31.

- **22. The files.** `defineTrial` in `trial.ts` and `defineGrading` in `grading.ts` replace
  `env.ts` and `graders.ts`; `defineLab` in `evals/awf-lab.config.ts` and the git-ignored
  `evals/awf-lab.local.json` replace `awf-lab.json` and `dataset.json`. A folder in `evals/` with
  a `trial.ts` is an eval folder, and with `cases/` a dataset; other datasets are entries naming
  an eval folder and a data folder; a local entry adds to a config entry field by field. The
  local file is refused unless `git check-ignore` passes. Holdout, tags, `pass` and `draft` move
  into `key.md`. `awf-lab config` checks every file and shows where each value came from.

  Built: the lab reads the TypeScript files in its grade helper, which runs nothing they define,
  and checks what comes back against their schemas. Until 24 and 27, `trial.ts` holds today's
  `sandbox`, `agentReach`, `timeout`, `setupTimeout`, `realHosts` and `keep`; `grading.ts`'s
  `graders` take today's `readsFacts` and run in today's order, with `sentences` for the judge
  and `manual` for `onDemand`. A record folder is `{records}/{first commit}`, since a clone's
  folder name differs. Until 23, `ignore` stays out of the code digest, as `reuseIgnore` was.
  `--config` names `evals/` or a file in it, until 28's `-C`.
- **23. Versions.** `version` is required semver on `defineTrial` and on every grader, matched
  on major, minor and pre-release tag. A trial is reused by its version, the `agentswf` and lab
  versions, the resolved settings and the case's input by content; no code digest. Two columns
  with the same version and settings are refused; a loop versions by its own ids.

  Built: a loop's id is `loop {name} {started}`, and a try's adds `try {n}`, so a loop started
  again shares nothing. The settings in the key are the reference's `trial.ts`'s, which every
  column runs under today; an `--against` column's own file gives only its version. Records stay
  `/1`, changed in place: `version` replaces a folder's `env`, and a kept store's older runs are
  left out as unreadable. Until 26, a grade's settings are the `sentences` agent alone, and
  `score --judge` takes the `sentences` version. The lab's own version is its `package.json`'s,
  `0.0.0` while it is unreleased, so a lab change reruns nothing without `--fresh` until it is.
- **24. The record.** `setup` returns `argv`, `stubStages`, `stopAfterStage` and `evidence`; the
  record gains `stubbedStages`, `calls` (by the mock's name), `requests` and `evidence`'s `files`
  and `values`. `facts(record)` in `grading.ts` replaces `observe`, so `score` reads facts again
  without a trial, and a kept agent grade is reused only while its facts are the same. A stage
  named but never entered errors the trial and stops the run. `trial.mock` takes a name first.

  Built: the trial record is the stored trial's `result`, `stages`, `stubbedStages`,
  `stoppedAfter`, `calls`, `requests`, `values` and `files`, changed in place at `/1` (`facts`,
  `given`, `until`, `neverReached` and `kept` go, so a kept store's older runs are left out as
  unreadable). `trial.fake`'s calls are kept too, under its `name` (`fake`, `fake2` unless given),
  and a name is refused twice across mocks and fakes. `evidence`'s `files` are matched as `keep`'s
  were, globs included, and the folder stays `kept/`. Facts are kept on each score record, the ones
  that grading read; a `facts` or `expect` that can't start grading errors the trial from its
  score, never its record, so `score` grades it again once `grading.ts` is fixed, and a `run`
  reuses it. A grade's key gains `given`, the digest of its settings and, for a grader given the
  facts, the facts (`expect`: the facts and run facts); the criteria judge's settings are its
  agent and the lab's `JUDGE_VERSION`. A draft's facts are read and kept for `capture`, with no
  grade. The `error` fact that failed a trial as the workflow's is gone: a key's `expect` checks
  one. A body that times out still runs `evidence`. `answer` returns `{ result?, stages? }`, read
  by `facts`; under `stopAfterStage` its record keeps no result. A stage stop in a loop ends it,
  exit 5.
- **25. Known good records.** `key/good/record.json` replaces `key/answer/` and `answer`.
  `case pin {trial id}` keeps a trial's record there and labels it good; `case capture --good`
  does the same for a new case; `case check` and the loop's check grade them with `facts`,
  `expect` and the code graders, running no `setup`.

  Built: `key/good/record.json` is checked against `schema/case-good-record.schema.json`, the
  trial record's parts each optional, and graded as a trial's record is: `facts` in one helper for
  every case, then `expect` without the key's run facts, then the graders that are neither grader
  workflows nor `manual`. A grader not given the facts (`readsFacts: false`, task 26's `reads:
  "trial"`) is left out, and said so, when no file is saved beside the record; the files beside it
  are the grader's `kept`, the case built from its `input/` its `case.dir`. A record that fails,
  errors or is undecided fails its case. `case check` takes `--dataset`, `--cases` and `--tags`,
  prints a line per case that failed or has a record and one closing line, and exits 1 or 0; a key
  that doesn't read fails its own case, never the command. `capture` is `case capture` now: `case`
  dispatches its verbs, and its help's synopses are picked by verb. `case pin` refuses a trial
  that errored, leaked, threw, stopped itself or kept no record, and a saved file named
  `record.json`; `case capture --good` refuses the same, since its record becomes the new case's.
  The loop checks the tuning cases' records on every start and resume, and `loop --final` the
  held-out cases' once a try is kept, refused (2) while one fails. `run --answer`, `setup`'s
  `answer`, the answer runs and trials in the store, and the `answer` phase and its error codes are
  gone; a case with `key/answer/` is refused by every command that reads it, saying what replaced
  it, and `setup` returning `answer` errors the trial the same way. refund-desk's `tricky` keeps
  its twelve known answers as hand-written records, `{ stoppedAfter, stages: { decide } }`.
- **26. Graders.** `graders` is one list, run in order after `expect`, stopping at the first that
  fails. `sentences` is the judge as a grader with a version; a key's `must` needs one. `manual`
  graders run only under `score --grader`, and replace `score --judge` and `--voters`.

  Built: after `expect`, the graders run in `grading.ts`'s order, and once `expect` or a deciding
  grader fails the trial every one after it is kept as skipped, code graders too; `score` grades a
  skipped one again once nothing before it fails, and prices an agent grader after one it grades
  again as "if the graders before it now pass". The old split, code graders first and agents
  after, is gone. `reads` is required on `defineGrader` and `workflowGrader`: `"facts"` is given
  the case, the facts and the params alone, `"trial"` also the result, the stages' values, the
  scratch folder and the saved files; every grader is given the facts, so its grade is kept
  against them whatever it reads. `sentences` always reads the trial, its voters seeing the
  result and saved files as before, and takes no `reads`; it takes `manual`. Its grades are under
  its own name (`sentences` unless given one), not `criteria`, which is no longer reserved; a
  second `sentences` named `sentences` is refused, asking for its own name, and several deciding
  ones may be listed. A key with `must` or `must-not` needs a `sentences` that isn't manual:
  `case check` fails its case and `run` refuses (2). A manual grader decides nothing, so it
  stops none after it, and adding one makes no grade stale; `score --grader {name}` grades any
  grader alone, a manual one included. `score --judge`, `--voters`, the beside entries (`beside`
  goes from the score record, changed in place at `/1`) and the `criteria` name go. The report's
  agreement with the labels is per grader, deciding or manual, each with its grading cost from
  any grade with an estimate (grader workflows and `sentences`), a manual one marked `, manual`;
  `manual: {name} on {n} trials · grading … · differs from the deciding verdict on {n}` replaces
  the beside line, a manual `sentences` set against the deciding judge, another against the
  trial's verdict. The judge's lines and its "checked" mark follow the first deciding
  `sentences`. Consequence: numbers from a grader listed after `expect` are no longer pooled on
  trials `expect` failed.
- **27. The sandbox.** `sandbox: { by, provider, network }`, `by` defaulting to `"lab"`, replaces
  today's separate fields; `limits: { setup, run, after }` replaces the timeouts. Defaults stay as
  today's values.

  Built: `sandbox` and `network` may be left out: the lab's box, srt, everything closed.
  `network.agents` is `agentReach.network`, `network.code` is `realHosts`, and `network.sockets` is
  a list of host socket paths, as the design writes it and awf's own spec takes it, in place of
  `agentReach.sockets: true`: the reach check refuses a sandbox's socket that isn't listed or in a
  listed folder, and the box is given the listed ones. `provider` with `by: "workflow"` shapes
  nothing and is left out of the resolved sandbox. `limits.setup` is setup's, `limits.run` the
  workflow's, `limits.after` `evidence`'s and teardown's (a teardown after setup or the body fails
  too); the helper's limit for code graders, `facts`, `compare` and `capture.ts` is `trial.ts`'s
  `limits.after`, never `--limit`'s, and a grader workflow's default timeout `limits.run`. An old
  field (`agentReach`, `timeout`, `setupTimeout`, `realHosts`, a string `sandbox` or `{ lab }`) is
  refused naming what replaced it. `run --limit {phase}={duration}` is repeatable, each phase once,
  and applies to every column. Each column runs under its own `trial.ts`'s sandbox and limits,
  which its reuse key holds, as the design says: the gap 23 left is closed. A loop's columns take
  the reference's, since a try never changes `evals/`. The resolved sandbox and limits are kept on
  each trial record (`agentReach` goes) and each run record's folder, changed in place at `/1`, so
  a kept store's older runs are left out as unreadable; the report's JSON gives each column's, and
  its sandbox line names each column's when they differ. Limits entered the key as written, so
  `60s` and `1m` were different settings, until task 28. `case new`'s stub leaves `sandbox` out.
- **28. The commands.** `case new|capture|pin|check`, `run`, `score`, `report` (with `--loop`),
  `label`, `loop run|final|patch`, `runs`, `config`; `-C {folder}` replaces `--config`; the shared
  flags mean one thing everywhere; `--budget` caps each command; a loop lets go of the store
  between runs of trials; the two exit tables. The help files in `src/help/` follow.

  Built, split with 29: the loop's definition flags (`--program`, `--proposer`, `--trials`,
  `--cases`, `--param`, `--no-spread`, `--dataset`) stay on `loop run` until its entry holds them,
  and `loop run --new` is 29's. `loop {name}`, `loop --final` and `--patch` are `loop run|final|patch
  {name}`; `-C {folder}` (taken anywhere on the line) replaces `--config`, and an old form is
  refused with a one-line hint (`--config`, `--final`, `--patch`, the command `capture`). A
  command's flags are read from its help's synopsis, picked by its verb, `report --loop` by its
  mode, and any other is refused. `--budget` is each command's: `loop.json` keeps no cap and
  `cap.jsonl` is gone, so a loop record from before is unreadable; a loop command counts what its
  records held before it as spent, then caps its own estimates. `loop run` and `loop final`
  require `--budget` but under `--dry-run`, print their plan to stderr and never ask; a misnamed
  stage in a loop exits 3 now, as the loop's table has no 5. Each run a loop makes records the
  loop's id (`{name}-{yyyymmdd-hhmmss}` of its start) on its run record, so `report` and `score`
  without a run take the newest run no loop made, and `runs` lists loops in place of their runs.
  The lock records the command holding it, which a refusal names; a loop takes it per run of
  trials, refused at its command's first while another holds it and waiting at a later one,
  saying so once. `--concurrency` overrides the local file's on `run`, `score` (whose grading now
  runs that many trials at once), `loop run` and `loop final`. `score` takes `--cases`, within the
  run. `--failed` leaves out a known-failing case; an errored case was already picked, as unclear.
  `case check` lists only a failed check and a pass that left a grader out. The reuse key holds
  each limit in milliseconds, so `60s` and `1m` are one setting; records keep them as written.
  `--json`, each format published in `schema/`: `awf.case-report/1` from `run`, `score` (with
  `scored`, what it graded; `awf.case-scored` is gone) and `report`; `awf.case-plan/1` from
  `--dry-run --json` on `run`, `score`, `loop run` and `loop final`; `awf.case-check/1` from `case
  check`; `awf.case-runs/1` from `runs`; `awf.case-config/1` from `config`; and
  `awf.case-loop-report/1` from `report --loop` and from `loop run` and `loop final`, whose line
  goes to stderr then. `label`, `case new|capture|pin` and `loop patch` print no result to format.
- **29. Loops.** A loop's entry in the config or the local file holds its `dataset`, `brief`,
  `edit` (`allow` required, `deny`), proposer, trials, params, cases, tags and spread; the loop's
  flags for these go. `brief.md` replaces `program.md`, and `edit` is checked by code.

  Built: `loops` in `defineLab` and the local file (`schema/local.json`); a local entry adds to the
  config's of its name field by field, `params` by parameter, as datasets do, and once merged a
  loop needs `dataset`, `brief` and `edit.allow`, refused naming the file. A loop's folder is
  `loops/{id}` in the store and the records, its id `{name}-{yyyymmdd-hhmmss}` of its start, so
  `--new` keeps the one before; `run`, `final` and `patch` take the newest of the name, `final`
  and `patch` from its record alone, so they need no entry. `loop.json` keeps what the entry said:
  `dataset`, the brief's digest (the brief beside it as `brief.md`), `edit`, `proposer`, `trials`,
  `params`, `cases`, `tags` and `spread`; a resume refused one that differs (2) names each field,
  the brief as "its brief". `cases` and `tags` pick from the cases not held out, a name not among
  them or tags that pick none refused. `edit`'s and `ignore`'s globs are relative to the
  project, the folder holding `evals/`, not the code folder, and match alike (a glob, or a folder
  it names); a changed file under `evals/`, in a `node_modules`, ignored by the checkout's own
  rules (`git check-ignore --no-index`), outside the project, not in `allow`, or in `deny` refuses the try, as the key's
  marker and copied text did. The proposer reads `bundle/brief.md`, and `rules.json`'s `edit`
  gives both lists, the always-denied ones and the folder in `code/` they are relative to. `config`
  lists loops and checks each (dataset, brief, globs); `config --loop {name}` prints each value
  and its file, the always-denied as `built in`. `--program`, `--proposer` and `--no-spread` are
  refused as gone, and `--dataset`, `--cases`, `--tags`, `--trials` and `--param` on a loop name
  the entry's field. A `loop.json` from before is listed by `runs` as unreadable and skipped by
  every loop command. refund-desk gains `evals/awf-lab.config.ts` with the `desk` loop on
  `tricky`, whose `program.md` is `brief.md`.
- **30. The datasets.** refund-desk's three (`decide`, `tricky`, `refunds`), autoresearch's
  review datasets (the public one in its config, the private ones in each researcher's local
  file), the mail triage's, workday-web's builds and x-cli's builds, each run once on scripted
  agents and once live on its cheapest case. `tricky`'s known answers become known good records
  by `case pin` from passing trials.

  Built (2026-11-29), but for the mail triage, which moves when it takes the released lab (the
  person's call). Each project's move is uncommitted in its own repository, beside work already
  there. No project has a scripted path through `awf-lab run`, so the agent-free checks were
  `config`, `case check`, and refund-desk's and the lab's own scripted tests; autoresearch's `nop`
  variant ran its datasets with no agent. Live, one trial each, all passed: refund-desk's three
  (`tricky` in the box), air-1 and air-open (in the box, $0.08 and $0.11 a trial), workday-web's
  `decline-help` ($0.13) and x-cli's `accounts-search` (613s, $1.22). `tricky`'s known answers
  became hand-written known good records, since no trial could be pinned without a live run;
  x-cli's leave out the op's output, as its repository is public. autoresearch's `air-open` is
  private data too, so both its datasets are local entries, and its config holds only `ignore`.
  Found on the way and fixed: a folder `ignore` names whole is hidden as one path (a large one
  overran the spawn), and the box now hides other cases, grading files and the config. Outside
  the repo, `bunx awf-lab` runs a stale global install where a project has no
  `node_modules/.bin/awf-lab`: task 20's.
- **31. The docs.** `site/reference/awf-lab.md`, `site/guide/evals.md` and
  `site/guide/autoresearch.md` rewritten for the new files and commands; the help text; a
  CHANGELOG line under Unreleased; the design doc's status set to built.

  Built: the reference follows the files (`trial.ts`, the trial record, `grading.ts`, a case,
  the config and local files), then resolving a setting, versions and reuse, the two exit tables,
  the box and the loop's entry, and includes every command's help, `awf-lab.txt` among them. The
  guides include refund-desk's `trial.ts`, `grading.ts`, `key.md`, `brief.md` and its config. The
  help needed no change. CHANGELOG: one Breaking entry lists what replaces what, folding in the
  `Trial` rename, and the lab's Added entries are reworded to the new names. The design gains an
  "As built" list. refund-desk's README had `readsFacts`, `onDemand` and `judgeAgent` left, now
  `reads`, `manual` and `sentences`; `graders/tone.ts`'s comment still says it runs "after the
  code graders".

### 1. Whether a judge agrees with the person

Outcome: a yes or no on whether prose criteria are worth keeping. The person labels trials of the
mail dataset (after task 9's labels), including bad ones made on purpose, so a judge that always
says "met" is caught.

- About ten emails and thirty criteria, three trials each. The bad results come from worktrees
  run with `--against`, each with a prompt changed to break one kind of criterion (as task 4's
  worktree dropped dates): at least fifteen trials with an unmet `must` and fifteen with a
  violated `must-not`, each labeled needs-work with the criterion in its note. A third of the
  emails set aside before any result is seen, the judge's prompt frozen before it is judged.
- **Bars**, at the trial level, on the tuned two thirds: the lab fails at least 80% of the
  needs-work trials of each kind, agrees on at least 85% of labeled trials, and fails at most 5%
  of the good ones; 2–1 splits over 10% rework the prompt. A disagreement is read by hand, to see
  whether the judge failed the trial for the noted criterion. On the held-out third: at most one
  needs-work trial of each kind passed and one good trial failed, agreement within 10 points.
- If the judge misses a bar, criteria leave the story: keys hold `expect` alone.
- The emails are real mail: they stay in the mail project's private repository.

### 3 and 6: what is open

- **3.** Live: on task 1's held-out part, the built judge gives the hand-run judge's verdicts,
  except where voters split.
- **6.** A real run of each workflow becomes a case with one command, and that case runs. Done
  on the mail triage; open on a build.

  **A build.** A build case's `capture.ts` takes the request from the workflow's ledger
  (`.state/requests/{id}.json`, not the run), and the site's code and tests from git at the
  commit the build started from, carried in the case where a hand-written case names a state tar.
  Tried first on workday, 2026-11-28: `capture R-0026 --good` gave `candidate-find`, its key
  finished by hand; its live trial was stopped on the move to x-cli. It showed that `capture` finds
  no run where a workflow keeps its own awf home (`.state`), so the run had to be copied into
  `.awf/runs`, and that a project needs the lab linked by hand (task 20). x-cli's `evals/builds`
  has the same `capture.ts`, but x-cli's past builds are in awf's records from before 0.1.1, which
  the lab doesn't read. What is left: a fresh x-cli build, made in a throwaway clone so its merge
  doesn't land in the person's repository, captured and run as a trial.

  **The mail triage, live 2026-11-28.** Four past runs, from the machine the triage runs on, were
  copied into the project's `.awf/runs`. The mail dataset gained a `capture.ts`, and one `capture
  {run} --good` each gave five cases: an email it skipped, three teacher posts on Edsby (two in one
  run) and a same-day school event. Run once each on haiku, all five ran end to end, at $0.02 in
  all. They are drafts, so none was graded. Against the past runs' facts, `relevant` and
  `children` matched on all five, and `short` on four: the same-day event, short on its run, was
  not short on the trial. What it showed:
  - **A run keeps no email.** Its record has the verdicts; only the reader's prompt quotes the
    email, its attachments' text, the post and the week's notes. So `capture.ts` parses the
    prompt back, and is tied to its format. An attachment with no text layer was a file in the
    reader's folder, gone with the run, so it can't be captured.
  - **Two emails can share a subject.** Pairing a result's items with readers by subject alone
    gave both the first email. They pair in order now.
  - **A case from a real mailbox holds the person's own details**: their address, their name in
    a greeting, Edsby's per-person ids and login keys in every link, the message ids the notes
    keep. `capture.ts` scrubs those, so what it writes can be committed. It keeps the names the
    workflow's own priorities hold, since a teacher's name is how a post is tied to a child.
  - **The prompt doesn't carry what isn't shown to the reader**: here, who an email was
    delivered to, without which the workflow has nowhere to send a summary. The first run failed
    four of five that way, as the workflow's error. The fault was the capture's.
  - **Those four failures stay in the cases' history** (`history ✗`) after the case's files were
    fixed, though the case's digest changed. Left so: history is by case name (Decisions).

### 14 to 18: what the builds rounds showed a hill-climb lacks

From workday-web's three rounds (its `docs/tuning-results.md`; what is still open of them is in
[[loop-next]]). Of ten misses, three were the case's (a config the checkout's own
test refuses, a flag the build fairly named otherwise, a test name left in the tenant by an earlier
trial), five the harness's ([[self-expiring-harness-prompts]]), one the site's (an outage that
errored eight trials in setup), and one the workflow's. Each read as a failed build until someone
read its screen. A proposer fed those spends tries on what no change to the workflow fixes: try 2's
prompt rule went at a harness fault and didn't stop it. Some of eve.dev's eval toolkit (`t.require`,
assertions on a run's tool calls, `--repeat`, `--max-concurrency`) points the same way.

- **14. Why a trial didn't pass.** Each trial that didn't pass carries a cause: the case's, the
  environment's, the harness's or the workflow's, and the report and the loop's proposer see it.
  Two ways in: a dataset's preconditions, checks `setup` names that must hold before the workflow
  runs (the site answers, the config is one the checkout accepts, a fresh name), one that fails
  making the trial errored by the dataset and stopping it early; and a stop the run's record names
  (a turn ended `blocked` on a harness prompt, a missing login, a provider's error, M3's `cause`)
  told apart from the workflow's own failure. Only the workflow's go to the proposer; the rest are
  listed for a person. A round whose environment fails its precondition twice running pauses
  rather than spend its remaining cases.
- **15. Facts from the run's own record.** `observe` gets the run's events beside its result:
  each turn's outcome and time, the stages' times, how many rounds a loop in the workflow took.
  Then `expect` checks the path where it matters, deterministically: no turn ended `blocked` or
  timed out, at most {n} check rounds. It also tells a proposer why a case was slow, not only
  that it failed. Grading still judges the outcome first; these facts are for the keys that ask.
  (As built: the lab reads the run's record after it; only `expect` sees run facts; see
  Decisions.)
- **16. Trials at once.** A dataset's limit on trials running together, default one: seven build
  cases in two columns ran fourteen trials of 20 to 75 minutes in a row, about seven hours,
  though they share nothing but the site, which allows a few sessions per account. A round then
  takes about its longest case. Reuse, budgets and the lab's lock keep working per trial.
- **17. Before a round: a case checked on a known answer, and the start's spread.** A case may
  name a known-good answer (the op the replay really built, a recorded result) that `observe` and
  the graders run on once, without the workflow: one that fails there is the case's fault, caught
  before a round spends on it (two of the three case faults would have shown). And the loop runs
  the start twice on its tuning cases before its first try, so a try's difference is read against
  the start's own (M7), and that sets the trials a case needs. (As built: the answer is
  `key/answer/`, applied by `setup`'s `answer` under `run --answer` and before a loop; the spread
  is advisory and sets no trials; see Decisions.)
- **18. The loop on a workflow that drives a signed-in browser.** `loop` needs the lab's box, and
  in it no browser starts (srt grants no `mach-register`, and Chromium registers a Mach port
  first), nor does a saved sign-in reach it (the home folder is hidden). How it gets one is Q16.
  Until then such a workflow is climbed by hand with `--against`, as task 5's was. A resumed loop
  also takes its flags from `loop.json` instead of asking for them again (done).

Not taken: faking part of a service with the rest reaching the real one (eve's tool stubs fall
through to the real tool). A call nobody faked reaches live data unnoticed; a case fakes a
service whole, or uses a sandbox meant for writes, as workday-web's tenant is.

### Left open from the reviews

Small, known, and left until use asks for them:

- History is keyed by the checkout's path on this machine; labels are filed by dataset name, so a
  rename orphans them; two machines claiming one run id in the same second read as one run.
- The code digest skips symlinked files and, for an `--against` folder, leaves out paths by your
  checkout's layout; the lab's own share of the reuse key covers `env/` and `format/`, not
  `shared/`.
- pass^k is left out when cases asked different trial counts.
- A reused trial doesn't count toward the precondition streak.
- The answer check runs your checkout's `env.ts`, even on a resumed loop whose start has moved on.
- `capture` looks for real runs in your checkout and the repository's top only, not in a `.awf`
  higher up, nor where a workflow keeps its own awf home (web-to-cli's `.state`).
- A budget stop exits 1 or 5 when the report already exits worse.
- Needing an awf command, since the lab asks awf only through its commands (boundary 5): a check
  before the first trial that the harness logins a run needs are there, and that a `harness/model`
  runtime is one the harness takes. Until then both are refused inside the first trial.
- A trial's scratch folder goes when it ends, so a failed build's code can't be run again to see
  why; only its records stay. Keeping a failed trial's scratch would have answered x-cli's first
  failure at once.
- Grade folders are made in the system's temp folder, which the box doesn't hide: with
  `concurrency` above 1, a trial's agents could read another trial's grade folder and its key.
- Docker as the box's second provider; `agentReach.webSearch` is not enforced in the box;
  `"network": "any"` is neither built nor needed yet.
- The judge line's "labeled 16 of 10" reads as a fraction where it means 16 labels and 10 wanted;
  and `label`'s docs could say a disagreement is worth reading both ways, since a labeler's
  mistake is listed beside the judge's real misses.
- A run's case data is kept as the run started, but each trial runs `trial.ts`, its setup and
  what they import from your checkout as it starts, and a grader workflow too: an edit to them
  during a run reaches its later trials.
- A function in `target.ts` that builds the case folder on the host, outside the box, would be
  the general form of a key's `shared` list. It waits on a need the list doesn't meet, and on
  reuse: trials are reused by the built folder's content, and a folder a function builds, such as
  a restored git checkout, isn't the same bytes twice.

### 19 to 21: found writing the site's pages (2026-11-28)

Writing `/guide/evals`, `/guide/autoresearch` and `/reference/awf-lab` for a reader who is not an
ML engineer showed these.

- **19. No try can be kept on the datasets we have.** `better.paired` calls a column better only
  once it has won `minWon` cases, 6 unless set, and a try can win only a case the start doesn't
  always pass. refund-desk's `tricky` passes 9 of its 10 tuning cases, so no try there can be kept,
  however good; no live loop has kept a try (refund-desk's, air-1's, air16). Built 2026-11-28: a
  comparison may give `room({ reference, planned })`, how many cases a column could still win
  against the start and how many it must; `better.paired` gives it on `passed` (on a number it
  can't know the best). After the start's spread, a loop whose room is short stops before its
  first try, exit 3, saying both counts. Not built: the same warning for a holdout too small for
  `--final` to decide.
- **20. The lab is installable.** `@agentswf/lab` is `private`, 0.0.0, so the site's Install tells
  a reader to clone the repository and `bun link` it; the box and the loop also need an `agentswf`
  with `awf run --in` (story 046), unreleased. To decide before release: ship it inside `agentswf`
  (the `awf-lab` bin, `agentswf/lab` for `defineEnv` and `better`), so one install and one version
  serve both and the folder's `awf` always matches; or publish `@agentswf/lab` on its own, with its
  own version and a peer range on `agentswf`. Then the reference's Install section changes, and
  `examples/` may import it as any author does. Built 2026-11-29, as its own package: the person
  chose `@agentswf/lab`, published by `bun run release` after `agentswf` at the same version, with
  `agentswf` as a peer (`^` the version). The lab refuses an `agentswf` older than its own
  major.minor, so one from before `awf run --in` is told to upgrade, and it runs the `agentswf`
  installed beside it when no folder gives one. Checked from packed tarballs in a fresh project:
  `config`, `case check` and one boxed trial of refund-desk's `tricky`, passed. The same day a
  trial whose workflow threw stopped being reused: a fix shows on the next run, bump or not.
- **21. Leftovers removed.** The `/cases` subpath, kept to tell cases from the review kind that
  task 13 retired, is gone: `@agentswf/lab` and `@agentswf/lab/fetch`, and `src/cases/` is `src/`.
  `retired.ts` and the older lab's named refusals (`/0` workspaces and records, the older lab's
  fields, commands and flags) are gone: a `/0` record still fails its schema and is left out, with
  the schema's message (autoresearch's store still holds 77 of them, all from loops before
  `/1`). `awf-lab`'s help is in `src/help/*.txt`, as `awf`'s is, and the reference includes it.

## Verification

- [x] A dataset runs end to end on scripted agents; two folders side by side; keys never copied,
  a leaked marker caught; `score` grades again on a changed key, version or grader.
- [x] Parameters, reuse, labels, rates and `compare` (task 9).
- [x] Nothing in the `"lab"` box reads a key (task 10).
- [x] Every autoresearch dataset converts and verifies (task 11).
- [x] A loop keeps a better try and never shows a holdout (task 12).
- [x] One kind, records at `/1` (task 13).
- [x] A harness's stop errored by the harness, preconditions and their stop, the proposer fed the
  workflow's trials only (task 14); run facts checked by `expect` (task 15); a known answer checked
  with no agents, and the start's spread before a loop's first try (task 17); a resumed loop
  takes its flags from `loop.json` (task 18's first half). Each by tests on scripted agents.
- [x] `bun test`, `bunx tsc --noEmit`, `bun run scripts/check-boundaries.ts`.

Live, still open: the judge on task 1's held-out part (task 3); a real build captured (task 6;
the mail triage's was checked 2026-11-28). Tasks 14 to 18 ran live on refund-desk's `tricky` (2026-11-28, under "Live
checks"); on a build, x-cli's, once Q16 lets a build loop.

## Readiness

- [x] Outcome and boundaries are concrete.
- [x] Relevant implementation, callers, and tests are mapped.
- [x] Evidence and research support the proposed design.
- [x] Expensive interface, record-format, and stage-gate decisions are settled.
- [x] Tasks are ordered, coherent, and independently verifiable.
- [ ] Open questions are resolved or explicitly moved out of scope (Q16: the person's).

## Live checks

- Mail, `expect` only (task 2): 21 trials, median 9 s and an estimated $0.003 a trial; a known
  miss failed, was settled with the person as a wrong key, and the fixed run passed 7 of 7.
- Mail with the judge (task 3): 21 trials, every case passed, 36 criteria judged, none split;
  grading $3.53 against the trials' $0.06.
- `--against` (task 4): a worktree whose prompt drops dates failed `newsletter` and `trip-form`;
  your checkout passed all three; exit 0.
- refund-desk (tasks 3, 6, 8): a code grader, a tone grader workflow graded again by `score` after
  a minor bump, and a captured trial finished and run (time per stage `decide 6.2s`).
- `--vary` and reuse (task 9): refund-desk's `decide` over `model=claude-haiku-5-5,claude-sonnet-5-5`
  (the workflow gained `--model`): 6 trials, every case passed in both columns, Sonnet an
  estimated $0.03 a trial to Haiku's $0.002; the same command again reused 6 of 6 and ran nothing.
- Judges compared (task 9): the mail dataset, 7 trials, every case passed, the Sonnet judge an
  estimated $1.18 of grading; `score --judge claude/claude-haiku-5-5` judged the 4 trials with
  criteria for $0.08 and differed on none (12 of 12 parts alike). Which is right waits on the
  person's labels.
- The lab's box (task 10): refund-desk's `decide`, its three cases in srt, `awf run --boxed`, the
  workflow's inline srt set aside and its claude agent run inside the box with a fresh home and
  `CLAUDE_CODE_OAUTH_TOKEN`: every case passed.
- air-1 on both labs (task 11): Haiku 5.5 fork-high (`c-haiku55-fork-high`) on air-2119,
  air-2148 and air-2154, two trials each, in the lab's box: 6 trials, none errored or leaked, est.
  $1.39 for the trials and $1.48 for grading. Weighted recall 22/30 (0.73), precision 75/106
  (0.71). The review lab's stored trials of the same variant on those cases: 0.60 and 0.89 under
  its `match-sonnet`; the same stored findings under the case lab's `match`: 18/30 (0.60) and
  65/83 (0.78). Recall agrees on the same findings; precision moves 0.11 between the two
  graders on the same findings, the Sonnet voter's own spread, as far as it moves between the
  labs. The run predates `hide`, so it shows the labs agree, not that nothing leaked.
- The loop on refund-desk (task 12): `tricky` on Haiku 4.5, two trials, a $5 cap, two rounds of
  a Sonnet 5.5 proposer in the lab's box. Each try changed `workflow.ts` alone (an item counts as
  named when a group it belongs to is), ran against the start on all ten tuning cases with the
  start's trials reused, and was discarded as a tie: try 2 won `whole-set` once in two trials,
  one case of ten, which the paired rule can't show. Est. $1.85. Three earlier loops found the
  box's rules the proposer met (its folders under the hidden lab home, its starting folder, zsh's
  here-documents under `/tmp`), each fixed with a test.
- The loop on air-1 (task 12): Haiku 5.5 fork-high on eight tuning cases, one trial each, a $20
  cap. The Sonnet 5.5 proposer, in the box, ran the copy's own awf and changed one file: every
  lens traces a change's callers, writers and siblings before it reports. Against the start:
  weighted recall +0.09 [−0.08, +0.26], won 4, tied 3, lost 1; undecided at eight pairs, which
  the paired rule needs more of, and discarded. Est. $0.11 for the proposer and $9.47 for the
  trials and grading, the incumbent's $4.54 of it. Two earlier rounds found the box's reads of
  an install a copy links to, and the comparison counting no grader; each fixed with a test.
- The loop after the review (tasks 10 to 13): refund-desk's `tricky`, Haiku 4.5, two trials, a $3
  cap, `desk4`. Its first round's proposer could not load awf: the box no longer read awf's
  `examples/`, so not the install a copy under it links; it reads `examples/node_modules` now.
  The second: the proposer changed `workflow.ts`, the try tied the start on all ten cases and was
  discarded; its ledger counted $0.08 for the proposer and $1.10 for the trials, the incumbent's
  reused trials not again. Est. $1.71 for the loop.
- web-to-cli's build on cases (task 5): workday-web's `evals/builds`, seven tuning cases and three
  held out, one trial a column, under the workflow's own sandbox. The baseline passed 4 of 7, est.
  $25.16, the check stage the median 39m of a build. Try 1 (prompts: settle trade-offs, finish a
  revise in time) tied it 4 to 4, est. $21.79 with grading; try 2 (files through file tools, the
  last resort taken) was cut short by the tenant's outage, est. $16.35. Over 39 trials, about 10h:
  the agents' thinking 3.7h, their tool calls 3.8h (the browser 2.2h, 8 s a call), the workflow's
  own verify and checks between turns 2h. Three case faults found and fixed on the way.
- Tasks 14 to 18 (2026-11-28): refund-desk's `tricky` in the lab's box, its cases given known
  answers, a precondition that the ticket names the case's order, and run facts on two keys.
  `run --answer` passed all 12 answers with no agents. Three cases with `_turns_by_desk: 1` and
  `_turns_blocked: 0` passed, their run facts read from boxed runs. The precondition, broken by hand,
  stopped the run after two cases, exit 3. A loop (`live45`, Haiku 4.5, two trials, a $3 cap)
  refused a resume given `--trials 3`, measured the start's spread (`passed +0.05, 1 of 10 cases
  differed (whole-set)`, est. $1.07), reused those trials as try 1's incumbent, and discarded try 1
  as a tie on all ten: the proposer went for `whole-set`, the one unsteady case, with an
  enumerate-then-sum step (est. $0.67). Found and fixed on the way, each with a test:
  - a loop's trials could not read its copy of the code: since `awf run --in`, the box hid the
    store whole, the copy inside it;
  - a link the box hides denies what it leads to: the copy's `node_modules`, the checkout's install;
  - a spread whose trials all errored was recorded as "no difference": now it records nothing and
    stops (exit 3), as a try with no trial of the workflow's does;
  - a key naming run facts failed its known answer (`facts-missing`), so a loop refused to start:
    an answer is graded without them;
  - a loop's plan called its copy "this checkout".
  The review after found a store linked to another disk no longer hidden, nor its copy kept when
  the lab's home is a link: the box now hides both by their real folders.
- x-cli's builds (2026-11-28), after x-cli's core was brought up to web-to-cli a4cb709 (x-cli
  34a5ba2). `evals/builds` (x-cli d769ab0): twelve cases from its ledger's builds, eight new ops and
  four changes, three held out. Each starts from today's core with `x/` and X's own tests from the
  commit before its real build, a tar per state; all twelve start trees pass x-cli's own checks.
  Each case's known answer is the real build's own commit, so task 17's check came free from
  history: `run --answer` passed all twelve against live X, no agents. A trial copies the person's
  saved X session (cookies and user agent, not the browser profile) into its own home; X's ops are
  reads. Two live trials of `account-posts`, Sonnet building, codex checking, under the
  workflow's own sandbox:
  - the first built a good op (two revisions, the checker's last pass clean), est. $1.80 in 28m,
    and failed: the builder's exploring ran out X's rate limit (it waited out a 429 itself), and
    `observe`'s one call came inside the same window, X answering without JSON. The lab blamed the
    workflow. That call also filed a repair in the trial's ledger, which would start more agents.
    Now `observe` runs its check with repairs and the worker off, waits 3m and tries once more on
    X's refusal, and throws if X refuses again, so the trial is errored, measuring nothing;
  - the second passed, est. $3.69 and $0.52 of grading in 36m, the check stage 24m of it.
- Environment: `srt` is installed under Node 22.20.0 only while mise selects Node 24; live runs
  put Node 22's bin first on `PATH`.

## Human review

Presented 2026-11-27, updated 2026-11-28. Everything but the person's items is built, reviewed by
two subagents per task (architecture and scope; correctness and proof) and verified.

- **Decisions the session made, for the person to confirm or reverse** (under Decisions): harness
  stops are errored, not failed, so they never reach a proposer and exit 5; two different cases in
  a row failing a precondition stop a run; run facts are the lab's, read after the run, and only
  `expect` sees them, with a `{ min, max }` bound; a known answer lives in `key/answer/`, checked
  by `run --answer` and before a loop, by free graders only; the start's spread is advice that
  never stops a loop nor sets its trials; `--final` runs under the loop's trials and parameters.
- **Deviations from the task text**: task 15's `observe` does not get the run's events (the record
  is final only after the run); rounds are an agent's turns, since the engine refuses a stage
  entered twice; task 18's first idea (the host side outside srt) is rejected, as it would run
  proposer-written code unboxed (Q16).
- **Risks**: under `"sandbox": "workflow"` nothing catches a workflow copying a known answer; a
  lost login mid-run reads as the provider's only when the workflow's error quotes the turn's
  reason; tasks 14 to 16 and 18 ran live on refund-desk's stage cases only, not on a build (17's
  answer check ran on x-cli's twelve).

### The person's review, first pass (2026-11-28)

Made on main's older copy of this story. R1 to R7 are done and in the reference: `stages` takes
a value or a function; stage names are checked at runtime, not by a source scan; `trial.mockFetch.allow`;
a refused host's message names `realHosts`; a module that only reads `process.env` is imported
after `setup` sets it and passed to `trial.mock`; `judgeAgent.voters`, its default from task 1; a
criterion pairs by its text.

R9 and R10 are settled (2026-11-28):

- **R9. `c.` in `env.ts` was hard to read.** It is `trial` now (`case` is a reserved word), and
  its type `Trial`: `setup` runs once per trial, and the scratch folder, fakes and cleanup are
  that trial's. `http` is `mockFetch`, since it fakes `fetch` only, not Node's `http`; `json` and
  `text` are `readJson` and `readText`, files of the case folder.
- **R10. `mock`'s meaning.** Kept, name and behaviour. It is closer to `jest.mock(path)` with no
  factory, which replaces every export, than to Bun's `mock.module`, which leaves exports a
  partial factory doesn't name real (checked on Bun 1.4.0). What differs is what evals need: a
  function not faked throws instead of returning `undefined` or running for real, it takes the
  imported module so the fakes are typed, and the lab holds the spies for the never-called
  report. The reference now says it in those terms.

- **R8. The settings files** (settled 2026-11-29). `awf-lab.json` beside `dataset.json` read as
  confusing. [[lab-config]] redesigns the files and the commands from scratch, reviewed to
  convergence and settled with the person: eval folders and data folders, code pointing at data,
  private datasets in a git-ignored local file, explicit versions, a trial ending in a record that
  grading reads, known good records, and one command grammar. Tasks 22 to 31 build it.

- [ ] Every task is complete and story-level verification passes (but the person's: 1, 3, 6, Q16, task 20).
- [x] Set the story status to `awaiting-human-review` and present the outcome, decisions, review
  findings and dispositions, verification results, deviations and remaining risks.
- [ ] Record the human's approval or requested changes here.
- [ ] Only after explicit approval, mark the story `done` and update `Stories at a glance`.
