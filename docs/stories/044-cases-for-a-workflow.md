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
works say what the toolset is for. "The design of tasks 9 to 13, as planned" is how they were
designed before they were built; where it and the site's reference differ, the reference is what
runs. The rules of what is built are in [`site/reference/awf-lab.md`](../../site/reference/awf-lab.md),
taught by [`site/guide/evals.md`](../../site/guide/evals.md) and
[`site/guide/autoresearch.md`](../../site/guide/autoresearch.md); this story no longer repeats them. [[workflow-cases]] is the earlier thinking.

## Where it stands

2026-11-27, on branch `workflow-cases`, not merged.

| | |
| --- | --- |
| **Built** | task 15 (2026-11-27): run facts from the run's record (turns by outcome and by agent), which `expect` checks, with bounds such as `{ max: 3 }`. The factory rounds' findings (2026-11-27): the small ones fixed, the rest Q17's or awf's. Task 14: a harness's stop errored by the harness, `c.require` preconditions and the stop on two in a row, the proposer fed the workflow's trials only. Task 16: trials at once. Tasks 9 to 13: parameters and columns, one store per project, run ids, records, reuse, labels, tags and rates, `compare`, judges compared; the lab's box; air-1 on cases, `hide`; the loop; one kind, records at `/1`. Before them: cases, `env.ts` with strict mocks and `fetch` routes, given stages and `until`; `run`, `report`, `score`, `capture`, `case new`, `runs`; `expect`, code graders, grader workflows, the criteria judge; verdicts, history, exit codes; `--against`; time per stage. Task 5's dataset, workday-web's `evals/builds`, and three rounds by hand on it |
| **Next** | the person's review (see "Human review"); then task 18's browser half once Q16 is decided, and 3's and 6's live checks |
| **Waiting on the person** | task 1, labels on the mail dataset (`awf-lab label`; the judges are ready to compare on them); Q16, how a boxed loop reaches a signed-in browser (task 18); Q17, what the reuse key covers |

Tried live: the mail dataset (21 trials, all 7 cases passed, 36 criteria judged), the same against
a worktree with a worse prompt (the other column failed 2 of 3), and refund-desk with a grader
workflow, `score` and `capture`.. The loop on air-1 (2026-11-19, `air16`, 16 tuning cases, 10
held out, cap $150): five tries, each a new shape for the review's forks, all discarded as
undecided; about $90 of estimates in all. It stopped itself after three tries in a row kept
nothing, as designed. web-to-cli's build on workday-web's `evals/builds` (2026-11-20, seven
tuning cases, three held out): a baseline and two prompt tries by hand with `--against`, since
`loop` needs the lab's box and no browser runs in it; nothing kept (a tie, then a round cut short
by the site's outage), about $65 of estimates. What it taught is tasks 14 to 18.

The point of tasks 12 and 14 to 18 is the hill-climb itself, for any workflow: the datasets are
where it is tried, and a round is read for what it shows about the method before its pass rate.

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
datasets.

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

In scope: everything under "The design of tasks 9 to 13, as planned", and what is built (the
reference). Out of scope:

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

- `packages/lab/src/`: `format/` (pure: settings, keys, records), `env/`
  (`@agentswf/lab`, run in the project's process), `lab/` (the lab's side), `judge/` (the
  criteria judge). `packages/lab/AGENTS.md` lists the files allowed I/O.
- `packages/lab/src/shared/`: the process seam, `awf-lab.json`, the plan-window wait, the checks,
  and `compare/`, the paired rule `better.paired` wraps.
- `scripts/check-boundaries.ts`: `cases/` imports only itself and `shared/`, names no domain word,
  and keeps `format/` pure.
- Outside: `examples/refund-desk/evals/`; the mail project's `evals/` (`mini-workflows`, branch
  `evals`); autoresearch's `evals/air-1/`, `lib/review/` and `scripts/collect/` (branch `main`).

## The design of tasks 9 to 13, as planned

Built since; where this and the site's reference differ, the reference is what runs.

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
lab's I/O files stay an exemption list; `AWF_CONTROL_ROOT` stays documented; `whole-set` and the
lab's lock keep their current scope.

## Tasks at a glance

- [x] 0. The mail triage's evals written against this design
- [ ] 1. By hand: whether a judge agrees with the person (the person's; after task 9, as labels)
- [x] 2. The mail triage runs on cases, graded by `expect`, with a verdict and an exit code
- [ ] 3. Criteria are judged: built; its check against the person waits on task 1
- [x] 4. The same cases on code in another folder
- [x] 5. web-to-cli's build runs on cases: workday-web's `evals/builds`, ten replayed requests, three rounds
- [ ] 6. A past run becomes a case: built; live on the mail triage (2026-11-28), open on a build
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
- [ ] 18. The loop on a workflow that drives a signed-in browser: a resume taking its flags from `loop.json` is done; the browser waits on Q16
- [ ] 19. The loop says before its first try when no try could be kept
- [ ] 20. The lab is installable: `@agentswf/lab` is private, 0.0.0, and needs a clone and `bun link`
- [x] 21. Leftovers from the review kind and the older lab removed; `awf-lab`'s help in text files the site includes

Order from here: 14 to 18, 14 first (the rest read better once a trial's cause is known); task 1
waits on the person; 3's last check follows 1 (the judge on its held-out third), and 6's needs a
real build captured.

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

%% maybe it should use docker sandbox if srt cannot be used here %% 


- **Q17. What the reuse key covers.** `codeDigest` hashes every file git holds in the folder, so a
  change that shapes no trial still discards every kept trial: a round's notes written into the
  project's docs between rounds stopped the next round reusing the reference's trials, and a
  one-file variant change reran production's column (about $9). Options: (a) the digest follows
  what `env.ts` and the workflow import (the module graph), which misses files read at run time,
  such as prompts read with `readFileSync`; (b) `awf-lab.json` names paths that shape no trial
  (`"inert": ["docs/"]`), a person's claim, where a wrong one gives stale reuse; (c) leave it.
  (b) is the smaller surface. This is Q11's reuse decision, so it is the person's.  
%% i don't care, reason about it and firgure out the best option, this feels minor, use fable subagent to figure it out %%

Answered: Q1–Q9 in the design, Q10–Q14 under Decisions; Q15 (task 5's site, cases and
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
subagents: architecture and scope; correctness and proof), resolve, verify, and its notes go
under Implementation notes. Tasks 1 and 5 wait on the person and don't block the rest.

## Task details

Done tasks are in the commits and in Implementation notes; only what is open is listed.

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
    fixed, though the case's digest changed. Whether history should count only trials of the
    case as it is now is open.

### 9. Parameters, reuse, labels, rates and `compare`

Execution:

- [x] Plan: the reuse key file by file; what a fresh clone needs to grade again, and its size;
  how parameters key history and the run record's columns;
  what becomes of today's per-checkout stores; how autoresearch's variants map onto parameters.
  (Under Implementation notes, "Task 9's plan".)
- [x] Implement, step by step, each committed with its tests:
  1. [x] parameters and columns;
  2. [x] the store per project and `records`;
  3. [x] reuse, `--fresh`, `reuseDays`;
  4. [x] labels: `label`, a labels file per dataset, agreement, the judge's mark;
  5. [x] tags and rates: intervals, pass^k, pass@k, `--tags`;
  6. [x] `compare`, with `src/compare` moved into `src/shared/`;
  7. [x] `run --budget`, `--dry-run`, `--json`; `report --md`;
  8. [x] judges compared: `score --judge`, `voters`.
- [x] Review: architecture and scope; correctness and proof (steps 1–7; step 8 by its tests and the live check).
- [x] Resolve: disposition every finding.
- [x] Verify: the `Done when` items, but labels on the mail dataset, which are the person's.

Done when:

- A test on scripted agents: `--vary` gives a column per combination, each trial recording its
  parameters and key; `--failed` and the exit code follow the reference column.
- A test: an unchanged run reuses every trial, a change to what shapes a trial runs new ones, a
  key edit only grades again.
- A test: two worktrees share a store; a fresh clone reuses trials from committed records.
- A test: labels give agreement for good and needs-work apart, survive reuse, follow a `score`
  that grades again, and clear the judge's mark; a newer label replaces an older, `--clear`
  removes it.
- A test: the intervals, the paired difference and pass^k match worked numbers; tags group the report and `--tags` picks
  cases; editing tags grades nothing again.
- A test: `compare` gives a column's verdict as JSON; `run` still runs every planned trial.
- Live: refund-desk's `decide` over two models with `--vary`, then again, reusing every trial; a
  few labels on the mail dataset, and two judges compared on them.

### 10. The `"lab"` box

- [x] Plan (Implementation notes, "Task 10's plan"), implement, verify; reviewed by its tests and
  the live check, the review of tasks 10 to 13 together after task 12.

Done when:

- A test: code and agents in the box can't read a key (file or git history), an ignored file, the
  records, a `hide` path, the store (but a try's copy mounted from it) or the home folder.
- A test: the box reaches only `agentReach`, the model domains, `realHosts` and the engine's
  hosts; a workflow that opens its own sandbox runs with it set aside.
- Live: refund-desk's `decide` under `"lab"`.

### 11. The review datasets on cases

- [x] Plan (Implementation notes, "Task 11's plan"; the grader's modules move with task 13),
  implement, verify; reviewed with tasks 10 to 13 together after task 12.

Done when:

- Every autoresearch dataset converts and verifies, holdout included.
- A test: no case folder holds a commit beyond its base or head, and no key's text is found in
  tracked files outside `evals/` that `hide` doesn't cover.
- A test: `run`, `score` and `report` leave holdout cases out.
- Live: a few tuning cases, two trials each, on both labs with the same grader; recall and
  precision agree within the review lab's own spread.

### 12. The loop

- [x] Plan (Implementation notes, "Task 12's plan"), implement, verify; reviewed with tasks 10
  to 13 together, resolved ("Review of tasks 10 to 13").

Done when:

- A test on scripted agents: a loop keeps a better try, drops a worse one, compares each try with
  the last kept one, stops at the cap with exit 3, and never shows the proposer a holdout case.
- A test: a try that changes anything under `evals/` is refused, and generated code reaches no key.
- A test: a loop stopped mid-try resumes.
- Live: a short loop on refund-desk, then one round on air-1 under the cap the person sets.

Live check, air-1 (2026-11-19 and 20): a loop resumed after a restart killed it mid-try (it needed
every flag again; logged in `docs/stories/todo/workday-replay-findings.md`). Tries 1 to 5 each
changed the review's fork shape (two more lenses, a gap pass, open lenses, a backward copy of each
lens, area forks); each was compared with try 0 on the 16 tuning cases and discarded, none shown
worse. Try 4 came closest: weighted recall +0.069 [+0.003, +0.14], but 5 cases won where 6 were
needed. No try kept, so `--final` has nothing to run on the holdout.

### 13. One kind

- [x] Plan (Implementation notes, "Task 13's plan"), implement, review (with tasks 10 to 12),
  resolve, verify.

Done when:

- A test: each retired command, flag and `awf-lab.json` review field is refused with its
  replacement: `show` → `report --case`, `list` → `runs`, `--scorer` → `score --grader`,
  `--baseline` → the reference column, `--comparison` → `compare` in `graders.ts`, `--rest-from`
  → a grader's previous parts, `--categories` → the grader's numbers, `--source` → the loop's
  scope check, `--allowance` on `run` or `score` → `loop --allowance`; `check`, `--rescore`,
  `schema`, `--only`, `--where` dropped. The older renamed-name maps go with the review kind.
- `check-boundaries.ts` passes with one-kind rules; autoresearch runs on cases alone.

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

### Found on the factory reviewer's rounds (2026-11-25)

Met while benchmarking factory's MR reviewer on air-1 (autoresearch's
`docs/experiments/2026-11-25-factory-review.md`), each with its disposition (triaged 2026-11-27).

- **Task 16, trials at once** — Fixed `5b515933`. **Claude Fable 5.2 had no list price**, so its
  trials would have been estimated at nothing — Fixed `6ed6359e`.
- **The reuse key covers the whole repository** — Q17. `codeDigest` hashes every file git holds,
  docs included, so writing a round's results into the project's own docs between rounds stopped
  the next round reusing the reference's trials (worked around by keeping the notes outside the
  repo until the rounds ended). The same rule made task 16's new field in `format/settings.ts`
  throw away every kept trial of every dataset.
- **An edit to a variant reruns the reference column** — Q17: the whole-repo digest from the other
  side. A one-file variant change between screen rounds cost a rerun of production (about $9);
  round 2b ran without the reference and was read offline instead.
- **A missing login is found per trial** — Fixed in part by `ad2740cc`: awf and awf-lab read the
  project's `.env`, so a `CLAUDE_CODE_OAUTH_TOKEN` kept there reaches every trial. A check before
  the first trial needs an awf command: the lab may ask awf only through its commands (boundary
  5), and awf has none that says which harness logins a run would carry (`awf run --in` carries
  each one present and leaves the rest out, `boxNeeds`; `awf allowance` reads plans, not logins).
  Until then the box's own refusal comes at the first agent.
- **A runtime the harness refuses fails only inside the first trial**
  (`cursor/gemini-4-neon:high`, 34 s before "cursor takes no effort …") — needs an awf command
  too: no `awf run` checks a `harness/model` runtime without starting the run, and the refusal is
  the harness's (`refusals.ts`), which the lab may not import. status.md's known gaps already
  hold it ("an agent its host cannot run is refused only when it opens").
- **`--budget` with trials at once** can be passed by what the running trials cost, since it only
  stops starts — Documented: `cases.md` says the trials already running finish, so a run with
  several at once can pass it by their estimates.
- **Every report repeats "history leaves out 7 earlier runs whose records don't read"** — Fixed
  `064de759`: `awf-lab runs` names them; the report no longer does (nor did `--json` carry it).
- **A numbers-only dataset gets the pass/fail lines anyway** — Fixed `064de759`: with no trial
  passed or failed in any column, "came out differently", "more passes" and "rates" are left out.
- **`compare` decides nothing on 8 cases and says nothing of what would** (a +0.24 recall gain
  past its bound, the precision guard not shown within 0.05) — Fixed `064de759`: undecided once
  the plan has run, `better.paired`'s reason ends with what more cases would do at the spread so
  far (about {k} more would pass the bound or show a guard within its margin; {k} more won would
  meet the floor; or a guard's mean is past its margin, which more cases won't change). The
  comparison's version is the author's and only displayed, so nothing is bumped.
- **Codex and cursor can't log in inside the box** — Fixed earlier by `7befa98f`, `bd92e717` and
  `c6606cf8` (story 046's `awf run --in`): the box seeds codex's `auth.json` and writes a refreshed
  token back, and carries cursor's `CURSOR_API_KEY` as a secret (`boxNeeds`, `run-in.ts`).
- **A codex answer that was persisted can still fail the run** (`cleanup-unresolved` after a
  quarantined release, 2 of 19 mixed trials, codex in `--in srt` only) — Outside the story: an
  engine liveness follow-up, in status.md's known gaps.
- **A run's budget leaves its last columns short** (`--budget 90` on 3 columns × 27 cases: 21
  cases in one, 19 in another) — Fixed `064de759`: when columns ran different cases, the report
  names each short column's cases not run, once.

### 19 to 21: found writing the site's pages (2026-11-28)

Writing `/guide/evals`, `/guide/autoresearch` and `/reference/awf-lab` for a reader who is not an
ML engineer showed these.

- **19. No try can be kept on the datasets we have.** `better.paired` calls a column better only
  once it has won `minWon` cases, 6 unless set, and a try can win only a case the start doesn't
  always pass. refund-desk's `tricky` passes 9 of its 10 tuning cases, so no try there can be kept,
  however good; its holdout of 2 can't make `--final` say better or worse either. No live loop has
  kept a try (refund-desk's, air-1's, air16). The loop finds this out only after spending on tries.
  Proposed: after the start's spread, the loop counts the tuning cases the start didn't pass in
  every trial. Fewer than the comparison's floor, and it stops before the first try, saying how
  many cases it has, how many it needs, and that the dataset needs more cases the workflow fails
  (or a lower `minWon`). The same check on the holdout warns that `--final` can't decide. Needs the
  floor read from `compare` (it is `better.paired`'s option, not on the `Comparison` the lab sees),
  so the seam is the comparison saying the fewest cases it could decide on.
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

Live, still open: the judge on task 1's held-out part (task 3); a real run of each workflow
captured (task 6). Tasks 14 to 18 ran live on refund-desk's `tricky` (2026-11-28, under "Live
checks"); on a build, once Q16 lets workday-web's builds loop.

## Review record

The design went through about thirty review rounds before building (feasibility, eval method,
consistency, a first-time reader, experiments on Bun), and each task since had two subagent
reviews; every must-fix and should-fix was fixed with a test, and the open nits are under
Implementation notes. The commits on `workflow-cases` carry each task's findings.

## Readiness

- [x] Outcome and boundaries are concrete.
- [x] Relevant implementation, callers, and tests are mapped.
- [x] Evidence and research support the proposed design.
- [x] Expensive interface, record-format, and stage-gate decisions are settled.
- [x] Tasks are ordered, coherent, and independently verifiable.
- [ ] Open questions are resolved or explicitly moved out of scope (Q16, Q17: the person's).

## Implementation notes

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

Open nits: `capture` looks for real runs in your checkout and the repository's top only, not in a
`.awf` higher up; a budget stop exits 1 or 5 when the report already exits worse.

### Task 9's plan

- **Columns**: the run record keeps `folders` and gains `columns`, each `{ folder, params }`, the
  folders outermost, so column 0 is the reference; a trial's `column` indexes `columns` and the
  trial records its `params`. A column is named by its folder (`against 1`) and the parameters
  that differ between columns (`model=b`).
- **History and `--failed`** read, in each earlier run, the column of your checkout under the
  reference column's parameters, wherever it sits; a run with no such column adds nothing.
- **Parameters** are strings, named a letter then letters, digits, `-` or `_`; a dot is kept for
  the lab's own (step 8's judge). `--vary` needs two values or more.
- **autoresearch's variants** are named combinations of a workflow, `--shape` and `--runtime`,
  not a grid: one parameter, `--vary variant=…`, whose value `env.ts` looks up in its own table.
  The lab needs no feature for it.
- **Today's per-checkout stores** are left where they are and not read once step 2 moves to one
  store per project (beta); their records also lack `columns`, so they read as unreadable runs.
- **The reuse key** (step 3): the code is what git would hold in the folder, less the records
  folder and each dataset's cases, keys, `dataset.json`, graders and
  `capture.ts`; `env.ts` and its helpers stay in it. Beside it: the parameters, the built case's
  digest, the trial settings of `dataset.json`, and the `awf` and lab versions.
- **A fresh clone** needs each trial's record, scores and `kept/` committed; the built case is
  not committed but built again from the case folder and checked against the trial's `input`
  digest, so a case edited since is "run it again", as `score` does now. Measured at step 2: about
  33 KB of records a mail run and 8 KB a refund-desk run.
- **Run ids** replace run numbers: the time and four random hex digits, a second later than the
  last run's when two fall in one second, so they sort in order; `report` and `score` take the id
  or its last four. Records copy both ways: each command reads the records folder into the store
  (a run it lacks whole; newer scores when they extend the store's), and `run` and `score` write
  their run back, so the rest of the lab reads the store alone.

### Task 9's review (steps 1–7)

Two subagent reviews, architecture and correctness. Fixed, each with a test:

- `--failed` reused the very trials that failed, so it learned nothing: it now always runs fresh.
- A reused trial was a full copy: grades drifted between copies, every rerun committed a copy, and
  history counted one workflow run in every run that reused it. It is now a pointer
  (`reused.json`); grades stay where it ran; a run that only reused adds nothing to history.
- Two columns that shape trials alike (an A/A check on a clone) shared one trial: each stored
  trial now serves one column.
- The plan didn't price, and `--budget` didn't cover, grading reused trials again: both do now.
- Records sync lost grades when two machines graded the same run, and read-only commands rewrote
  committed files: copies now go one way per command, scores and labels merge as unions, and in
  the records each grade and label is a file of its own, so branches never conflict.
- An errored trial labeled good counted twice in agreement; `compare` read numbers of graders that
  don't decide; a bare `report` took another worktree's newest run; a label stamped the system
  clock; the label record's `trial` field now reads `runId`, the workflow run's id.

Open nits: history is keyed by the checkout's path on this machine (said in the reference); the
code digest skips symlinked files and, for an `--against` folder, leaves out paths by your
checkout's layout; the lab's own share of the key covers `env/` and `format/`, not `shared/`;
pass^k is left out when cases asked different trial counts; two machines claiming one run id in
the same second would be read as one run; labels are filed by dataset name, so a rename orphans
them.

### Task 10's plan

- **Probed** (2026-11-18): srt inside srt fails on macOS (the inner srt can't bind its proxy
  socket, even with sockets and local binding allowed), and awf refuses srt inside Docker. So the
  workflow's agents can open no sandbox inside the box.
- **The engine change, the person's choice**: `awf run --boxed` (done, `5acfd591`) sets the
  workflow's sandboxes aside: `wf.sandboxes.open` opens none and every agent runs as a host agent,
  inside the caller's box. Refused with `--sandbox` and `--continue`; contract unchanged.
- **The box, srt first**: `"sandbox": { "lab": "srt" }` runs `srt -s {profile} -- bun … awf run
  --boxed …` per trial. Reads: the system, the toolchain (bun, git, each harness's executable and
  install tree, by realpath), the code folder and the realpaths its `node_modules` links lead
  to, the case and scratch folders. Denied inside them: `.git`, every case's `key.md` and `key/`,
  the records folder, the store and the home folder. Writes: the scratch folder, a run root and a
  fresh `HOME` in the trial's own folder, whose run records the lab moves into the store after.
- **Network**: `agentReach.network`, the harnesses' model domains, `realHosts` and the engine's
  hosts. The lab imports contract only, so it keeps its own table of model domains; a repo-level
  test fails when it drifts from harness's.
- **Credentials**: the fresh `HOME` holds none of the operator's harness state (it can hold
  transcripts of earlier judging, keys among them), so a box suits agents that log in with an
  API key, as metered headless ones do; one that needs a stored login is given that file alone.
- **The reach check** under the box: the box's own profile is the trial's reach, recorded as the
  trial's `reach`; agents with no sandbox of their own are expected.
- **Docker** after srt, with the review lab's `docker run` (`--cap-drop ALL`, the operator's uid,
  mounts only), its image holding bun, git and the harnesses.

### Task 11's plan

- **Where it lives**: everything of air-1 is autoresearch's, in `evals/air-1/`: the converter
  `scripts/to-cases.ts`, `checkout.ts`, `env.ts`, `graders.ts`, `graders/match.ts`, the cases.
  awf gains only what any dataset needs: `hide` and a faster key search.
- **The history** is a chain of bundles in the dataset's `files/history/`, not one cut: one cut
  at the common ancestor of every base left each case bundle carrying the history from there to
  its own base, 117 MB over 60 cases. In order of their bases, each case's cut is the common
  ancestor of its own base and every later case's, so a case reads the chain to its cut and
  nothing after its base: 28 bundles, 131 MB in the first, 8 MB of case bundles in all, committed
  (autoresearch has no remote, so no host's file limit applies).
- **`env.ts`** restores the checkout into the scratch folder: branch `review` at the head, the
  default branch and `origin/{branch}` at the base, as the review lab did. `--param
  variant={name}` loads `variants/{name}.variant.ts`, whose default export is the workflow with its
  argv and `read`; `observe` writes the findings to `findings.json`, kept for the grader.
- **In the box** claude agents run headless and metered: a terminal pane is started outside the
  box. `variants/runtime.ts` reads `AUTORESEARCH_PLACEMENT`, which `env.ts` sets.
- **The grader** reads `fixture.json` and `request.md` from the case and the findings from
  `kept/`, and restores the checkout into its own working folder only when voters are needed.
- **`hide`** in `awf-lab.json`: paths of the code folder the box hides as it hides keys.
  autoresearch's tracked `datasets/` and `results/` quote keys word for word; a test keeps that
  so.
- **The review lab's stored trials** stand in for its side of the live comparison: the same
  variant, the same grader, on the same cases.
- **The review modules the grader and `env.ts` import** (about 2,500 lines of `review/format`,
  `judge` and `metrics`) move into autoresearch with task 13, beside its 74 variant files, which
  import `defineReviewVariant`: one move when the review kind goes, not two copies meanwhile.
- autoresearch is worked on in its main checkout; its `node_modules` links point at this branch
  until it merges.

### Task 12's plan

- **The command**: `awf-lab loop {name} --budget {usd} [--dataset] [--program {file}]
  [--proposer {harness/model}] [--trials {n}] [--rounds {n}] [--allowance {pct}]`; the first run
  needs `--program`, the operator's steering, and starts from your checkout as it stands. `loop
  {name}` again resumes; `--final` checks the kept incumbent against the start on the holdout,
  once; `--patch` prints the incumbent as a patch against the start. Only a dataset under `"lab"`
  with a `compare` loops.
- **A try's code** is a copy in the store, `loops/{name}/tries/{n}/code`: the files git holds in
  the incumbent's folder, less each dataset's `cases/`, with `node_modules` linked to your
  checkout's. It runs as an `--against` folder does: its `env.ts` and code, the checkout's cases
  and graders. The start is copied once, `loops/{name}/start`.
- **The proposer** is the lab's own workflow, run in the lab's box: it reads the try's copy, which
  it may write but for `evals/`, and a bundle: the program, each tuning case's facts, grades and
  graders' reasons for the incumbent's trials, the history of tries, the rules (the comparison's
  version, the cases, the spend left). Never a holdout case, a key or a case's files.
- **The scope check**, in code, before anything runs the try: the files changed against the
  incumbent, none under `evals/` or `node_modules`; no changed file holds a tuning key's marker or
  forty characters of its text; at least one file changed.
- **The try runs** case by case in a seeded order of the tuning cases, the incumbent and the try
  as two columns, until `compare` says stop or the cases end; the incumbent's trials are reused
  across tries. It is kept on `better` only.
- **Stops**: the cap (`--budget`, the proposer's and the trials' estimates summed from the loop's
  records; exit 3), three tries in a row kept nothing, the rounds. `--allowance` waits while a
  plan window the agents draw on is that far used, as the review lab's did.
- **Records**: `loop.json` (the start, the program's digest, the holdout, the comparison, the
  trials, the cap, the proposer), `tries/{n}/try.json` (the hypothesis, the changed files, the
  decision and why, the runs, the spend), `finals/{k}.json`. A try cut short after its proposal
  resumes with it; before, it is proposed again. A loop resumed with another holdout, comparison
  or trials is refused.
- **Proven** on scripted agents first, then live on a refund-desk dataset whose workflow misses
  some cases, then one round on air-1.

### Task 13's plan

The person chose to retire the review tooling in autoresearch rather than freeze a copy
(2026-11-18).

- **Into autoresearch first**, in its main checkout:
  - `lib/review/`: the modules the match grader, `env.ts` and the converter use (the review
    formats, matching, voting, the judge's checks and prompt, the metrics, the fixtures' git and
    verify), their imports made relative.
  - `variants/variant.ts`: a plain `defineVariant` of the same shape, `{ workflow, argv, read }`
    under `review`, which the 89 variant files import in place of `defineReviewVariant`;
    `env.ts` is unchanged.
  - `scripts/collect/`: `collect`, `draft-key` and the fixtures workflow, writing fixtures as
    today; `scripts/to-cases.ts` turns them into cases.
  - Deleted: `scorers/`, the scripts that read the review lab's stored results, the review lab's
    `awf-lab.json` and `awf-lab.loop.json`. `results/`, `reports/` and `docs/` stay as data.
  - Its tests pass, and air-1 runs, on the case kind alone.
- **Then awf**:
  - `packages/lab/src/review/`, its docs (`docs/reference.md`) and its schema files are deleted;
    `src/cli.ts` runs the case kind alone.
  - A retired command, flag or `awf-lab.json` field is refused with what replaced it, as the
    story's list says; a review-kind `awf-lab.json` is refused by name.
  - The records, `grade.json` and `awf-lab.json` become `/1`; a `/0` one is refused by name, with
    no converter (beta). The `/0` records in autoresearch's `evals/records` are written again by
    a run, not converted.
  - `check-boundaries.ts` loses the review rules; the README, `docs/status.md`,
    `docs/testing.md` and `docs/foundation.md` name one kind.

### Task 18's notes

- Built, the resume half: `resumedFlags` in `loop.ts` takes each start flag a resume isn't given
  from `loop.json` (`--dataset`, `--cases`, `--trials`, `--param`, `--proposer`) and refuses one
  given that differs, naming both values; `--budget` is optional on a resume, which keeps the
  current cap (`capOf`). `loop-command.ts` scopes the context to the record's params and trials,
  as `--final` did its params, so `runFolders`, the allowance's `named()` and the answer checks
  run under them. `startOrResume` checks the holdout and `graders.ts` as before, refuses a tuning
  case gone from the dataset by name (the `flatMap` had dropped it), and calls `resumedFlags`
  again on what it is given, so `runLoop` guards itself.
- Fixed beside it: a differing `--dataset` was overridden by the record's, and a differing
  `--proposer` ignored; both are refused now.
- Decided while building: `--cases` compares as a set, since the order is the loop's seeded one;
  a case added to the dataset since the start is not a change, as the record's tuning cases stand.
- Review (`5e52e670`): the resume line listed all five flags every time; it is one line now, `loop
  {name} resumes as loop.json has it`, with `, its cap {usd}` only when no `--budget` was given
  (`loop.json` can't tell which flags the start was given, so naming them would be a guess). The
  `--param` refusal said several as one value (`--param m=x n=y`); each is said as given and they
  compare as sorted arrays, and a name given twice is refused by `readParams`, as at a start.
  `--final` now runs under the loop's `--trials` as well as its `--param`: a final check measures
  as the loop's tries did, and its `--budget` caps the cost (a one-line change in
  `loop-command.ts`). The help's loop line shows `[--budget {usd}]`, its flag line the rule.
- Open: the browser half, Q16.

### Task 17's notes

- Built: `key/answer/` read as `CaseInfo.answer` (`{ dir }`, never in `keyFiles`), so the
  marker search's needles, `keyDigestOf` and the loop's key words leave it out; `gradeTrial` gives
  graders a copy of `key/` without it when there is one. `setup`'s `answer` and the phase
  `answer` in `env/index.ts`, its `observe` and end shared with the body's; `AWF_LAB_ANSWER`;
  `answer-missing` and `answer-agents` among the dataset's codes; `TrialLab.answers` copies the
  answer to `{parent}/answer`, adds it to the box's reads, and errors a trial that took a turn.
  `run --answer` in `answer-command.ts` (a mode of `run`, so `usage.ts` refuses the rest of run's
  flags by the table); the run and trial records' `answer: true`; `readableRuns` leaves answer
  runs out unless asked (history, `--failed`, reuse, estimates, the judge's labeled count), and
  `findTrial` asks, so `capture` and `label` name and refuse an answer trial. The spread in
  `runLoop`, its record `spread.json` (`awf.case-spread/1`) and its ledger `spread/runs.json`,
  both mirrored to the records; `againstFolder` takes a
  folder twice when the loop names them; `columnLabel` says `the same code again`; the report's
  "came out differently" rule is `differingCases`, which the loop reuses.
- Decided while building: `run --answer` checks held-out cases too (it tunes nothing). A
  facts-missing answer (a key's renamed fact) is errored, not failed: exit 5 either way. An answer
  neither passed nor failed (numbers only, a criteria-only key, a draft) exits 3 and does not
  refuse a loop. A bare `score` takes the run before an answer run (the review made a named one
  graded, and `run --answer` exit as `run` does, so `report {run}` agrees). The
  answer's text is not among the scope check's key words: a built op shares the workflow's own
  code, and forty characters of `import` boilerplate would refuse honest tries; its marker is,
  under `key/`, already hidden from the proposer. The spread runs when no `spread.json` exists
  and no try is decided, so a loop from before task 17 measures none. A try's overlap is the
  cases of its run that came out differently (by the report's rule) that also did in the spread.
  `CaseInfo.answer` has no digest, as the design had: nothing reads one.
- Open: the answer trial runs your checkout even on a resumed loop whose start has moved on.
- After the review (below): the loop's answer check no longer fails open (a lab break is the
  lab's, exit 4), and runs before a new loop writes anything; `AWF_LAB_ANSWER` is unset on every
  trial but an answer trial's (the runner's `env` takes `undefined` to unset); answer runs are
  never mirrored into the records, and the box hides the records folder under every code root;
  `answer-agents` trips on the accounting's agents and models too. `run --answer` uses run's exit
  table; `answers/runs.json` and its addition to the estimate are gone (the run's id is logged);
  `score {run}` grades an answer run when named. The spread warns `… noise-prone at {n} trials;
  start another loop with a higher --trials`, again in the closing block; `case-spread/1` keeps
  `verdict`, `primary { name, difference }` and `unsteady` (was `differed`); a try with no overlap
  says `(none of them differed …)`; the spread's plan names `the same code again`. `KnownAnswer`
  is `{ dir }` alone. Starting a loop refuses an unknown `--cases` name before writing anything.

### Task 17's review

Two reviews of `2ea03b99` (key-hiding and architecture), dispositions:

1. The loop's answer check failed open when the lab broke (`{ exit: 4, checks: [] }` read as no
   answers, stderr silenced). Fixed: a 4 throws, shown, stderr kept; a lab-errored trial stops the
   loop as the lab's, never refuses it as the case's.
2. The check ran after `loop.json` and the start's copy were written. Fixed: a new loop checks
   first; a resume checks as before. The checkout's `env.ts` against the start copy's is written
   up in `cases.md` as open.
3. An ambient `AWF_LAB_ANSWER` made a normal trial an answer trial. Fixed: set or unset on every
   trial; e2e proves a normal trial loads the workflow with one inherited.
4. Answer runs were mirrored into committed records. Fixed: never mirrored, `score` on one
   included; `hiddenOf` hides the records folder under each code root.
5. Answer files out of the needle: kept so (a correct build and logged tool calls quote them);
   `cases.md` says plainly what catches a copy, and that nothing does under `"workflow"`.
6. `answer-agents` read log turns only. Fixed: the accounting's agents and models too; the
   record can't tell setup's turn from answer's, so the reason says `in setup or answer`.
7. `key/answer/` reserved: CHANGELOG and the grading paragraph say so.
8. Two exit tables. Fixed: run's, so `report {run}` and `--json` agree.
9. `answers/runs.json` and `estimated += answers.total()` dropped: answer trials cost 0.
10. `score` refusing an answer run dropped: named, it grades one; bare, it skips them.
11. The spread's warning says to start another loop (a resume can't change trials), and is
    repeated in the closing block.
12. `case-spread/1` trimmed; `unsteady` replaces `differed`.
13. The stall test runs `--no-spread` and asserts the cap's stop is not the spread's; a test cuts
    the spread and resumes it by reuse; the reuse-exclusion test adds a passing answer run. Its
    reuse half can't fail without the `readableRuns` filter, since an answer trial has no reuse
    key: the filter is the second guard; the `--failed` half does fail without it.
14. No overlap with a measured spread now says `(none of them differed between two runs of the
    start)`.
15. The spread's plan names its second column `the same code again`.
16. `KnownAnswer.json` and `.text` dropped: only the e2e used `text`, for one `readFileSync`.
17. `cases.md`'s known-answer bullets and loop step 2 trimmed.
18. (From task 18) an unknown `--cases` name on a new loop was dropped silently. Refused, named,
    before anything is written.

### Task 15's notes

- Built: `runFactsOf` in `lab/run-logs.ts`, from the turns task 14's `turnsOf` reads and the
  agents `agentsOpenedOf` reads; `runFacts` on the trial record, set in `trial.ts` on every trial
  it records (empty when the logs were no page); `gradeExpect` reads a `_` name from them alone
  and takes a bound; `gradeTrial` passes them to `expect` only, from `trial.ts` and from `score`,
  which reads them off the kept record; the key reader checks `_` names against the ones the lab
  derives (`runFactNameProblem` in `format/settings.ts`, beside `TURN_OUTCOMES`); `report --case`
  prints `run facts:`; the loop's feedback carries `runFacts`, `ms` and `stageMs`, and the
  proposer's prompt names them. (As the review left it; the first build's bound was a string, and
  it had `_ms` and `_ms_by_{agent}`.)
- Decided while building: a field of their own, not merged into `facts`. Merged, every grader and
  the criteria judge would be given them, so a key that names none could be judged on new input;
  apart, only `expect` reads them, and `facts` stays what `observe` returned. `observe` may not
  return a `_` name (the dataset's `fact-type`), as a key may not give `error`.
- Rounds are turns by agent, not stages run again: the engine refuses a stage entered twice in an
  attempt ("a loop goes inside one stage"), and labels are free text a workflow often interpolates
  per round. A check loop's rounds are its checker's `_turns_by_{agent}`.
- Times are no run facts: stage times stay `stageMs` (shown in the report already) and the
  trial's time `ms`, both in the proposer's feedback. A time differs run to run, so a key's check
  on one would not be the deterministic path check the task asks for.
- The bound is a map, `{ min?, max? }`, checked when the key is read (one given, numbers, `min` not
  past `max`). It is allowed on any fact, not only run facts: the key reader can't know an
  `observe` fact's type, and one rule is smaller than two; a bound on an `observe` fact that is no
  number is `fact-type` at grading, as an exact value of another type is. `expect` is 1.1.0, a
  minor: a kept grade of a key with a string `"<= n"` would now compare exactly, so it is graded
  again.
- Counting: a turn line is one operation as it settled, and a nudge is a check-in inside that
  operation (`operation-liveness.ts` runs it as the operation's successor; `TurnRecord` says "a
  turn, nudges included"), so nudges are never separate turns and can't be told apart in the
  line. A turn a message started has `cause`: it counts in `_turns` and its outcome's, which say
  what happened on the path, but not as its agent's, which counts the turns the workflow asked
  for. An agent is counted by its name over every call path and attempt.
- An agent the logs' `agent-opened` lines name is 0 until it takes a turn (the calling session's
  left out); a `_turns_by_{agent}` for one never opened stays `facts-missing`, named as the run
  record's, which catches a typo the key reader can't.
- Trials kept from before have no `runFacts`, told apart from an empty set: a key naming a run
  fact on one errors it as `facts-missing`, `kept before the lab read run facts; run it again`
  (grading's, under `score`). `run-logs.ts` is in the lab's side of the reuse key
  (`LAB_SIDE_FILES` in `reuse.ts`), so a change to how run facts are read runs trials again.

### Task 15's review

A review of `d401f22d`. Fixed, each with a test:

- **The bound was a string a key's reader couldn't check** (must-fix): a map, `{ min?, max? }`,
  checked when the key is read; a string is always exact again, and `expect` is 1.1.0.
- **A `_` name was any name** (must-fix): a key's `_` name must be `_turns`, an outcome's or
  `_turns_by_{agent}`, else refused when it is read; `observe` returning one errors the trial as
  the dataset's `fact-type`.
- **Time facts were not deterministic** (should-fix): `_ms` and `_ms_by_{agent}` dropped; the
  feedback has `ms` and `stageMs`.
- **An agent opened that took no turn was `facts-missing`** (should-fix): 0, seeded from
  `agent-opened`; one never opened stays `facts-missing`.
- **What a turn counts was unsaid** (should-fix): a message's turn (`cause`) is not its agent's;
  nudges are inside their turn; by name over call paths and attempts; said in `cases.md`.
- **A pre-15 trial and an empty one looked alike** (should-fix): absent `runFacts` errors a key's
  run fact with `kept before the lab read run facts; run it again`.
- **`run-logs.ts` was outside the reuse key** (should-fix): in `LAB_SIDE_FILES`, tested.
- Nits: `TURN_OUTCOMES` checked against the contract's outcomes both ways at compile time; the
  trial schema's `runFacts` names `^_`, others refused; `EXPECT_VERSION`'s comment; the task's
  line in "14 to 18"; the name rule in `cases.md`; the cli tests assert each case's outcome, and a
  fake log with `agent-opened` proves the 0; task 14's design and notes read as the review left
  them.

### Task 14's notes

- Built: `lab/run-logs.ts`, a pure reader of `awf logs --json`'s turns and compactions (agent,
  stage, outcome, times), which task 15 can give `observe`; `harnessStop` in `blame.ts`, applied
  in `trial.ts` to the logs text the marker search already fetched; `errored.by: "harness"`,
  broken for the exit (5), counted in the report's errored line; `c.require` in `env/case.ts`,
  failed through `Trial.fail` as `precondition`; the streak in `runPasses`; `stopped:
  "precondition"` on the run record; `PRECONDITION_STOP` and `preconditionFailure` in
  `outcome.ts`, which the report and the loop name; the loop's `feedback` now returns the
  workflow's trials and a line for each of the rest.
- Decided while building (as the review left it): the harness's blame applies when the run's
  last settled turn ended `blocked` or `failed` and then the body failed or the workflow stopped
  itself (`wf.stop`); not on the body's timeout or an `error` fact, so `blame` says where a
  `workflowError` came from (`erred`). Compactions don't count. A turn line holds no reason of its
  own, so the reason is the agent, stage and outcome, then the run's reason as the trial's
  `workflowError` has it. A reach problem (the dataset's) wins over the harness's.
- A precondition stop exits 3 over a 5 only when every broken trial failed a precondition
  (`budgetExit` lifts only a 0); a failed case (1) and the lab's (4) still win
  (`exitCodeOf`'s `preconditionStop`). The streak counts cases, not trials. The run record keeps
  no reason: the report and the loop read the trial that ended last of those that failed one
  (`at` + `ms`).
- `c.require` gives back what `check` returned. A failed one that `setup` caught still errors
  the trial, before the body. Called outside `setup`, it errors as the dataset's, code `threw`.
- The loop logs a header and a line each, up to ten, then `and {n} more: awf-lab report {run}`.
- `--final` stopped on its preconditions records no final check and exits 3, so the next is not
  counted as asked again; the design named only the loop's tries.
- The boundary checker read `c.require(` as a computed `require(`: it now skips a member call,
  but not one on a loader (`import.meta`, `module`, `globalThis`, `global`, `self`,
  `process.mainModule`).
- After the review (below): the harness is blamed only when the run's last settled turn ended
  `blocked` or `failed` and then the body failed or the workflow stopped itself (`wf.stop`, as the
  build trials' harness faults ended); never on the body's timeout or an `error` fact, so
  `blame` now says where a `workflowError` came from (`erred`). A lost login on that failed turn is
  the provider's (`login`, tried again) when the workflow's error or stop quotes the turn's
  reason; the turn line holds none, so a workflow that drops it leaves it the harness's. The
  streak counts cases, not trials: one case failing in both columns or every trial goes on. A
  precondition stop exits 3 over 5 only when every broken trial failed a precondition. A
  comparison's stop never overwrites one already made. `c.require`'s promise is handled inside,
  and `state.precondition` is read again after the body and after `observe`, and before `threw`
  in setup's catch. A try whose incumbent has no trial the workflow's runs no proposer (exit 3).
  `run-logs.ts` stays in `lab/`: `format/` is what the lab and the trial's process share, and
  this reads awf's output, which only the lab does.
- Open: a reused trial doesn't count toward the streak.

### Task 14's review

Two reviewers on `bed1cfc3`. Fixed, each with a test:

- **The boundary checker's lookbehind let `import.meta.require(…)`, `module.require(…)` and
  `globalThis.require(…)` through** (must-fix): `extractImports` is as it was (a member call with
  two arguments never matched it), and `hasUnresolvedDynamicImport` skips a member call unless its
  receiver loads modules.
- **Any blocked or failed turn in a run blamed the harness** (must-fix): only the last settled
  turn does, and only for a body failure or `wf.stop`; the body's timeout and an `error` fact stay
  the workflow's.
- **The proposer's feedback had a stopped trial's outcome and no reason** (must-fix): it carries
  `stopped`.
- **A login lost mid-run read as the harness's** (should-fix): the provider's, `login`, when the
  ending quotes the turn's reason; said in `cases.md` where the record can't tell.
- **A precondition stop exited 3 over any 5** (should-fix): only over its own failures.
- **The streak ran over trials** (should-fix): two cases in a row; tested with two columns and
  `concurrency: 2`.
- **A comparison's stop could overwrite a precondition stop** under concurrency (should-fix).
- **`c.require` escapes** (should-fix): an un-awaited one was an unhandled rejection and was never
  read after `setup`; a caught one before setup threw read as `threw`.
- **A try with no trial of the workflow's ran the proposer on nothing** (should-fix): it ends the
  command undecided, exit 3, naming `awf-lab report {run}`.
- `run-logs.ts` is named in `packages/lab/AGENTS.md` and stays in `lab/`; `docs/status.md`'s 044
  lines and `CHANGELOG.md`'s line are current. Nits: the loop's "not the workflow's" line is one
  text in code and `cases.md`; `awf-lab loop {name} again`; the stop line names the precondition
  once; `c.require("late") belongs in setup, not observe`.

### Task 13's notes

- autoresearch took `lib/review/` (formats, fixtures, matching, voting, metrics, the judge's
  checks), `scripts/collect/` (`collect`, `draft-key`, the fixtures workflow, `verify-set`) and
  `variants/variant.ts` (`defineVariant`); its scorers, the scripts that read the review lab's
  results, both review `awf-lab.json` files, and the oracle and comments variants, which read the
  key a trial may not, are gone. Its tests (84) pass and air-1 ran a trial on `/1`.
- awf: `src/review/`, its 18 schema files, `@agentswf/lab/review` and `@agentswf/lab/compare` are
  gone; `retired.ts` refuses each retired command and flag with what replaced it, and
  `config-file.ts` each retired `awf-lab.json` field; `/0` records are named and left out, `/0`
  labels stop the command. `run-sandbox`'s live check drives its probe with `awf run --sandbox`
  directly, passing live ($0.04); its stale check counted a JSON refusal as a record.
- The proposer's effort levels lacked `ultra`; the harness test found it once it pointed there.
- The mail project's `evals/awf-lab.json` (`mini-workflows`, branch `evals`) is still `/0`, so it
  is refused until its kind is `awf.lab-workspace/1`: the person's to change.

### Review of tasks 10 to 13

Two reviewers, architecture and correctness, on `8642a47e..21bca0e8`. Resolved:

- **A loop's boxes read the workspace's keys** (both, must-fix): a copy's awf resolves into your
  checkout, whose `examples/` the box was given whole, while the keys hidden were the copy's. Both
  boxes now hide the workspace checkout's keys, history, ignored files and `hide` paths as well as
  the code folder's; the box reads no awf `examples/` and never the home folder or above it. An
  srt test reads the workspace through a given path and must be refused its key.
- **The cap could be crossed, and a cut lost spend** (must-fix, should-fix): a try's spend is now
  summed from records kept as it goes (`runs.json`, the runs it started, priced from the store;
  `proposer.jsonl`), the cap is checked before the proposer and before the try's run, and a try
  the cap stops is left undecided. A run's last trial may still cross the cap, as `--budget` does
  everywhere.
- **A resume's `--budget` was ignored** (both): a different one sets the cap, kept in `cap.jsonl`.
- **`--final` spent uncapped** (both): it needs `--budget`, and runs under the loop's `--param`,
  now in `loop.json` and compared on resume. A loop refuses `--tags`, `--against`, `--vary`,
  `--failed`, `--fresh` and `--holdout`.
- **Code outside git escaped the scope check**: a try with anything git doesn't see but the
  linked installs is refused.
- **`/0` labels dropped silently**: they stop the command, named.
- **`awf-lab.json`'s retired fields** each name where they went; **`@agentswf/lab/compare`**, the
  retired comparison-file API, is no longer published; **`hide`** is in the reuse key; retired
  names are looked up as own keys, so a loop named `constructor` is no retired command; the loop's
  and the label's records have published schemas; the story, ADR 0003, two dead links,
  `testing.md` (the box's srt test) and the holdout schema's text are current.
- **The proposer's bundle quotes tuning keys**: kept, and said so in `cases.md`: the tuning
  cases are what it learns from, and the scope check refuses copying them; a holdout never
  reaches it. The paste check is sure from about fifty characters, as `cases.md` now says.

Settled with the person after the review:

- **A boxed run says so**: `run.json` and the run's record carry `boxed: true`, and `awf runs`
  shows "boxed by its caller", so its agents never read as the host's.
- **A loop runs from the project that uses awf**, as autoresearch does: with `records` set, the
  loop's own files (not its code) go to `{records}/loops/{name}/`, each try's change as
  `change.patch`, and a store that lacks them builds the code again from the start commit and the
  changes, so a clone goes on with the loop. A loop started from uncommitted changes goes on only
  where it started; one of the same name started elsewhere is refused.
- **A stall stops the command, not the loop**: three tries that kept nothing end that `loop`
  command; run again, it goes on.
- **A run that printed no record**, a trial's or the proposer's, is priced from its folder
  (`awf runs {id} --json`).
- autoresearch's `bun.lock` names the new bin; the mail project's `awf-lab.json` is `/1`.

Still open: `"network": "any"` from task 10's plan is neither built nor needed yet.

### Task 12's notes

- `run` takes what a loop asks of it (`RunGiven`): the code folders, the reference first, in
  place of your checkout; the case order; each case's trials in every column before the next; and
  a stop check after each case. A run the comparison stopped is `stopped: "compare"`, which exits
  as the report does, not 3.
- A try's run holds the incumbent's reused trials of every case from its start, so the loop gives
  `compare` only the cases both columns ran.
- A try is committed as soon as the proposer answers, so a resumed try reads its change from that
  commit; a run the lab broke during stops the loop undecided, and it resumes with the try.
- srt lets a denied folder win over a writable one inside it, so the proposer's box hides the
  store around the try's copy and bundle (`hiddenAround`) rather than whole.
- The allowance wait moved to `shared/`, for both kinds; a case loop waits on the proposer and on
  any `harness/model` parameter, as it cannot see a workflow's own agents before they start.
- A comparison reads the numbers of the graders that decide a case, so the loop counts the
  dataset's graders as `report` does, never running one; it had counted none, and a dataset graded
  by numbers alone compared nothing.
- A try's code is its own, so a trial of it a resumed run reuses ran in the try's earlier run and
  counts toward the cap; the incumbent's reused trials do not.
- A `tricky` dataset in refund-desk, ten tuning tickets and two held out, for the live check: Haiku
  5.5 and 4.5 pass all but one, `whole-set` (Haiku 4.5 refunds a share of a set).

### Task 10's notes

- Two more small engine changes, inside the person's: `AWF_CONTROL_ROOT` moves the engine's
  socket root off `/tmp`, which the box denies; and where `ps` is forbidden (srt refuses a setuid
  program, as macOS's `ps` is), a process takes its own start time from its uptime.
- claude makes `/tmp/claude-{uid}` unless `CLAUDE_CODE_TMPDIR` says otherwise: the box sets it.
- The lab's share of the reuse key now covers `trial.ts`, `box.ts`, `folders.ts` and the runner:
  a live run reused a failed trial across a change to how trials start.
- Open: Docker as the box's second provider; `agentReach.webSearch` is not enforced in the box;
  a stored-login harness needs its one file given to the box.

### Live checks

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
- Environment: `srt` is installed under Node 22.20.0 only while mise selects Node 24; live runs
  put Node 22's bin first on `PATH`.

## Human review

Presented 2026-11-27. What is left is the person's: task 1's labels (and with them 3's live check),
6's live check, Q16 and Q17. Everything else is built, reviewed and verified. Task 6's check needs
a real run of each workflow first, and none is on this machine: the mail one reads and answers the
school inbox, with an AgentMail login its project lacks; a build is a run on the Workday tenant.

- **Built since the last review** (2026-11-27): tasks 14, 15, 17 and 18's resume half, each with two
  subagent reviews (architecture and scope; correctness and proof) and a round of fixes, recorded
  under "Task 14's review", "Task 15's review", "Task 17's review" and "Task 18's notes"; the
  factory rounds' findings, each with its disposition.
- **Decisions the session made, for the person to confirm or reverse** (under Decisions): harness
  stops are errored, not failed, so they never reach a proposer and exit 5; two different cases in
  a row failing a precondition stop a run (exit 3, only when every broken trial was a
  precondition); run facts are the lab's, read after the run, and only `expect` sees them, with a
  `{ min, max }` bound; a known answer lives in `key/answer/`, checked by `run --answer` and before
  a loop, by free graders only; the start's spread is advice that never stops a loop nor sets its
  trials; `--final` runs under the loop's trials and parameters.
- **Deviations from the task text**: task 15's `observe` does not get the run's events (the record
  is final only after the run); rounds are an agent's turns, since the engine refuses a stage
  entered twice; task 18's first idea (the host side outside srt) is rejected, as it would run
  proposer-written code unboxed (Q16).
- **Risks**: the answer check runs your checkout's `env.ts` while a resumed loop's tries run the
  start copy's; under `"sandbox": "workflow"` nothing catches a workflow copying a known answer; a
  lost login mid-run reads as the provider's only when the workflow's error quotes the turn's
  reason; tasks 14 to 18 ran live on refund-desk's stage cases only, not on a build.
- **Verified** 2026-11-28: `bun test` 3129 pass, 0 fail (with srt on `PATH`, so the box's srt
  tests ran); `bun run check` (Biome, tsc, boundaries) clean.

- [ ] Every task is complete and story-level verification passes (but the person's: 1, 3, 6, Q16, Q17).
- [x] Set the story status to `awaiting-human-review` and present the outcome, decisions, review
  findings and dispositions, verification results, deviations and remaining risks.
- [ ] Record the human's approval or requested changes here.

### The person's review, first pass (2026-11-28)

Made on main's older copy of this story, against design text since moved to
[`site/reference/awf-lab.md`](../../site/reference/awf-lab.md); each is set against what is built.

Changes asked for:

- **R1. `stages` takes a value**, or a function returning it (called when the stage is entered):
  `stages: { intake, explore }`. Built: functions only (`GivenStages`).
- **R2. No source scan for stage names.** A name in `stages` or `until` the run never enters,
  misspelt or skipped, is noted at runtime: "never reached {stage}", and an unused `stages` key is
  listed beside unused mocks. The scan breaks on dynamic or imported names. Built: the scan, and
  `stage-missing` errors the trial.
- **R3. `c.http.allow(host)`**: a case lets one host through to the real `fetch`, for live hosts
  that differ per case and come from `input.json`. Built: `realHosts` in `dataset.json` only.
- **R4. A refused engine host says to list it in `realHosts`**, which unblocks the dataset at once.
- **R5. A module that only reads `process.env` when it loads**: `setup` sets `process.env`,
  `await import`s it and passes it to `c.mock`, keeping strictness and types; `mock.module` only
  for a module that does more. A documented pattern; to check that it works as written.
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
- [ ] Only after explicit approval, mark the story `done` and update `Stories at a glance`.
