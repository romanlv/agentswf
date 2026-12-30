# Status

What is open. What runs is on [agents.wf](https://agents.wf) and in the
[changelog](../CHANGELOG.md); every story and its status is in
[`stories/README.md`](stories/README.md); [`foundation.md`](foundation.md) is the argument behind the
shape.

## Next

The aim, set 2026-11-02: someone can use agents.wf seriously and get value from it, as the site
promises: durable runs, an engine that handles a quiet or hung agent, a run that parks with no
process left. The autoresearch loop is a long-term bet, and security edge cases wait. Priorities are
in [`stories/todo/README.md`](stories/todo/README.md#priorities). The P0 is
[story 047](stories/047-reap-crash-leftovers.md), a draft: a later awf ends what a dead one left
running. Its open questions are the owner's.

Of the stages in `foundation.md` §12, D, 0 and 2 are done. Open:

- **1, the harness stands alone:** no standalone command is accepted yet.
- **3, measure and run something real:** E4, concurrency, is not run
  ([`concurrent-agents`](stories/todo/concurrent-agents.md)).
- **4, messaging, composition, durable runs:** a workflow calling a workflow and a checkpoint that
  stops dispatch are not built.

## Built, and not checked live

- A pane in a named workspace and tab, and `front` (story 039).
- A real case of an event workflow run end to end on live agents (034's task 9), and the watcher's
  keep-alive case in Slack (036).
- Whether cron or launchd finds a harness's login (049).
- For an agent that answers people (051): giving up after the fifth failure, a real usage limit, and a
  login that expires mid-turn.
- A coordinator held by an app or an existing host (032's M2 and M3,
  [`coordinator-app-trials`](stories/todo/coordinator-app-trials.md)), and `awf logs` page sizes on
  a long run (028's M2).

## Known gaps

- On Linux the only sandbox is docker: awf refuses srt there, which does not yet hold what awf
  asks of it (X24, [`linux-host-sandbox`](stories/todo/linux-host-sandbox.md)).
- An agent opened without a sandbox runs with the operator's authority, and a sandboxed one still
  spends the operator's login, which a refresh in its copy may rotate (X13). The harness-level
  permissions are designed, not built, but for a sandboxed claude's prompts, which are off
  ([`design/permissions.md`](design/permissions.md)).
- Nothing limits how many agents run at once, and E4 has not measured how many hold. `awf-lab run --concurrency` runs trials in parallel
  on the operator's say-so (`concurrency` in the local file).
- A headless turn killed mid-request, by its 60 s grace after answering or by a follow-up that
  stopped waiting, loses that request from its usage. At run end the runner waits up to 10 s for it
  instead.
- An agent its host cannot run (a cursor in a sandbox) is refused only when it opens, possibly after
  other agents have spent. pi's billing is inferred from its `auth.json`.
- An `awf-lab` trial in the lab's box (`sandbox: { by: "lab" }`) reaches only the models' hosts
  and the hosts its `network` names, so generated workflow code can send a carried-in login only
  there. With `by: "workflow"` the workflow's own code runs outside any box, with an open network.
- A box `awf run --in` made is left in `~/.awf/boxes`, its copied credentials with it, when the
  outer awf is killed hard; nothing reaps it yet
  ([story 047](stories/047-reap-crash-leftovers.md)).
- A sandbox confines an agent while it runs; what it wrote in a writable path is the operator's to
  review before host tools run there. A repository's hooks are kept read-only, but not what they
  run from the worktree (`node_modules/.bin/…`, a hook manager's config). Under docker on a
  case-insensitive macOS disk, a case variant of a protected file's name (`.git/CONFIG`) gets past
  its read-only mount; srt refuses every variant
  ([`sandbox-host-protection`](stories/todo/sandbox-host-protection.md)).
