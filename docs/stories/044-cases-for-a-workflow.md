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

2026-11-28, on branch `workflow-cases`, not merged.

| | |
| --- | --- |
| **Built** | cases, `env.ts` with strict mocks and `fetch` routes, given stages and `until`; `run`, `report`, `score`, `capture`, `label`, `case new`, `runs`; `expect`, code graders, grader workflows, the criteria judge; verdicts, history, exit codes; `--against`, `--param` and `--vary`; one store per project, records, reuse, labels, tags and rates, `compare`; the lab's box; the review datasets on cases; the loop; one kind, records at `/1` (tasks 0, 2, 4, 5, 7 to 17, 19, 21). Live on the mail triage, refund-desk, air-1 and workday-web's builds |
| **Next** | the person's review (R8 to R10 under "Human review" to talk through); builds move to x-cli (Decisions): its core brought up to web-to-cli's, an `evals/builds` from its own past requests, 6's live check on one of its real builds; then task 18's browser half once Q16 is decided |
| **Waiting on the person** | task 1, labels on the mail dataset (and with it task 3's check); Q16, how a boxed loop reaches a signed-in browser; task 20, how the lab is installed |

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
  now in airkit's `web-cli/workday` (task 5's evidence); x-cli's `evals/builds`, to be written.

## Design

How tasks 9 to 13 were designed; built since, and the reference gives the rules as they run.

### Task 9: parameters, reuse, labels, rates, `compare`

**Parameters and columns** (Q13). `--param k=v` sets a parameter for the run; `--vary k=a,b`,
repeatable, runs every combination. A column is then a folder of code plus a set of parameters,
labelled by its values; `--against` and `--vary` are two ways to add columns. `env.ts` reads them
as `c.params` (from `AWF_LAB_PARAMS`) and turns them into argv or picks a module; graders get them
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
- **Unstable**: the code shapes people write against (`defineEnv`, `c`, a grader's result,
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
  `compare`. Preconditions are `await c.require(what, check)` in `setup`, errored by the dataset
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
- **Q13, settings are plain parameters**: `--param`, `--vary`, `c.params`; no named concept.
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

**The lab's lock is the store's** (2026-11-28): one `run`, `score`, `capture` or answer check at a
time on a project's store, not on the machine. Machine-wide, an air-1 run in autoresearch held up
a capture of a workday build for hours, though the two share nothing. The lock keeps a dataset's
grade folders, which hold keys, from agents of its other runs, and those share its store; another
project's agents gain nothing from them.

**Builds move to x-cli** (2026-11-28). workday-web, now airkit's `web-cli/workday`, is customized
past the template: it builds in a worktree of a larger repository and commits only its folder,
and its tenant's quirks fill its ops. A dataset there tests that port as much as web-to-cli's
build. x-cli is the template at its repository's top, with fourteen real builds and seventeen
requests in its ledger, so its cases can come from `capture` rather than a replay. Task 5's
rounds, workday-web's dataset and its findings stay as the evidence they are.

**History is by case name** (2026-11-28): editing a case's files doesn't clear its history, renaming
it does. Counting only trials of the case as it is now needs the case's digest in the trial record,
which keeps only the reuse key; a stale `✗` after a fix is rare and reads as what it is.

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
- [ ] 20. The lab is installable: `@agentswf/lab` is private, 0.0.0, and needs a clone and `bun link`
- [x] 21. Leftovers from the review kind and the older lab removed; `awf-lab`'s help in text files the site includes

Order from here: x-cli's builds dataset, and 6's check on one of its real builds; 18's browser
half once Q16 is decided; task 1 waits on the person; 3's last check follows 1 (the judge on its
held-out third).

## Open questions

- **Q16. How a boxed loop reaches a signed-in browser (task 18).** Found: srt 0.0.80 has no
  `mach-register` and no custom-profile option, so Chromium starts in no srt box; srt does allow
  unix sockets (`allowUnixSockets`; awf's `--in` spec takes `sockets`, the lab's `BoxSpec` never
  sets it). workday-web already drives a host Chromium over one unix socket
  (`core/browser-server.ts`, `WORKDAY_BROWSER=ws+unix://…`), and signs in headless from its
  git-ignored `.env.sandbox`, which the box hides. Task 18's first idea (the trial's host side,
  the workflow's process and its browser, outside srt, its agents inside) is rejected: in a loop
  the workflow's process runs proposer-written code, which would run unboxed and could read any
  key. Proposed instead: the whole trial stays boxed, and only a browser runs outside, started by
  the lab from your checkout (`dataset.json` `outside: { browser: { run: [...], ready: "ready" }
  }`, its script under `evals/`, on a socket the box may reach, `agentReach.sockets: true`);
  `give: [".env.sandbox"]` copies named files into the box. No engine, contract or sandbox change,
  but `outside` and `give` are new fields in `dataset.json`, a file people write, so their shape is
  costly to change once datasets use them. To decide:
  (a) The browser is a door, two ways. To your files: boxed code driving it can
  `goto("file://…key.md")` or download to host paths, and the lab can't verify a person's helper.
  Either the rule "an outside browser runs where it reads none of your files" (Playwright's server
  in a container with no mounts, say) is enough, or the lab owns a containerized browser service
  (more surface, a Docker dependency). And to the network: the box has none, but boxed code
  driving an outside browser can `goto` any URL, so the given password or the signed-in session
  can leave the machine. Either the browser's reach is limited (a proxy or a route allowlist to
  the site under test), or egress through it is accepted for a test tenant.
  (b) Whether a test tenant's password file may be given into a box that runs proposer-written
  code.
  (c) A browser per trial or per run. Per trial: separate cookies and storage, no influence
  between columns, but a start and a sign-in each. Per run: cheaper, but state carries over from
  trial to trial, and one browser serves both columns.
  Also: trials in the box run agents headless, with no panes, unlike production; and a whole build
  still costs more than most caps without `until` or given stages.
  With builds on x-cli (Decisions), (b) is sharper: x-cli has no test tenant. It signs in as the
  person, from their own saved session (`.state/contexts/me/auth.json`), so what is given into the
  box is their X account, and its ops are reads. x-cli has the same browser server as workday-web
  (`core/browser-server.ts`, `XCLI_BROWSER`).

%% maybe it should use docker sandbox if srt cannot be used here %% 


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

### 3, 5, 6: what is open

- **3.** Live: on task 1's held-out part, the built judge gives the hand-run judge's verdicts,
  except where voters split.
- **5.** Once Q15 is answered: the builds `env.ts` (a `setup` that configures the CLI into the
  scratch folder and files the request, an `observe` that runs what was built), `keep` for the
  judge, a stage case from a past run's values, M1. Live: two cases against a worktree with
  another builder model, and one stage case; about two hours and twenty dollars. The build's
  sandbox is checked to keep agents out of the home folder, the store, `evals/` and the records.
- **6.** A real run of each workflow becomes a case with one command, and that case runs. The
  build's half needs task 5's dataset.

  **A build, first tried on workday 2026-11-28, then moved to x-cli.** The workday dataset gained
  a `capture.ts`: the request from the workflow's ledger (`.state/requests/{id}.json`, not the
  run), and the site's ops, knowledge and helpers read from git at the commit the build started
  from, carried in the case under `site/` where a replayed case names a state tar. `capture R-0026
  --good` gave `candidate-find`, 56 site files, its key then finished by hand (a `check` of three
  flag spellings, since the build names them). Its live trial was stopped on the move to x-cli.
  What it showed: `capture` found no run where the workflow keeps its own awf home (`.state`), so
  the run was copied into `.awf/runs`; the dataset still imported `@agentswf/lab/cases`; and the
  project needed the lab linked by hand (task 20). A machine-wide lock held the capture up behind
  another project's run (fixed; Decisions). x-cli's `evals/builds` has its own `capture.ts`, the
  same; its check waits on a real build in a format the lab reads (under "Live checks").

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

From workday-web's three rounds (its `docs/tuning-results.md`; the evidence is in awf's
[[workday-replay-findings]]). Of ten misses, three were the case's (a config the checkout's own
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
  first), nor does a saved sign-in reach it (the home folder is hidden). One way: the trial's host
  side (the workflow's own process and its browser) outside srt, its agents inside, the session
  file named in `dataset.json` as one the box may read. Until then such a workflow is climbed by
  hand with `--against`, as task 5's was. A resumed loop also takes its flags from `loop.json`
  instead of asking for them again.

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
  higher up, nor where a workflow keeps its own awf home (web-to-cli's `.state`); a budget stop exits 1 or 5 when the report already exits worse.
- Needing an awf command, since the lab asks awf only through its commands (boundary 5): a check
  before the first trial that the harness logins a run needs are there, and that a `harness/model`
  runtime is one the harness takes. Until then both are refused inside the first trial.
- A trial's scratch folder goes when it ends, so a failed build's code can't be run again to see
  why; only its records stay. Keeping a failed trial's scratch would have answered x-cli's first
  failure at once.
- x-cli's past builds are in awf's records before 0.1.1, which the lab doesn't read, so `capture`
  can't take them; its cases come from the ledger and git instead.
- Grade folders are made in the system's temp folder, which the box doesn't hide: with
  `concurrency` above 1, a trial's agents could read another trial's grade folder and its key.
- Docker as the box's second provider; `agentReach.webSearch` is not enforced in the box;
  `"network": "any"` is neither built nor needed yet.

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
  `examples/` may import it as any author does.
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
 while mise selects Node 24; live runs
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
  reason; tasks 14 to 18 ran live on refund-desk's stage cases only, not on a build.

### The person's review, first pass (2026-11-28)

Made on main's older copy of this story, against design text since moved to the reference; each
is set against what is built.

Changes asked for:

- **R1. `stages` takes a value**, or a function returning it (called when the stage is entered):
  `stages: { intake, explore }`. Done 2026-11-28.
- **R2. No source scan for stage names.** A name in `stages` or `until` the run never enters,
  misspelt or skipped, is noted at runtime: "never reached {stage}", and an unused `stages` key is
  listed beside unused mocks. The scan breaks on dynamic or imported names. Done 2026-11-28: the
  scan and `stage-missing` are gone.
- **R3. `c.http.allow(host)`**: a case lets one host through to the real `fetch`, for live hosts
  that differ per case and come from `input.json`. Done 2026-11-28; under the lab's box the box's
  network, fixed from the dataset's when it opens, still decides what is reached.
- **R4. A refused engine host says to list it in `realHosts`**, which unblocks the dataset at once.
  Already so: every refused host's message says it, now with `c.http.allow` too.
- **R5. A module that only reads `process.env` when it loads**: `setup` sets `process.env`,
  `await import`s it and passes it to `c.mock`, keeping strictness and types; `mock.module` only
  for a module that does more. Checked 2026-11-28 by a test, and in the reference.
- **R6. The judge's voter count is a setting, its default from task 1**: task 1 scores the judge
  at three voters and at one, and the result picks the default. Built: `judgeAgent.voters`, odd,
  up to 9, 3 unless set; task 1's one-voter score is new.
- **R7. A criterion pairs by its text**, not an `id`. Built so: a criterion has no `id`.

To talk through (no change decided):

- **R8. The settings files.** Show which files configure what; `awf-lab.json` beside
  `dataset.json` reads as confusing. Consider other layouts.
- **R9. `c.` in `env.ts`** is hard to read; maybe `case.`, or another name.
- **R10. `c.mock`'s meaning.** It is `spyOn` on every export, not jest's or Bun's `mock`, which
  replaces a module. Could it use their names and semantics, so neither people nor agents learn a
  new API, and `mock` never means something else here?

- [ ] Every task is complete and story-level verification passes (but the person's: 1, 3, 6, Q16, task 20).
- [x] Set the story status to `awaiting-human-review` and present the outcome, decisions, review
  findings and dispositions, verification results, deviations and remaining risks.
- [ ] Record the human's approval or requested changes here.
- [ ] Only after explicit approval, mark the story `done` and update `Stories at a glance`.
