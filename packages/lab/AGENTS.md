# @agentswf/lab

Tools for evaluating workflows against cases with known answers, and for improving them. Its one
command line, `awf-lab`, is `src/cli.ts`; the rules for a dataset's author are the site's
`site/reference/awf-lab.md`, taught by `site/guide/evals.md` and `site/guide/autoresearch.md`, kept
current as it changes.

**The lab**, `src/` (story 044): `format/` (pure: the schemas of `target.ts`, `grading.ts`,
`awf-lab.config.ts` as the helper hands them over, `awf-lab.local.json` and `key.md` in
`settings.ts`, the strict key reader `key.ts`, the trial file, the env variables, the run, trial and
score records, and the loop's), `env/` (`@agentswf/lab` and the `fetch` preload: what runs in
a trial's own process, in the project), `loop/` (the loop's proposer, a workflow), `judge/` (the
criteria judge, a workflow, and its version), and `lab/` (the lab's side: the project, its config and local file and the datasets they and
`evals/`'s folders name in `workspace.ts`, the files read through the grade helper and checked in
`eval-files.ts`, datasets and cases,
`case new`, the checks before the first trial, the store under `~/.awf/lab/` and its lock, each trial's
folders and marker search, the reach check, `expect`, blame, the run's turns and run facts from `awf logs --json` in
`run-logs.ts`, verdicts, the report; grading in
`grading.ts`, shared by `run` and `score`, after `facts.ts` runs `grading.ts`'s `facts` on the trial record: a dataset's code graders through `code-graders.ts` and
the grade helper, grader workflows through `workflow-graders.ts` and a grade folder that
`gradeCase()` reads, and `score.ts`, which plans and grades kept trials again; the command line in
`cli.ts`, which parses and dispatches, its help, each command's flags and the exit codes' meanings
in `help/` (each command's text, which `usage.ts` reads the flags a command takes from, and the site includes) and `verdict.ts`, `run` in `run-command.ts`, `case check` in
`check-command.ts` and the known good records it grades in `good.ts`, `report` in
`report-command.ts`, `score` in `score-command.ts`, `case capture`, `case pin` and `label` in
`capture-command.ts`, `runs` in `runs-command.ts`, `config` in `config-command.ts`, what the commands share in
`command-context.ts`, the report a run ends with in `run-report.ts`, and how they write counts, money and time in `text.ts`; the loop in
`loop.ts` and `loop-command.ts`, its code copies in `loop-code.ts`, its records in
`loop-records.ts`). It names no word of one workflow's domain (`mail`, `review`, `finding`); the boundary
checker holds it. `lab/` is pure but for `box.ts`, `capture.ts`, `capture-command.ts`, `cli.ts`,
`code-graders.ts`, `command-context.ts`, `compare.ts`, `config-command.ts`, `criteria.ts`,
`dataset.ts`, `eval-files.ts`, `facts.ts`, `folders.ts`,
`git.ts`, `good.ts`, `grading.ts`, `inspect.ts`, `labels.ts`, `loop.ts`, `loop-code.ts`, `loop-command.ts`,
`loop-records.ts`, `record-copies.ts`, `report-command.ts`, `reuse.ts`, `run-command.ts`, `runs.ts`,
`runs-command.ts`, `scaffold.ts`, `score.ts`, `score-command.ts`, `store.ts`, `trial.ts`,
`workflow-graders.ts` and `workspace.ts`.

**What the rest builds on**, `src/shared/`: the process seam (`runner.ts`: a request, `awf run`'s
argv, starting this checkout's `awf` or a folder's own bin with a preload, record parsing),
the agent the lab starts itself (`config.ts`), the plan-window wait (`allowance.ts`), and the schema checks (`validate.ts`). It imports
nothing of the rest of `src/` and is pure but for `runner.ts` and `allowance.ts`.
`src/shared/compare/` turns two columns' per-case numbers into a decision:
`pairedComparison`, which `better.paired` wraps. It imports nothing, and is pure.

It is a consumer of the engine (ADR 0002): it may import `@agentswf/contract`, never a harness;
`awf-lab` starts workflows with a folder's own `awf run` and reads the record it prints. Agents
are used only where a step needs judgement: the criteria judge and a dataset's grader workflows,
and the loop's proposer.

Every file it writes in a format of its own has a TypeBox schema in `format/`, published as
`schema/*.schema.json`, and is checked before it is written and when it is read. After changing a
schema, regenerate `schema/` with `bun packages/lab/src/write-schemas.ts`. The records and the grade
folder's `grade.json` are `/1`; one that fails its schema is refused or left out, never converted.
The files a person writes carry no format marker: `target.ts`, `grading.ts` and
`awf-lab.config.ts` are read in the grade helper and checked against their schemas, and
`awf-lab.local.json` against `schema/local.json`, its `$schema`.

Datasets with private data live outside this repository, in their own project's `evals/`, which
links the package by name from a clone.
