---
id: "044"
title: "Run a workflow on cases you wrote, with its services faked, and get a score"
type: story
status: awaiting-human-review
---

# Run a workflow on cases you wrote, with its services faked, and get a score

A person writes cases, each an input and a key saying what a good result looks like. `awf-lab` runs
the workflow as it ships with outside services faked, grades each result, and exits non-zero on a
regression. The same cases compare two versions of the code or two settings, the person's labels
keep the graders honest, and an agent loop can change the workflow and keep what is better. It
replaced the review-only lab of stories 005, 008, 010, 011 and 013 (task 13).

What it does now is in the [reference](../../site/reference/awf-lab.md), taught by
[Evals](../../site/guide/evals.md) and [Autoresearch](../../site/guide/autoresearch.md). The files
and commands were designed in [`lab-config.md`](../design/lab-config.md) and built in tasks
22 to 31. `@agentswf/lab` is released with `agentswf`.

## What is left

Everything is built but these. The first two and the review are the person's.

- **Task 1. Whether a judge agrees with the person.** The person labels trials of the mail dataset
  with `awf-lab label`, including bad ones made on purpose, so a judge that always says "met" is
  caught.
  - About ten emails and thirty criteria, three trials each. The bad results come from worktrees run
    with `--against`, each with a prompt changed to break one kind of criterion: at least fifteen
    trials with an unmet `must` and fifteen with a violated `must-not`, each labelled needs-work
    with the criterion in its note. A third of the emails is set aside before any result is seen,
    and the judge's prompt is frozen before that third is judged.
  - Bars, by trial, on the other two thirds: the lab fails at least 80% of the needs-work trials of
    each kind, agrees on at least 85% of labelled trials, and fails at most 5% of the good ones.
    Splits of 2–1 over 10% mean rework the prompt. On the held-out third: at most one needs-work
    trial of each kind passed, at most one good trial failed, agreement within 10 points.
  - If the judge misses a bar, sentences leave the lab and keys hold `expect` alone.
  - The emails are real mail and stay in the mail project's private repository.
- **Q16. How a boxed loop reaches a signed-in browser** (task 18), below.
- **Task 3. The judge's live check:** on task 1's held-out part, the built judge gives the hand-run
  judge's verdicts, except where voters split.
- **Task 6. A past run becomes a case, on a build.** `case capture` is proved live on the mail
  triage. For a build: a fresh x-cli build, made in a throwaway clone so its merge doesn't land in
  the person's repository, captured and run as a trial. x-cli's older builds are in records from
  before awf 0.1.1, which the lab doesn't read.
- **Task 18. The loop on a workflow that drives a signed-in browser**, once Q16 is decided.
- **Task 30.** The mail triage's dataset was to move to the new files when it took the released lab.

### Q16

In the lab's box no browser starts: srt 0.0.80 grants no `mach-register`, and Chromium registers a
Mach port first. The saved sign-in doesn't reach the box either, since the home folder is hidden.
srt does allow Unix sockets, and a trial may be given one (`sandbox.network.sockets`). x-cli already
drives a Chromium on the host over one socket. Two ways:

1. **The trial in srt, only a browser outside**, started by the lab on a socket the box may reach,
   with the session file copied in. That needs new fields in `target.ts` for what runs outside and
   what is given. The browser is a door: boxed code can `goto("file://…key.md")` or any URL, so a
   key can be read and the session can leave the machine. It would have to be kept from your files
   and limited to the site, or that accepted.
2. **The trial in docker**, the box's second provider, not built. Chromium starts inside, behind the
   box's own network rules, and only the session is given in. Docker becomes a dependency of the
   loop, the browser must run in a Linux image, and it looks unlike the person's Mac to bot
   detection.

Rejected: the workflow's process outside the box and only its agents inside, since in a loop that
process runs proposer-written code, which could read any key.

To decide with it: whether the person's own session may go into a box that runs proposer-written
code; and a browser per trial (separate cookies, a start each) or per run (cheaper, state carried
between trials). Until then such a workflow is improved by hand with `--against`.

### For the person to confirm

Calls the session made while building:

- A harness's stop is errored, not failed, so it never reaches a proposer and exits 5.
- Two cases in a row failing a precondition stop a run.
- Run facts are the lab's, read from the run's logs after it ends, and only `expect` sees them.
- The start's spread is advice: it never stops a loop nor sets its trials.
- `loop final` runs under the loop's own trials and parameters.

Risks: under `sandbox: { by: "workflow" }` nothing catches a workflow that copies a known answer. A
login lost mid-run reads as the provider's only when the workflow's error quotes the turn's reason.

## Decisions

How cases are written and run:

- **Principle 8: files a person writes carry no format marker.** Types check the TypeScript, and
  `$schema` checks the one JSON file. Records the lab writes keep theirs. The other principles are
  in [`lab-config.md`](../design/lab-config.md).
- **A case's world is set up in code, as a unit test's is**, with `bun:test` mocks, and the workflow
  runs as it ships (2026-11-15). Rejected: fakes passed as arguments or a variant file per setting,
  which reach nothing an agent does; record and replay, since agents don't repeat requests.
- **Agents' own commands are checked, not faked** (Q9): a sandbox starts from nothing, so no network
  fake reaches them.
- **A service is faked whole, never in part.** A call that falls through to the real one reaches
  live data unnoticed.
- **`trial.mock` replaces every function a module exports, and an unfaked one throws** (R10). It is
  closer to `jest.mock(path)` than to Bun's `mock.module`, which leaves unnamed exports real (Bun
  1.4.0).
- **HTTP is faked by the lab's own `fetch`, no msw.**
- **One process per trial**, since mocks and `process.env` are process-wide.
- **Facts, not assertions.** A trial ends in a record, and grading reads facts from it, so a grader
  is fixed and run again without a trial. A setup that asserted would stop at the first failure.
- **Grade the result, not the path.** Run facts are for the keys that ask.
- **The unit of change is a folder of code** (`--against`), or a parameter compared in one folder
  (`--vary`, Q13). The lab never makes a checkout or installs for you.

How trials are judged:

- **Only the workflow's own errors fail a case.** The dataset's, the harness's and the provider's
  are errored apart.
- **A mixed result is `flaky`, not failed.** At 95% a trial, 12 cases at three trials pass every
  trial together about 16% of the time.
- **The judge decides by majority.** Voters on one model and prompt are correlated, and requiring
  all three to agree leaves most runs unclear.
- **"Better" is code, with presets** (Q14): `compare` in `grading.ts`. Without it, columns and no
  verdict.
- **A second judge is a `manual` grader** beside the deciding one, so its grades never mix with what
  decides.
- **Labels are on a trial, not a criterion**, given by command. A labels file was dropped: it needed
  syncing and couldn't be blind. A judge is unchecked until 10 labelled trials, 3 of them
  needs-work, so one that passes everything can't clear it on good ones.
- **Whether two columns differ is a sign test on the cases that changed**, not overlapping
  intervals.

Reuse, records and the box:

- **A trial is reused by a declared `version`** (task 23), with the lab's and `agentswf`'s versions,
  the settings and the case's input. A digest of the code came first: it discarded every kept trial
  when a note changed, and the module graph would miss prompts nothing imports.
- **One store per project** (Q12), found by the repository's first commit, so worktrees and loop
  copies share it. Records can also be committed, without agents' logs, since a grader's log can
  hold a key.
- **The lock is the store's, not the machine's** (2026-11-28). A run in one project held up a
  capture in another for hours, though they share nothing.
- **History is by case name** (2026-11-28). Editing a case doesn't clear its history; renaming it
  does.
- **One outer box for the whole trial** (Q10), with the workflow's own sandboxes set aside, since
  srt doesn't nest on macOS. awf makes it: [story 046](046-workflow-in-a-box.md).
- **Costly to change:** the names that pair kept results (case, dataset, grader, a criterion's
  text), the dataset layout, the exit codes and the files people write. The TypeScript shapes are
  still free to change.

The loop:

- **A known good record is checked before a loop spends** (tasks 17 and 25). It lives under `key/`,
  so the box hides it, and is graded by `expect` and code graders only: no agent, no cost.
- **A loop says before its first try when none could be kept** (task 19). `better.paired` needs 6
  won cases, and a try can win only a case the start doesn't always pass.
- **Failures are sorted by whose they are** (task 14), and only the workflow's reach the proposer.
- **Builds are tried on x-cli** (2026-11-28), not on workday-web, which is customised past the
  template: a dataset there tests that port as much as the build.
- **The lab is its own package**, with `agentswf` as a peer at the same version (task 20), rather
  than part of `agentswf`.

## Measured

Costs are list-price estimates.

- **Mail triage:** 21 trials, median 9 s and $0.003 a trial. The judge cost about 60 times the
  workflow it judged: $3.53 of grading for $0.06 of trials, three Sonnet voters a criterion, 36
  criteria, none split. A Haiku judge on 4 of those trials cost $0.08 and differed on none; which is
  right waits on task 1.
- **Capturing real mail** (2026-11-28):
  - A run keeps no email, only the prompt that quotes it, so `capture.ts` parses that back and is
    tied to its format. An attachment with no text layer is gone.
  - What isn't shown to the agent isn't in the prompt: without who an email was delivered to, four
    of five captured cases failed as the workflow's error.
  - Two emails can share a subject, so pair items in order.
  - A real mailbox holds the person's address, name, ids and login keys in links: scrub them before
    a case is committed.
- **The marker search** (M6): `git grep` over each of 13,700 commits took 182 s; reading every
  object once takes under a second and finds commits no ref reaches.
- **Reviews on the old lab and the new:** the same stored findings gave the same recall (0.60) under
  both graders, and precision 0.89 against 0.78: the Sonnet voter's own spread.
- **The loop on refund-desk's `tricky`:** every try was a tie on ten cases and discarded. `tricky`
  passes 9 of its 10 tuning cases, so no try there could be kept.
- **The loop on `air-1`** (Haiku 5.5, 8 cases, 1 trial): weighted recall +0.09 [−0.08, +0.26], won
  4, tied 3, lost 1, undecided and discarded; $0.11 for the proposer, $9.47 for trials and grading.
- **No live loop had kept a try** as of 2026-11-29.
- **Builds on workday-web** (three rounds, one trial a column): the baseline passed 4 of 7 at
  $25.16, and the prompt change tied it. Over 39 trials, about 10 h: the agents' thinking 3.7 h,
  their tool calls 3.8 h (the browser 2.2 h, 8 s a call), the workflow's own checks 2 h. Of ten
  misses, three were the case's, five the harness's, one the site's and one the workflow's, and each
  read as a failed build until someone read its screen.
- **Builds on x-cli:** twelve cases from its own history. A known answer came free: each real
  build's commit. One trial of `account-posts` failed as the workflow's when the site's rate limit
  hit the check that followed it; the next passed at $3.69 in 36 min.
- `srt` installed under one Node version is not on `PATH` when mise selects another.

## Left out

Known gaps, left until use asks:

- **M7.** How far one version's outcome moves between rounds on a build. One case passed in 75 min
  and later stopped in 6, unchanged. Each loop's `spread.json` measures it; no build's loop has run.
- History is keyed by the checkout's path on this machine. Labels are filed by dataset name, so a
  rename orphans them. Two machines claiming one run id in the same second read as one run.
- `case capture` looks for real runs in your checkout and the repository's top only, not where a
  workflow keeps its own awf home.
- An edit to `target.ts`, or to what it imports, during a run reaches its later trials; the case's
  data is kept as the run started.
- A failed trial's scratch folder goes with it, so its code can't be run again to see why.
- Nothing checks before the first trial that the harness logins a run needs are there
  ([`loop-next`](todo/loop-next.md)).
- A holdout too small for `loop final` to decide gets no warning.
- Docker as the box's second provider.
- A function in `target.ts` that builds the case folder outside the box, as the general form of a
  key's `shared`. Trials are reused by the built folder's content, and a restored git checkout isn't
  the same bytes twice.
- Faking an agent's answer inside a stage: a recorded answer goes stale. A whole stage can be
  stubbed.

Later, in the order it would pay off: grouping needs-work notes into failure modes, a workflow's
job; a workflow that drafts variations of a case; a shadow run beside the real one, its differences
becoming cases; labels per criterion; a queue or web interface for labelling, writing the same
record; and a provider's stop told apart in the engine's attempt record (M3).
