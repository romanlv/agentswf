# Changelog

What changed for someone who runs workflows or writes them, release by release. Every package
(`agentswf` and `@agentswf/*`) shares one version.

An entry goes under Unreleased with the change that makes it, in one of: Breaking, Added,
Changed, Fixed, Removed. A Breaking entry says what to change. `bun run release prepare
{version}` dates the section, and `bun run release` publishes it as the GitHub release.

## Unreleased

### Added

- `wf.state(name, initial)` keeps what a workflow with `events` remembers between events, across parks
  and crashes, with no file of its own. A change made while handling an event is saved with the record
  that the event is handled, so a crash loses none and applies none twice. `wf.commitState()` finishes
  the event early, before hours of work for it ([State](https://agents.wf/guide/events#state)). `awf runs
  {ref} --json` shows it as `saved`, and `agentswf/testing` as `run.saved`. An older awf can't read a run
  that uses it.
- `agent.fresh` is true while an agent's session is new and has had no turn. A workflow that opens an
  earlier attempt's agent again can now tell when it got one that remembers nothing, as after a crash, for a
  mistyped key, or in any continue of a run without events, and skip the question or tell it more
  ([agent.fresh](https://agents.wf/reference/workflow-api#agent-fresh)). A run with events also logs when
  an agent an earlier attempt ran starts a new session.
- An agy agent runs in a sandbox, headless or in its TUI, on a copy of its Google login, with web search off
  unless `webSearch` is `true`. Under srt that agent, and no other, can open local ports and connect to
  whatever listens on your machine's localhost, as agy doesn't start without them. It is still refused in a whole run's
  box, `awf run --in` and `awf-lab`'s ([sandboxes](https://agents.wf/reference/workflow-api#sandboxes)).

### Changed

- A claude agent outside a sandbox always runs in claude's auto mode, where it took the default from
  your own claude settings, so the same workflow could edit files on one machine and not on another. A
  call that would ask for permission is refused and the turn goes on, where a TUI agent stopped at the
  question. awf says when claude left auto mode, as it does for a model or an account without it, and each
  turn in `output.json` has its `permissionMode`. `awf open` still asks you.
- awf no longer answers claude's folder trust question, which saved trust in your own claude config: a
  TUI agent isn't asked. MCP servers in a project's `.mcp.json` that you haven't decided on are off for a
  TUI agent, where claude's question about them held up its start.
- A claude agent whose own settings send its requests through a gateway may have most commands refused:
  claude's auto mode needs a check the gateway may not pass on. A result returned in flags still arrives;
  one returned as JSON is refused with the rest.

### Fixed

- A sandboxed claude TUI agent no longer stops at "Make auto mode your default permission mode?".
- An `awf-lab` trial in the lab's box that runs a cursor agent errors unless `sandbox.network.webSearch` is
  `true`. cursor keeps its web tools in any sandbox, and the trial record said web search was off.
- A turn stopped in a docker sandbox no longer leaves its processes running there. On Docker versions that
  don't give a `docker exec` a process group of its own, such as 29.10, awf's kill reached none of them until the
  sandbox closed.
- An agent that has answered no longer fails its run as `cleanup-unresolved` when synchronous workflow
  code blocks past the time its turn has to end. A turn still going then is stopped, and its answer kept.
- A headless agent stopped while its launch is still being prepared, as codex's is while the
  operator's skills are listed, is not launched. Its turn ran on after the run had stopped it, or
  after its session had closed; a pi or cursor fork could start the same way.
- `agent.compact()` works as the first operation of a pane agent that continues a session: one an
  earlier attempt left, or a fork. It failed at once with "there is nothing to compact before the
  first turn". `agentswf/testing` allows it too.
- A `wf.select` that is refused no longer keeps the names of its `wf.every` branches from a later one.
- A workflow file that throws an `AggregateError` is reported with that error's own message, and a
  `runtime` or a skill that isn't one says what it may be.
- What is wrong in a definition's file is told at its own line for a router's event named like a number or
  a boolean, such as `404:`, and for a placeholder with an escaped one of the same name above it.
- A question still unanswered when the stage that allowed its route throws ends there, and its asker is
  told. A person's stayed in `awf inbox` though `awf reply` refused it as `closed`, its asker waiting until the
  attempt ended; an agent was told to reply, and refused. A late reply is refused as `expired`.
- In `agentswf/testing`, a loaded machine that holds the test up for a second or more no longer fails the run
  with `cleanup-unresolved`, or calls it stalled.

## 0.6.1 — 2026-12-30

### Fixed

- A continue no longer forgets an earlier redo. After `--from-stage plan`, when that attempt and the
  next took a branch that skips a later stage, one that entered it again reused it, though it was
  made from the old plan. It runs again now.
- A `result` schema that requires a property it doesn't describe, with a name such as `toString`,
  gives the agent an error to correct from rather than failing on its answer.
- `awf logs --after` shows each event once when a harness, or two senders at once, wrote a line after
  a later one. It could show the late one again on every page, and never reach the later.
- With `answerWith` and two people's retries due at the same time, as after a crash, a
  `wf.at(() => person.retryAt())` select wakes for each. It woke for one, and a loop that answered
  only that one left the other's message waiting. A `wf.every` that fires at a retry's
  time no longer uses that retry up.
- A run with a docker sandbox is no longer failed with `agent cleanup exceeded … shutdown grace`, its
  containers left behind, when docker takes seconds to remove them: each open docker sandbox adds 15
  seconds to the time a run has to close.
- A lab case's `key.md` with a criterion that starts with `*` unquoted is refused with its line, rather
  than stopping the command with no file named.
- awf sees that a terminal agent took its prompt in when macOS, under load, never tells of the agent's new
  session file. It could go on waiting for it.
- A run that finishes just as its state is read is no longer called interrupted, as by `awf runs`, `awf wake`,
  or a `wait` of `agentswf/client`, which could return that of a run that had completed.
- A run whose `--timeout` passes ends `timed-out` even when the workflow calls `wf.stop` as its turn times out
  with it. It could end `stopped`, whichever came first.
- In `agentswf/testing`, a slow machine no longer has a scripted agent's answer count as missing, or a run
  about to park as stalled. A test of a run that parks is up to a second faster; one whose agent never
  answers can take half a second longer.

## 0.6.0 — 2026-12-24

### Added

- A workflow's agent answers the people who write to its run. Connect the participant with
  `answers: true` and call `engineer.answerWith(agent, (messages) => ({ prompt }))` after each wait:
  the agent gets the messages a thread at a time, and awf posts its answer, tries again after a
  failure, and keeps what is unanswered in the run's record, so a crash loses none and answers none
  twice. `engineer.answer(event, text)` settles one from code, and `engineer.retryAt()` is a select's
  branch ([People](https://agents.wf/guide/people#answering-people)). An awf older than this refuses a
  run that has used it.
- `awf runs` says of a run that returned how many messages it took and never answered.
- `ParticipantReply` takes `place`, `thread`, `link`, `code`, `earlier` and `files` beside `text` and
  `author`.
- `awf inbox --json`: a `post` that answers messages has `answers`, their event ids, and a new item,
  `settled`, names messages that needed no answer.
- In `agentswf/testing`, `answer("text")` or `answer(null)` answers a turn of `answerWith`, and
  `run.answersOf(key)` is what settled a participant's messages.

## 0.5.0 — 2026-12-22

### Added

- awf-lab's box reads more than your code: `sandbox: { read: [...] }` in `target.ts` names
  folders beside it, relative to `target.ts`, such as a sibling checkout. Each is read-only and
  hidden in as your code is: its repository's `.git` and a worktree's git directories, what git
  ignores, and every case's key and eval folder's grading files in it and in each repository
  inside it. Only with `by: "lab"`; a
  folder outside git, one git ignores, or one in a case or grading folder is refused. Part of what
  a kept trial must match.
- agy, Google's Antigravity CLI, is a harness: `harness: "agy"`, on any model `agy models`
  lists. It runs headless and in its TUI, resumes, forks, compacts with a focus, switches model
  and effort with `set`, runs `awf run --here`, and its usage is read from its transcripts and
  priced; `awf allowance` reads its quota. It needs a Google login (`agy login`). It is refused
  skills and sandboxes: its login is in the keychain, and it reads your skills under `~/.gemini`.
  A headless agy agent may `wfa send --await-reply`.
- A sandboxed agent can no longer write agy's project hooks and plugins (`.agents/hooks.json`,
  `.agents/plugins` and their `.agent`, `_agents`, `_agent` twins), which your next agy would run.
- An `awf-lab` case can run a workflow an event starts, which the lab used to refuse: `setup`
  returns `event: { runId, name, data, eventId? }` in place of `argv`, as `awf emit` sends it.
  The lab checks the event against the workflow's `events`, its `starts` and the event's schema,
  and the workflow gets it as `wf.started` and from its first wait, with `wf.runId` the id the
  case names. The trial is still a plain run, so it covers a phase that `stopAfterStage` ends
  before the first wait: a wait on a later event, or an agent with `keepAlive`, errors the trial
  at once, as the dataset's.
- `awf doctor [harness...] [--cwd {directory}] [--json]` checks what a run woken in the project
  would need of this machine, in the environment it would get, read by Bun in the project as at an
  attempt's start: no metered key set, each harness's subscription login, and the Herdr session
  `AWF_HERDR_SESSION` names when awf does not start it. A line for each check, with what to do
  about one that fails; exit 1 while anything is not ready. With no harness named, it checks those
  on the `PATH`.
- Schedules. A workflow's `schedules` starts a new run every so often or by cron, once
  `awf schedule add` turns it on, whenever something of yours runs `awf tick`; awf installs nothing
  that does. `wf.every`, or `repeat` in an agent's `.md`, does a task again and again inside a run,
  which parks in between. `awf schedule` lists, tries and turns off
  ([Schedules](https://agents.wf/guide/schedules)).
- Agents defined in files: `readAgent` from `agentswf/definitions` reads an agent's `.md`, which has
  the events it acts on, the prompt for each, and its runtime and skills. The events, what comes with
  each and the form of the answer stay in your TypeScript, and a name in one that the other doesn't
  have is refused at its line. `readRouter` reads a decision model's questions the same way
  ([Definitions](https://agents.wf/guide/definitions)).
- `awf check {workflow.ts}` says what is wrong with a workflow and the files it reads, without a run.
- `testWorkflow` takes `now`, a `Date` the test's clock starts at.

### Changed

- The `codex` alias runs `gpt-6.2-sol`: Codex retires `gpt-5.6-sol` on December 23, 2026. A runtime
  that spells out `gpt-5.6-sol` or `gpt-5.6-terra` should name `gpt-6.2-sol` or `gpt-6.1-terra`.
- Claude Opus 5.6 and Sonnet 5.6, GPT-6.2 Sol and GPT-6.1 Terra are priced, and GPT-5.6 Sol is at
  its current list price, $5 and $30 per million tokens.
- The docker sandbox's default image has codex 0.179.0: the one before can't run `gpt-6.2-sol`. The
  image has a new tag, so build it again with the command awf prints when it is missing.
- The `AGENTS.md` that `awf init` writes has your agent offer to draft an issue when awf gets in
  its way, and may mention that a star helps others discover the project. It files and stars
  nothing itself.
- `awf tick` checks, before it wakes a run, what the run's agents have opened before: their
  harnesses' logins and the Herdr session, as `awf doctor` does. A run that fails the check isn't
  woken and gets no attempt, so it doesn't reach `stuck` while that login is missing; the tick
  exits 1 naming the fix, and `--json` lists such runs under `notReady`. A run whose first agent
  never opened records no harness and is woken unchecked, and `awf emit` and `awf run --id` check
  nothing: a run started on a missing login still fails, and reaches `stuck` after three. Put
  `awf doctor {harness} &&` before a scheduled command that starts runs.

### Fixed

- A claude agent in a pane that is given skills gets its prompt again: claude 2.1.354 began asking
  whether to trust the skills folder awf adds, and the prompt was lost to the question.
- A cursor agent in a pane no longer sits on its first prompt until its deadline: with many agents
  starting at once, cursor could drop the Enter that submits it. awf now sees the prompt unsent in
  cursor's input and presses Enter again.
- A run that ends with many panes open is no longer failed with `agent cleanup exceeded 5000ms
  shutdown grace` though its work was done: the time to close its agents grows by a second for each
  pane still open.
- A codex agent in a pane keeps the model it was given: when Codex offers to replace a retiring
  model, awf answers to use the existing one, where the prompt used to accept the switch.
- awf-lab's refusal of a key's marker says a marker's words are lowercase letters only, with no
  digits; it used to call `verify-amber-f14` no lowercase words.
- An agent in a box (`awf run --in`, and every awf-lab trial) whose login check fails says why the
  box carried in no login for it, such as `CLAUDE_CODE_OAUTH_TOKEN` not set where `awf run`
  started, and that it may be set there or in the project's `.env`.
- `awf-lab run {dataset}` is still refused, and now says the form it meant: `awf-lab run --dataset
  {dataset}`.
- A claude agent in a pane starts again in a folder claude doesn't trust yet: awf knows the trust
  prompt as claude 2.1.354 words it.
- A workflow file that doesn't parse is told with its file, line and column, not only
  `Unexpected ;`.
- `awf tick` no longer gets slower with each run that has returned: over 5,000 of them it takes
  about a second, not most of a minute.
- A workflow with events that works in stages while another part of its code waits, such as one that
  listens to a chat while it tests, no longer parks between two stages, or while it posts to a
  participant, and leaves the rest undone until the next event. Work of your own between two stages,
  outside any awf call, is still cut off, as before.
- awf-lab's box no longer lets a trial read your repository's git history when your code is a
  worktree or a package of a larger repository: the git directories a worktree's `.git` names,
  and the repository's own `.git` above a package, are hidden as the code folder's `.git` was. A
  repository inside your code is hidden as your code is, its `.git` and what its git ignores, and
  a bare one whole. `GIT_DIR` or `GIT_WORK_TREE` in the lab's environment no longer changes what
  is hidden, and a trial whose code git can't list is refused instead of hiding nothing.
- A run that timed out just after a stage stopped on its agent's timed-out turn names that stage
  as where it ended, as it does when the deadline comes first; it used to name none.
- A woken run whose agent's login check fails says why it may lack a login its waker had: the
  attempt gets its tokens and settings from the project's `.env`, never from the shell, scheduler
  or reply that woke it. The error names that `.env`, or says there was none, and the login
  variables the waker had that the attempt didn't, by name. `awf help tick` states the rule.
- `awf allowance`, and `wf.allowance`, say why claude has no plan to read when it is logged in
  with an OAuth token from `claude setup-token`: its `/usage` shows no plan then, so the use is
  unknown, not none.
- A terminal-pane agent's turn ended by a dialog gives the dialog's question as its reason, such
  as `its harness asks: Do you want to proceed?`, instead of the word `blocked` again.
- An agent's answer saved while workflow code blocked the event loop, such as during a long
  `Bun.spawnSync`, is no longer failed with `result persistence timed out` and the agent redone:
  a bound that fires late gives the save another second first. The guide's
  Workflows page says to use async process and file calls.
- An attempt that fails with `cleanup-unresolved` says so once in `attempts/{n}.json`'s
  `reason`, not twice.
- A turn of the calling session under `awf run --here` that ends at a dialog gives the dialog's
  question as its reason, as a terminal-pane agent's does, instead of the word `blocked`.
- `awf-lab case new` that makes `evals/` in another folder than the one it ran in says where, and
  that making `evals/` here first keeps the cases beside the workflow.

## 0.4.1 — 2026-12-02

### Fixed

- An agent that answered gets 60 seconds to end its turn, up from 30, and one still going after
  that no longer fails its run with `cleanup-unresolved`: awf stops its turn, keeps the answer
  and goes on. The run still fails
  when the stop can't be confirmed, and a session you started yourself is never stopped. A turn
  stopped this way is logged as `release` with reason `stopped`.
- `awf-lab case new` with no `evals/` yet makes it in the folder holding `node_modules/agentswf`,
  where `@agentswf/lab` resolves, instead of at the repository's top.
- `awf-lab`'s check of a folder names the copy of the lab running when it is not the project's,
  such as a global `awf-lab` standing in for a broken `node_modules/@agentswf/lab` link, which
  it now calls broken instead of failing on it.
- A sandboxed claude agent in a terminal pane takes its first prompt when its folder's
  `CLAUDE.md` imports a file outside the folder that the sandbox reads. Claude asked whether to
  allow the import, the typed prompt answered no, and the turn failed with `prompt delivery could
  not be confirmed`. The sandbox's claude home now allows the import, as it trusts the folder.

## 0.4.0 — 2026-11-30

### Breaking

- `awf-lab`'s words are renamed, with no aliases and no converter for kept records: rename the
  files and fields below. The store's and the records folder's earlier runs, trials and labels
  are left out, and the next `run` runs anew.
  - `trial.ts` is `target.ts`: `defineTrial` is `defineTarget`, `TrialSpec` is `TargetSpec`,
    `TrialDefinition` is `TargetDefinition`, and `grading.ts` imports `import type target from
    "./target"` for `defineGrading<typeof target>`. A trial is still one run of a case. An eval
    folder still holding a `trial.ts` is refused, naming the renames.
  - `limits.run` is `limits.workflow`, and `--limit run=…` is `--limit workflow=…`.
  - `compare` returns a decision: `defineComparison`'s `compare` returns `{ decision, stop,
    reason, metrics }` (was `verdict`), and the `Verdict` type is `Decision`. A case keeps its
    verdict, and a grader its own.
  - In every record and `--json`: a lab run's id is `labRun` (was `run`, and `runId` in a loop's
    records and `report --loop`), and a trial's workflow run id is `trialId` (was `runId`), in a
    label too; `reused` is `{ labRun, column, trial }`. `compare`'s answer is `decision` (was
    `verdict`) in a try, a final check, the spread and `report --loop`, whose tries now carry it
    too; the report's `columns[].compare` is `{ decision, stop, reason, metrics }`, flat.
  - A try's kept, discarded, refused or failed is `outcome` (was `decision`), a final check's
    `incumbent` is `kept`, and `spend` is `estimate` in a try, a proposal, a final check, the
    spread and `report --loop`, as it is in a trial record.
  - Format kinds and schemas are `lab-` for `case-`: `awf.case-report/1` is `awf.lab-report/1`,
    and so on for every kind, and `schema/case-*.schema.json` is `schema/lab-*.schema.json`. A
    trial's workflow is named `lab-trial-{dataset}` (was `case-env-{dataset}`).
  - `loop run --rounds` is `--tries`, and `--dry-run --json`'s `rounds` is `tries`.
- A fork that takes longer than the engine's limit for one, a copied fork's activation included,
  rejects with a plain `Error` naming the fork, its parent and the limit, not
  `DeadlineExceededError`. `DeadlineExceededError` now means only a deadline someone set: the
  run's, a stage's or `parallel`'s, or the call's own `timeout`. Code that compared its `deadline`
  with `wf.deadline` to tell a fork's timeout apart no longer needs to; code that retried any
  `DeadlineExceededError` sees a slow fork as the fork failure it is.
- `awf-lab`'s box no longer shows a trial its own dataset's `shared/` in your code's folder:
  the trial reads it only in the built case folder, `trial.dir`, and only what its case gets. A
  `target.ts` that read `shared/` from the code folder reads it from `trial.dir`.

### Added

- A case's `key.md` may name what of the data folder's `shared/` it is built with: `shared:
  [policy.md, history/01.bundle]`, each a file or a whole folder. Left out, the case gets all of
  `shared/`, as before; `[]` gives none. Cases that share files but must each see only some of
  them, such as data up to the case's own date, name their part. A path `shared/` doesn't hold is
  refused when the cases are read.

### Added

- `awf-lab report --json`, and `run --json`, carry what the text says: `stop` (why the run
  stopped starting trials, and how many it didn't run), `code` (the reference column's folder,
  branch, commit, version, sandbox and limits), `sums` per column (median time and estimate per
  trial, the estimates summed, and the reused trials' and grading's shares, `reusedEstimate` and
  `gradingEstimate`), and `trialIds` per case.
  `runs --json` gives a run's `stopped` and counts known-failing cases as `knownFailing`.
- `awf-lab report --case` shows, for a failed trial, what each stage that ran returned, cut to
  300 characters, and the report ends with `detail: awf-lab report {run} --case {name}` when a
  case didn't pass. `report --md` gives each column's time and estimate per trial, and the total.

### Changed

- A `--vary` or `--against` plan estimates each column from earlier trials under its own
  parameters and version, grading's share included, and names a column it has none for: a dearer
  model is no longer priced as the reference. With one column, a version bump starts the estimate afresh. The plan names
  the parameters, `target.ts`'s defaults included, and says `every trial reused: nothing to run`,
  in `--json` as `nothing`.
- `awf-lab case new` writes the key with `draft: true`, so an empty stub is never graded, and
  writes `evals/.gitignore` only when it makes a dataset.
- `awf-lab score` with every grade current says so, without the report, and exits with the run's
  code; `--json` prints an empty plan.
- The report says `95% CI` before an interval, gives no `rates` lines for columns at one trial a
  case, leaves out the mean per case when it is the share
  passed, and, where no case came out differently in a column, says that alone. With columns,
  the medians are each column's, in its row. A history column comes with a legend.
- `awf-lab runs` counts a run's trials across its columns, says `stopped at --budget` for a
  budget stop, and counts verdicts as the report does. `config` labels each dataset's folders.

### Fixed

- A budget stop's exit line says `stopped at --budget; run again to go on`,
  and `report` exits 3 for it as `run` does.
- `awf-lab run --json` with no case to run prints an empty plan, `awf.lab-plan/1`, with the
  reason in `nothing`; a selection that matches no case is refused on stderr, as every refusal is.
- When git itself fails in the project, as in a worktree whose repository moved, `awf-lab` says
  `git check-ignore fails in {folder} (exit {n}): {git's error}`, with `git worktree repair` for a
  moved repository, instead of asking you to git-ignore the local file.
- `--limit run=…` and `loop run --rounds` name their new names, and `label --clear` on a trial
  with no label says so.
- A case edited during `awf-lab run` doesn't change the run's later trials: each trial copies
  the case as the run started. Each read your checkout as it began, so renaming an input file
  failed the trials after it.
- A pane read while its agent works no longer fails when Herdr refuses its history; awf reads
  the visible screen.
- A codex agent that exits on a refused turn, such as a usage limit, says why: the failure
  carries what codex printed last, where it reports it, instead of an empty reason.
- A Ctrl-C after a run's work is done no longer loses its spend: the end-of-run read finishes,
  within 20 s, and the attempt keeps its outcome. A second Ctrl-C still stops awf at once.

## 0.3.0 — 2026-11-29

The lab is on npm: `@agentswf/lab` runs a workflow on cases you wrote, with its services faked,
and grades every trial. `awf run --in` runs a whole run in one box.

### Breaking

- `awf-lab`'s files and commands are redone, with no converter: move each dataset by hand. The
  site's awf-lab reference has every field.
  - `env.ts` is `trial.ts` (`defineTrial`) and `grading.ts` (`defineGrading`); `graders.ts`,
    `dataset.json` and `awf-lab.json` are gone. `evals/awf-lab.config.ts` (`defineLab`) holds the
    project's settings, loops and datasets whose data is elsewhere, and the git-ignored
    `evals/awf-lab.local.json` this machine's, private datasets included. A case's files move to
    `input/`, the shared ones to `shared/`, and `holdout`, `tags`, `pass` and `draft` to its
    `key.md`; `kind` goes from every file.
  - `trial.ts` and every grader declare a semver `version`, and a kept trial is reused by it, the
    `agentswf` and lab versions, the settings and the case's input, never by a digest of the code:
    bump it when a change should rerun trials.
  - `compare` takes no `version`: `better.paired`, `better.mean` and `defineComparison` drop it,
    and the report says `compare, {column}:`.
  - `setup`'s `stages`, `until` and `keep` are `stubStages`, `stopAfterStage` and `evidence`'s
    `files`. A trial ends in a record, which `grading.ts`'s `facts(record)` reads in place of
    `observe`. A stage named but never entered errors the trial. `trial.mock` takes a name first.
    `setup` and `workflow` get a `Trial` (was `Case`): `http` is `mockFetch`, `json` is `readJson`,
    `text` is `readText`.
  - `sandbox: { by, provider, network }` replaces `sandbox`, `agentReach` and `realHosts`, and the
    lab's box is the default; `limits: { setup, run, after }` replaces `timeout` and
    `setupTimeout`.
  - `graders` is one ordered list of `defineGrader`, `workflowGrader` and `sentences`, each with
    `reads` where it applies; `sentences` replaces `judgeAgent`, `manual` replaces `onDemand`, and
    `score --grader` replaces `score --judge` and `--voters`.
  - `key/good/record.json`, from `case pin`, replaces `key/answer/` and `setup`'s `answer`, and
    `case check` replaces `run --answer`.
  - Commands are nouns and verbs: `capture` is `case capture`; `loop {name}`, `--final` and
    `--patch` are `loop run|final|patch {name}`; `-C {folder}` replaces `--config`. A loop is an
    entry of `loops`, holding its dataset, `brief` (was `--program`), `edit` (`allow` and `deny`),
    proposer, trials, params, cases and `spread`; those flags are gone, and `--budget` caps each
    command, not the loop. `config` and `report --loop` are new.
- `awf-lab` has one kind: cases for any workflow. The review kind is retired with its commands
  and flags (`show` is `report --case`, `list` is `runs`, `--scorer` is `score --grader`,
  `--baseline` is the reference column, `--comparison` is `compare` in `grading.ts`),
  `@agentswf/lab/review` is gone, and `@agentswf/lab/cases` is `@agentswf/lab`. The lab's records
  are `/1`: an older one fails its schema and is left out, never converted, so earlier runs drop
  out of history and are not reused.
- Headless claude runs on your Claude plan, as its TUI does, and its record reads `billing` from
  the login. `metered: true` is gone: delete it from every runtime. A workflow that still passes it
  fails to type-check, and a fork's runtime with `metered` is refused at run time.

### Changed

- `awf-lab run` runs a trial whose workflow threw again rather than reuse it, so a fixed bug shows on
  the next run without a version bump.
- `awf-lab` locks a project's store, not the machine: a `run` or `score` in one project no longer
  waits for another project's run to end. Two runs of one project still take turns.
- `awf` and `awf-lab` read the project's `.env`, the nearest from the folder you run them in up to
  the repository's root, for every name your shell doesn't export: a `CLAUDE_CODE_OAUTH_TOKEN` or
  `CURSOR_API_KEY` there now reaches every run of the project. Before, only `OPENROUTER_API_KEY`
  was read from it.

### Fixed

- `awf-lab -C {folder}` reads that folder's `.env`, as the command runs there; it read the
  shell's folder's.
- A `sentences` grader with an even `voters` is refused when `grading.ts` loads, exit 2; it used
  to error each trial's grade once the judge ran, after the trials.
- A project linked to an awf clone with `bun link agentswf` type-checks against its own
  `@types/bun`, at any version; it used to load the clone's too, and `tsc` failed on the
  duplicates. The README's Contributing section says how to link a clone.
- An attempt after a run's first, as a wake, `awf tick` or `--continue` starts it, says so in its
  first line: `awf: {workflow}/{id} continued · attempt {n} · watch: …`, no longer `started`.
- `awf runs` shows a running run's cost so far, read from its agents' sessions as they stand, with
  a `?`: a run held open for a warm agent showed no cost until its attempt ended.
- A spec naming srt on a machine where awf can't find or run it says what it looked for, and under
  which node, with the command that installs it: `npm i -g @anthropic-ai/sandbox-runtime`. It used
  to say only `not installed`, which after switching node versions didn't say why.
- A fork that runs out of its own minute says so: `the fork of agent {parent} as {key} took
  longer than 60s (deadline exceeded at …)`. It said only `Deadline exceeded at …`, as the run's
  deadline does. It is still a `DeadlineExceededError`, and its `deadline` is the fork's own, not
  `wf.deadline`.
- A run starts where `ps` is forbidden, as inside srt: the process takes its own start time from
  its uptime.
- A cursor agent logged in only by `CURSOR_API_KEY` passes the run's login check, which read
  `cursor-agent status` alone, and that ignores the key.
- A sandboxed pi agent runs from pi's own installer, whose launcher and releases sit in its state
  folder `~/.pi/agent`: the sandbox reads those two folders, not the logins beside them. Before,
  it read the whole folder, and srt refused it as exposing pi's state.
- `awf run --in srt` runs pi from its own installer, whose launcher and releases sit in its state
  folder `~/.pi/agent`: the box reads those two folders, not the logins beside them. Any other
  harness whose install holds its state is left out of the box, and only its agents fail, instead
  of every run being refused.
- cursor agents run in `awf-lab`'s box, on `CURSOR_API_KEY`, resumes included.

### Added

- `@agentswf/lab` is on npm, released with `agentswf` at one version:
  `bun add -d agentswf @agentswf/lab typescript`. It refuses an `agentswf` older than its own release.
- `awf-lab` runs a workflow on cases you wrote in a project's `evals/`, each built by its
  `trial.ts` with services faked, graded by `grading.ts` against its key's `expect`, its sentences
  or your own graders; compares columns (`--against`, `--param`, `--vary`) by the dataset's
  `compare`; runs a whole trial in srt, the lab's box; runs several trials at once
  (`concurrency`); and loops (`awf-lab loop run`), keeping a proposer's change only when
  better. The site's Evals and Autoresearch guides teach it, and its
  awf-lab reference has every rule. Each
  command takes only its own flags, and `awf-lab {command} --help` prints its own.
- `awf-lab`: a trial is errored by the harness (exit 5), not failed, when its workflow erred or
  stopped itself right after a turn that ended `blocked` or `failed`. A login lost on that turn is
  the provider's, and tried again. `await trial.require(what, check)` in `setup` names a
  precondition. A failed one errors the trial before the workflow runs. Trials of two cases in a
  row that fail one stop the run (`stopped: "precondition"`, exit 3). A loop stopped so resumes
  once it holds. Every errored or leaked trial, the dataset's too, is left out of the proposer's
  feedback, and the loop lists them.
- `awf-lab`: a key's `expect` checks the run's own path through run facts the lab reads from the
  run's record: `_turns`, `_turns_blocked`, `_turns_timed_out` and each other outcome's count,
  and `_turns_by_{agent}`, the turns the workflow started for an agent (0 for one opened that took
  none); a `_` name the lab doesn't derive is refused when the key is read, and `facts` may not
  return one. A number fact may be given a bound, `{ max: 3 }`, `{ min: 1 }` or both; a string is
  always an exact value. `report --case` and the loop's proposer show them beside the facts.
- `awf-lab case check` grades each case's known good record, `key/good/record.json`, with
  `facts`, `expect` and the code graders, and no `setup`, workflow or agent: a failing one is the
  case's to fix (exit 1). `case pin {trial id}` keeps a trial's record there. `loop run` checks its
  tuning cases so before it starts, and refuses one that fails (exit 2).
- `awf-lab loop` runs the start twice on the tuning cases before its first try (`spread.json`):
  the cases that came out differently go to the proposer as `unsteady`, and each try's reason
  says how many of the cases it moved on also moved then. `spread: false` in its entry skips it.
- `awf-lab loop run {name}` resumes from what its entry said when it started, kept in
  `loop.json`, and refuses an entry that changed since, naming each field; `--new` starts a new
  loop from the entry as it is now. `loop final` runs under the loop's `trials` and `params`.
- `awf-lab`'s report names, for columns that ran different cases (a `--budget` stopped the run),
  each one's cases not run; leaves out the pass and fail lines when no trial in any column passed
  or failed, as when every case is graded by numbers; and no longer repeats the runs whose
  records don't read, which `awf-lab runs` names.
- `better.paired`, undecided once its plan has run, says what more cases would do at the spread
  so far: about how many would pass the bound or show a guard within its margin, or that a
  guard's mean is past its margin.
- `awf run --in srt` (or `--in {file}`, a spec with `read`, `write`, `network`, `webSearch` and
  `hide`) runs the whole run in one box: the engine, the workflow's code and every agent. awf
  carries in each harness login you have, as a sandboxed agent's, and writes a refreshed token
  back after. The workflow's sandboxes are set aside, and `run.json`, the record (`boxed: true`)
  and `awf runs` say the run was boxed.
- `AWF_CONTROL_ROOT` moves the folder the engine's sockets are made in, `/tmp` by default.
- Gemini 4 Neon is priced, at Google's list rates, under each name cursor runs it by
  (`gemini-4-neon-low` to `-xhigh`).
- Claude Fable 5.2 is priced at its list rates.
- GPT-5.6 Sol and Luna are priced under the effort names cursor records them by
  (`gpt-5.6-sol-high`, `gpt-5.6-luna-high` and the like).

## 0.2.0 — 2026-11-23

Better tools for runs that wait on events: park, wake, and see what woke them.

### Added

- `awf park <run>`: the next event runs the current workflow file.
- `awf wake <run> [--timer <name>]`: fire a parked run's timer now.
- `awf logs --tool <name>` and `--grep <text>` filters; `--full` works on a page.
- `awf logs` shows the events that woke a run.
- `wfa -h`.
- `run.postsOf(participant)` in `testWorkflow`.

### Changed

- `awf tick` exits 1 when a run is stuck or unreadable.
- `awf runs` and `awf logs` show a run held only by warm agents as `parked`.
- `awf runs` lists every running run, not just the newest 20.
- `awf logs` shows why a stage failed.
- `awf logs --wait` past its 300s cap points at `--follow`.

### Fixed

- A sandboxed claude agent no longer gets `blocked` on a Claude Code safety prompt.
- `skills` work for a claude agent whose working directory holds the run's folder.
- A stuck `wfa` build fails the run after 60s instead of hanging it.

## 0.1.1 — 2026-11-09

### Added

- `awf run --quiet`: stderr only when a run fails ([#1](https://github.com/romanlv/agentswf/issues/1)).

### Fixed

- Claude stages failing with "prompt delivery could not be confirmed" ([#4](https://github.com/romanlv/agentswf/issues/4)).

## 0.1.0 — 2026-11-06

The first stable release.
