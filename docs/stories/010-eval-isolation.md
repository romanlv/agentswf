---
id: "010"
title: Count a review trial only when its reviewer could not see the answer
type: story
status: done
---

# Count a review trial only when its reviewer could not see the answer

A score means something only if the agent couldn't look the answer up. `awf run --sandbox {file}`
puts every agent of a run in one sandbox the operator names and refuses a workflow's own
([Sandboxes](../../site/guide/sandboxes.md)), and `awf-lab` gave each review trial one holding the
frozen checkout and the request. The design is [`evaluation.md`](../design/evaluation.md).

**Replaced in the lab.** Since [story 044](044-cases-for-a-workflow.md) and [story
046](046-workflow-in-a-box.md) the lab runs a whole trial, the workflow's code included, in one box
with `awf run --in`. The review checkout is restored by the data repository's own `target.ts`. `awf
run --sandbox` stands as built.

## Decisions

- **Isolation belongs to the setup, not to a check after each trial.** The first build had each
  workflow sandbox itself while the lab read every record afterwards. Every workflow repeated a
  flag, and a check that must run after every trial means the setup doesn't hold the property.
- **The run's sandbox opens before the workflow starts.** Opened lazily, a missing srt or a docker
  daemon that was down failed a run that had started, and the lab stored that as the variant's
  failure and reused it.
- **A workflow's own sandbox is refused, not narrowed to fit**: no workflow needed it, and the
  providers don't nest.
- **It covers agents, not the workflow's code**, which runs on the host and could read the key. That
  is fine while people write the workflow and not when an agent does; `awf run --in` covers that.
- **The environment is configuration, not a flag**: two runs of one variant could otherwise measure
  different things, and a report would mix them.
- **The setting is recorded, not what it resolved to.** A new default docker image goes unnoticed,
  so whoever must pin the image names it.
- **No canary run before each evaluation.** It would re-prove what the providers' conformance suite
  and evals prove. The check on a new machine or a new srt is `bun run eval sandbox-srt
  run-sandbox`.
- **The reviewer's repository is laid out as its clone was**: head on `review`, `origin/{default}`
  at the MR's base, no remote and no reflog. So `git diff origin/main...HEAD` is the change under
  review.

## Measured

2026-09-29. Costs are list price.

- **Experiment 1**, what a restored checkout holds: every object is reachable from head (109,699 and
  111,997 objects on two cases), one ref, no remote, no reflog, nothing naming the case. 2.7 s each.
- **Experiment 2**, a reader sandbox under srt: an agent read the checkout, its history and the
  request, and was denied a sibling trial, `$TMPDIR` itself, the key, the clone, harness state and
  `https://gitlab.com` (proxy 403).
- **Experiment 3**, the same under docker: everything denied alike, but the request at
  `/var/folders/…` was not found. **Docker mounts a path by its real name only**, so scratch folders
  use real paths.
- **Experiment 4**, the clone layout on three real cases: `origin/main...HEAD` gives the same diff
  as `{base}...HEAD`. In 2 of the dataset's 33 cases main had moved on, so the base is no ancestor
  of head and must be fetched too.
- **Experiment 5**, other workflows under a run sandbox: all ran unchanged but those that open their
  own. A sandboxed claude needs `CLAUDE_CODE_OAUTH_TOKEN`.
- **Experiment 6**, a probe in a trial-like sandbox beside a decoy key: denied `~`, `~/.awf/runs`,
  `~/.codex/sessions`, the decoy and writing the checkout; it could write its temp directory.
  **Experiment 8** repeated it under docker with the same denials.
- **Experiment 7**, awf-lab on real cases: one trial failed "agent settled without an accepted
  result". `claude-haiku-4-5` wrote the result command out as text instead of running it, a model
  failure and not the sandbox's.
- git inside srt prints Apple's shim complaining that it can't write its cache in the denied temp
  directory. git works, but an agent reads the noise.

## Left out

- A provider's open takes no signal, so stopping a run waits for a slow one, such as a docker pull.
- An MR aimed at a branch other than the default is laid out under the default branch's name; the
  diff is right.
- A ceiling a workflow's own sandboxes fit under: [`permissions.md`](../design/permissions.md).
