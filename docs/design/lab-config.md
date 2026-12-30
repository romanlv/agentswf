# Why the lab's files are shaped as they are

What a person writes to evaluate a workflow, `target.ts`, `grading.ts`, `awf-lab.config.ts`,
`awf-lab.local.json` and a case's folder, is documented in the
[awf-lab reference](../../site/reference/awf-lab.md). This is the reasoning. Built by
[story 044](../stories/044-cases-for-a-workflow.md).

It borrows typed config from Vitest, Playwright, Braintrust and Inspect AI; how a case runs kept
apart from how it's graded, from the OpenAI Evals API; and self-describing cases, from Harbor and
LangSmith.

## Principles

1. **Code is configured in code, and data is only data.** Anything that names a function, a module
   or a workflow is typed TypeScript, imported rather than named by a string. Cases are files and
   front matter, so a data repository holds no code and needs no install.
2. **How a trial runs is kept apart from how it's graded.** They change for different reasons, carry
   different versions, and in a comparison come from different checkouts: each column runs its own
   code and `target.ts`, and all are judged by the grading of the checkout that ran the command.
3. **The code points at the data.** A data repository never names the project it's for, or every one
   would need updating when the code moves.
4. **A case describes itself.** Holdout, tags and pass rule are in its key, so no other file lists
   case names.
5. **Versions are declared, not derived.**
6. **One precedence order, and each value traceable to its file.** A field that belongs to one level
   is a type error at the others.
7. **Strict.** An unknown field, parameter or flag is refused, never ignored.
8. **No format markers in files people write.** Types check the TypeScript, and a `$schema` the one
   JSON file. Records the lab writes keep theirs.
9. **Each run records its resolved settings.** A resume or a report reads them back, rather than
   working them out again from files that may have changed.

## Grading reads only the trial's record

A trial ends in a record: the result, the stages' values, the calls to its mocks, and what
`evidence` gathered while the world existed. Grading reads nothing else, so a week later `score`
grades it again without a run. Two rules follow:

- **`evidence` gathers and never grades.** Anything judged there can be fixed only by running the
  trial again.
- **A stubbed stage is kept apart from the workflow's own**, so a case's input can't be graded as the
  workflow's work by mistake.

A stage a case stubs or stops after, and that the run never enters, errors the trial as the
dataset's mistake: it is nearly always a misspelt stage, and a workflow's stages are named only as it
runs, so nothing can check them earlier.

## Versions

A kept trial is reused by its target's version, awf's and the lab's versions, its resolved settings
and the content of its case's input. **The lab never looks at the code to second-guess the version**:
only the person knows that a reworded comment doesn't matter and a reworded prompt does.

- **No checksum of the code.** Any edit, a comment included, would rerun every trial.
- **No checksum as a safety net either.** It misses what changes a trial outside the files, such as a
  dependency, an environment value or the model behind a name, and it flags edits that change
  nothing. A warning that's often wrong gets ignored.
- **No branch name in the key.** Every new branch and every merge would start with no kept trials, to
  prevent a rare collision. A pre-release tag that names the change (`3.3.0-tone-rubric`) does the
  same when the person wants it.
- **A case's input is matched by content, with no version.** A case is data with no one to version
  it, and the key, the one place a version could go, must never shape the trial.
- **`compare` has no version.** Nothing it decides is kept, so one left unbumped would only mislabel
  its verdicts.
- **A loop uses its own ids**, not the person's version: its copy and each try are new code by
  definition. A new loop's first run therefore reuses none of the person's trials, which buys a
  reference that is surely the code the loop copied.

What is left to the person: two checkouts that pick one version for different code share trials,
because the store is shared.

## What this keeps private

- Nothing in a data repository runs.
- Private names, paths and parameters live in `awf-lab.local.json`, which the lab refuses to read
  unless git ignores it. An untracked file isn't enough: `git add -A` would commit it.
- Records sit outside every repository, in the store, unless a dataset keeps a copy with its data.
- In the lab's box, a trial sees only its own case's input.
- A loop's try can't change how it's measured: `evals/`, the config and the local file included, is
  always out of its reach.

## Not taken

- **Workflows declaring their stages up front**, `defineWorkflow({ stages: { … } })`. It would type
  the stubs and `record.stages` and make a misspelt stage a type error. It is the only complete fix,
  but it changes the workflow contract, a published type, so it is left for its own decision.
- **Facts and the known answer as functions `setup` returns.** They only work while the world exists,
  so fixing how facts are read reran every trial, and the answer was a hand-written stand-in for the
  workflow that nothing checked. A known good record, usually a pinned trial, replaced it.
- **A judge set apart from the graders.** It's a grader that reads the key's sentences.
- **A grader named by its export's string**, in JSON or YAML.
- **Variants as a cross product in the config.** A comparison is a command, and the run records it.
- **A holdout list in config.** It goes stale, and puts case names in config.
- **Parameters per case in the key.** The key would then shape the trial, and it's the one file a
  trial must never see. A case's own values are input.
- **A store per dataset.** It would split runs, labels and the loop's lock.
- **A budget the loop remembers.** `--budget` belongs to one command; a loop's total is in its report.
