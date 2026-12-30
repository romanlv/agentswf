# Evaluating a workflow

Why `awf-lab` runs a workflow on cases the way it does: who isolates a trial, what a case binds to,
and what was considered and left out. The words, files and commands are the
[awf-lab reference](../../site/reference/awf-lab.md)'s; why the files are shaped as they are is
[lab-config](lab-config.md).

## The environment belongs to the dataset, not the workflow

The first design left isolation to each workflow: every one took a flag and put its own agents in
sandboxes, and the lab read each trial's record afterwards and refused to score one whose agents
could reach past the case. It worked, and it had the ownership backwards:

- Every workflow repeats it, and one that forgets is only caught after it has spent money.
- It is checked after every trial, because nothing before the run guarantees it.
- What autoresearch should tune is the workflow, not its plumbing. Isolation is the same for every
  column, so a workflow is free to be anything.

Two steps followed. First the lab put a run's agents in one operator sandbox
(`awf run --sandbox`, [story 010](../stories/010-eval-isolation.md)). That covers agents, not the
workflow's code, which still ran on the host and could read the key. Now the lab's box holds the
whole trial, setup and workflow code included (`awf run --in`,
[story 046](../stories/046-workflow-in-a-box.md)), under srt. A dataset whose workflow opens its own
sandboxes says `by: "workflow"`: the lab then adds none, and checks the network after each trial
instead of enforcing it. A sandbox can't open inside another, so it is one or the other.

Decided, with the reasons that last:

- **One environment per trial.** No column's leftovers reach another.
- **Config only, no command-line override.** The environment is part of what a trial measures. A
  per-run flag would let two runs of one workflow measure different things, and a report would mix
  them without saying so. Inspect allows the override.
- **No canary per run**, a script that must be denied the key before the first trial. The box is
  opened by the engine and provider code that the engine's tests, the providers' conformance suite
  and the `sandbox-*` evals already prove. On a new machine or a new srt, the check is
  `bun run eval sandbox-srt run-sandbox`.
- **Grade elsewhere.** The key is never where the trial runs; graders read the trial's record.

## What others do

Surveyed 2026-09-29. Every agent-eval system with an environment keeps it away from the solver:

| System | Environment declared in | Built and torn down by | Answer kept away by | Isolation verified by |
| --- | --- | --- | --- | --- |
| Inspect AI | the task, overridden per sample or on the command line | provider hooks: once per config, then per sample | `target` stays in Python; the scorer copies tests in afterwards | construction; `network_mode: none` by default |
| SWE-bench | per-instance spec, as layered images | the harness | tests exist only in a separate evaluation container | construction, plus git history sanitised after a leak |
| Harbor / Terminal-Bench | the task directory: Dockerfile, `task.toml` | the harness | `solution/` and `tests/` outside the build context, copied in afterwards or run in a separate verifier | construction |
| METR task standard | `TaskFamily`: `install`, `start`, `get_permissions` | the runner | task code in `/root`, the agent a non-root user, network limited to the LLM API | construction |
| OpenHands | the evaluation script | the evaluation script | scoring is a separate step | construction |
| Braintrust, promptfoo | suite config and hooks | the suite | `expected` is passed only to scorers | no sandbox |

What carries over:

1. **Nothing surveyed asks the thing under test to sandbox itself.**
2. **By construction, not by inspection.** Where one leaked, they fixed the construction:
   Terminal-Bench 1 moved `solution/` out of the build context, and SWE-bench stripped remotes,
   branches, tags and reflog from the checkout
   ([#465](https://github.com/SWE-bench/SWE-bench/issues/465): agents ran `git log --all` and found
   the fix).
3. **An allowlist of what goes in,** not "everything except the answer". Terminal-Bench 1 leaked
   through `COPY . /app`.
4. **Network restriction is the default, and no override silently drops it.** Inspect loses
   `network_mode: none` when an author supplies a compose file of their own.
5. **An environment that can't be provided fails loudly** rather than running unisolated
   ([inspect_harbor #188](https://github.com/meridianlabs-ai/inspect_harbor/issues/188) scored
   zeros silently).

## A case binds to the task

- **A case names an input and judges the result, never a stage or an agent.** It may be older than
  every workflow tried on it, and one refactor would otherwise empty the dataset. How a workflow is
  handed a case is `target.ts`'s, in code.
- **A case is a spec first, and a run is one place it can come from.** A captured run returned an
  answer a person may have rejected: it is evidence for whoever writes the key, not a reference.
- **The run a case came from is never the baseline.** A run kept for going badly was partly unlucky,
  and the same workflow usually does better on its second try. Compare with the baseline's own
  trials.
- **A trial that a refusal ended is a failed trial.** Setting it aside would drop exactly the cases
  where the workflow behaved differently.
- **A handful of cases gives no verdict.** 16 review cases ended undecided, and resolving a
  difference of 0.1 took about 18.
- **Cases tuned on flatter.** They were picked for being bad and then tuned on, so a dataset names
  its held-out cases before tuning starts.
- **A part that scores better alone is not a better workflow.** A rule, not a measurement: parts have
  to be tuned together. A change found on one stage is confirmed on the whole workflow before it is
  kept.
- **Starting a trial from a captured stage value has a trap.** A stage's value is often an
  identifier: a branch, a worktree, an absolute path under the source run
  ([ADR 0011](../adr/0011-a-run-continues-from-its-stages.md)). Given to a live stage in a trial, it
  points at the person's real tree. Stub a stage only with content.

## Considered and dropped

Each comes back only with its trigger, and its own decision.

| Dropped | Why | Comes back when |
| --- | --- | --- |
| agents, tools and decisions answered per call from a recorded run, the rest refused | Whatever is live changes what every later agent is asked, so a recording is usable only upstream of the change, which stubbed stages cover. A delivered prompt is not stable between runs (launcher paths, call ids, scratch paths), so a match by what was asked either always fails or replays a stale answer silently, as E6 found. A live agent writes a tool's input, so a recorded one rarely matches | a workflow needs one agent of a parallel group measured with its siblings held; then a recorded host installed by `operator-runtime`, with its own ADR against E6 |
| providing a stage that isn't before the start point | It reverses ADR 0011's rule that every stage runs from the start point on, and gives a later stage a value computed from an upstream that no longer exists. Its one use, not posting a comment, is the sandbox's | — |
| the commit and a clean flag in `run.json` | A record every reader must know, for a fact that belongs in the workflow's own stage values; and the commit isn't the input of a workflow that reads a ticket | — |
| the tree written at each stage's end | Only needed to run a stage after one that wrote files | a workflow that writes is the one being tuned |

## Not built

- A captured run turned into a `testWorkflow` test: its agents' answers, decisions and tool results
  as scripts, so the code is checked against a real case with nothing live
  ([ADR 0006](../adr/0006-workflow-tests-run-on-a-second-composition-root.md)).
- What came in and what a person answered during a run, as part of a case's input.
- Criteria grown from what trials find.
- Rating a run as it ends, straight into a case with no key.
