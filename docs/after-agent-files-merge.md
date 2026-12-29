# After merging `agent-files`: what to put back

Temporary: delete this file once everything below is done.

This branch is main at `37863c81` without PR #10 (`528a9104`). `agent-files` has #10 back, redesigned, but
from before main's later commits. Where those commits edited what only #10 has, the merge takes the older
copy and **reports no conflict**.

**Don't release this branch before the merge.** #10 also had a fix story 051 relies on: `waits.ts` asks
`parking.idle()` again under the lock before it parks. Without it, a run can park with a person's message
unanswered: about 1 run in 10 of "a message that finds the agent in a message operation is answered once that
ends", in `participant-answers.test.ts`, and none with the line back. `agent-files` has it.

## 1. Edits git won't mention

- [ ] Restore them. In the merged tree, from the repository's root:

  ```sh
  git diff -M 528a9104 37863c81 -- \
    docs/adr/0017-agents-defined-in-files.md \
    docs/stories/048-agent-definitions.md docs/stories/050-agent-definitions.md \
    docs/stories/049-schedules.md \
    docs/stories/todo/run-chat.md docs/stories/todo/top-to-bottom-workflows.md \
    examples/branch-review/reviewer.md examples/branch-review/workflow.test.ts \
    examples/qa/workflow.test.ts \
    packages/definitions/AGENTS.md packages/definitions/package.json \
    tests/definitions.test.ts | git apply --index --3way
  ```

  Tried on `agent-files` at `5a1b7ae6`: it applies with no conflict. It brings back:
  - `examples/qa/workflow.test.ts`: the tests wait for the question, not the clock.
  - `examples/branch-review`: the newer model.
  - `packages/definitions/package.json`: version 0.6.0. Then run `bun install`, for `bun.lock`.
  - Story 048 renumbered to 050, and the links to it in the other files.

- [ ] Restore what this branch took out of files that main keeps, as it only means something with #10. All of
  it is in `37863c81`:
  - `tests/properties/times.property.test.ts`: the property "a timetable is at its latest time passed, or
    else its first to come", and its import.
  - `packages/engine/src/run-policy/answers.test.ts`: the test "a repeat that comes at a retry's time takes no
    retry".
  - `CHANGELOG.md`, Unreleased: "A `wf.every` that fires at a retry's time no longer uses that retry up."
- [ ] `docs/stories/README.md`: the merge brings back agent definitions as story 048. Take the entry from
  `37863c81`, where it is 050 and `awaiting-human-review`.

## 2. Conflicts to take care with

The merge conflicts in 11 files, most of them two additions side by side: keep both.

- [ ] `run-policy/waits.ts`: a retry is used up only by a time that isn't a repeat's. Keep
  `if (since === undefined) answers.takeTime(due)`; the test above checks it.
- [ ] `waits.ts` merges with no conflict; see that `if (!parking.idle()) return false;` is there.
- [ ] `CHANGELOG.md`: #10's entries were released in 0.5.0, so they go under 0.5.0, not Unreleased.
- [ ] `docs/status.md`: story 050's entry goes back, above 051's.
- [ ] `packages/agentswf/package.json`: version 0.6.0, with `agentswf/definitions` in the description.

## 3. Check

- [ ] `git diff 37863c81` shows the redesign and nothing else: no later work of main's removed.
- [ ] Compare with the redesign put straight on main, #10 never reverted, which loses nothing. The files that
  differ should be only those you settled by hand, and this one:

  ```sh
  git diff --stat $(git merge-tree --write-tree --merge-base=528a9104 37863c81 agent-files | head -1) HEAD
  ```
- [ ] `bun run check`, `bun test`, `bun run test:harness`, and the site's build.
