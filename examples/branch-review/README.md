# branch-review: a reviewer in one file

A reviewer stays with a branch until it is merged. Each push gets a review, and what the author writes
back gets an answer. Between events no process runs, and the reviewer remembers what it found.

1. **[`reviewer.md`](reviewer.md)** is the agent: `on` lists the events that wake it, and each `do`
   names the section it is told then. Start here.
2. **[`workflow.ts`](workflow.ts)** is the code: it takes each event, asks the reviewer, and posts the
   answer. It holds no prompt.
3. **[`workflow.test.ts`](workflow.test.ts)** plays a push, a comment, a second push and the merge on a
   scripted agent, for free.

To have it look for something else, or run on another model, edit `reviewer.md`. The workflow doesn't
change.

## Try it

From the repository's root, logged in to codex. A review of a small change took under a minute, at an
estimated $0.05.

```sh
W=examples/branch-review/workflow.ts

bun awf check $W        # reads reviewer.md against the code; starts no agent

# a push: starts the run
bun awf emit --target $W --id demo branch.pushed '{"base":"HEAD~1","head":"HEAD"}'
bun awf inbox branch-review/demo          # the review, once it is done

# a comment: wakes the same reviewer
bun awf emit branch-review/demo author:reply '{"author":"sam","text":"Which finding matters most?"}'
bun awf inbox branch-review/demo

# the merge: ends the run for good, so use another --id to try again
bun awf emit --target $W --id demo branch.merged '{"head":"HEAD"}'
```

Misspell an event or a `{placeholder}` in `reviewer.md`, and `awf check` says where:

```text
examples/branch-review/reviewer.md:5: unknown event "branch.pushd"; did you mean "branch.pushed"?
```

The guide is [Definitions](https://agents.wf/guide/definitions). [`qa`](../qa/) goes further: three
agents and a message router, each in a file.
