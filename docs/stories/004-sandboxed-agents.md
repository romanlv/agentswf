---
id: "004"
title: Run agents inside sandboxes the workflow opens
type: story
status: done
---

# Run agents inside sandboxes the workflow opens

A workflow opens a sandbox as an object, naming what it can reach and which provider runs it, and puts
agents in it, headless or in a pane. srt and docker were the first providers. It was built so that a
replayed reviewer cannot read the answers it is scored against.

The standing design is [`permissions.md`](../design/permissions.md). The experiments, cited here and in
the code as X1–X24, Y1 and H1–H6 (the story's Task 0), are in
[`sandbox-providers.md`](../findings/sandbox-providers.md). The guide is
[sandboxes](../../site/guide/sandboxes.md). Approved 2026-09-26.

## Decisions

### What this reverses

The first design had the workflow name an isolation level and the operator bind a provider to an alias.
The owner changed that on 2026-09-24 and 2026-09-25:

1. **The workflow opens sandboxes and chooses their reach.** The settings stay off the alias, which
   flows into every usage record.
2. **Absent means no sandbox.** An empty spec is the reader: it reads its working directory, writes
   nothing and reaches only its model.
3. **No operator ceiling.** A sandbox is the workflow restricting itself; it does not make a stranger's
   workflow safe to run. For a whole run, [story 010](010-eval-isolation.md) added `awf run --sandbox`.
4. **Agents in one sandbox trust each other.** Agents whose outputs must be independent, such as replay
   variants or a judge and what it judges, go in separate ones.
5. **No `residual` type.** A provider's known leftovers go in the findings.

### The author surface

- **Reach is flat and common to every provider; the environment is nested under the provider's name.**
  Provider settings cannot land in the wrong sandbox, and changing provider changes one key. A union
  on `provider` would repeat reach in every branch.
- **A spec names exactly one provider; there is no default** (since 2026-11-01). It was srt when
  installed, else docker. The two give agents different machines, so whether a workflow's agents had its
  toolchain depended on what the operator had installed, unseen in the code.
- **Opening is eager.** A wrong image fails at `open`, not inside an agent's open.
- **An agent's working directory and gitdir must be within its sandbox's reach**: a running box cannot
  gain mounts.
- **An inline spec is a private sandbox**, so the easy path is the independent one.

### The seam

- **One package, `packages/sandbox`, holds every provider**, so harness and engine hold no provider's
  code. A provider moves out when it brings dependencies of its own.
- **A sandboxed process gets exactly the environment its provider sets**, so a codex agent never holds
  claude's token.
- **Every provider holds seven invariants**: all or nothing; the same paths inside as outside; each
  agent reaches its own door; its reach and nothing else; trust stops at the boundary; a killed turn
  leaves nothing running; nothing outlives `close` but the homes. `permissions.md` gives each in full,
  with the exceptions.
- **Which mechanism holds an invariant may change; the invariants may not.** The typed pane start, the
  docker reaper, the relay and the proxy each work and may be replaced under the same tests.

### A fresh harness home

- **A sandboxed agent never sees the operator's harness state.** Protecting single files cannot be
  complete: the state holds code the host runs, which changes with every release, beside past
  transcripts. Writing it is host code execution; reading it exposes old answers.
- **The home is built where no agent writes, then moved into place.** A co-tenant could otherwise plant
  a link for the unconfined engine to write through. For the same reason a home's credential and
  sessions are read without following links.
- **A refreshed credential goes back to the operator only if nothing but the fields a refresh rewrites
  has changed**, and the operator's file is still what was copied. Otherwise an agent could swap in
  another account. A read-only credential would fail mid-run once a token expired.
- **A sandboxed agent's usage is its own home's sessions only.** A session id it reports could name one
  of the operator's.

### Panes

- **A sandboxed harness is typed, then adopted.** `agent start` refuses a pane whose root process is
  not a shell (H1, H4), and one path for both providers is simpler than two.
- **The harness is typed only after a prompt carrying a nonce shows.** Matching the operator's prompt by
  shape failed on themes and right prompts, and a swallowed prelude would have typed the harness into
  the operator's own shell.
- **The confined zsh runs without job control** (`+m`). With it, a background job had a group of its own
  and outlived both `release` and the tab.
- **The secret is written outside every sandbox's reach under srt**, and deleted once read. In the
  agent's home, a co-tenant could replace it with commands the operator's shell would run.
- **docker's panes live in a Herdr inside the box**, because the host's Herdr cannot see an agent behind
  `docker exec`. The box's Herdr must be the version awf drives, or panes are refused.

### The providers

- **srt's toolchain is each executable's install tree, not the parent of its `bin`.** The parent made
  `~/.local`'s credentials and an SSH key under `~/.orbstack` readable.
- **What the host's git and tools run from a writable path is protected** (`protectedPaths`): hooks,
  config, `.git` pointers, `core.hooksPath`, `.claude/settings.json` and the like. A writable
  `commondir`, for one, points the host's git at config it would run. srt denies the paths. docker
  cannot mount a missing path read-only, so it moves what an agent makes into `quarantine/`. That move
  is made inside the box, where a planted link reaches nothing the mounts do not. The operator's own
  `git checkout` during a run can be moved too: the guard cannot tell it from an agent's.
- **A submodule's gitdir is read-only under both providers.** Nobody commits in one from a sandbox.
- **`/var/tmp` is denied under srt**, though bash 3.2 writes heredocs there. Allowing it let every
  sandbox read, link and overwrite the others' files (X22).
- **docker's launch has no `setsid`**: under `docker exec` it forked and lost the turn's exit code.
- **docker's box, proxy and network come down one at a time, last made first.** At once, the network
  outlived its containers.

### Alternatives rejected

- **Isolation per agent inside a shared sandbox**: docker would need a box per agent, which is a
  private sandbox.
- **A host socket mounted into the box, or TCP to the host**: neither connects (X6, Y1), and TCP would
  trade the socket's authority for a token.
- **A file-drop mailbox for docker's door**: it works, but adds a transport to the agent's command and
  the control plane.
- **Lazy opening by the first agent**, and **a reach vocabulary per provider**: see the author surface.

## Measured

Beyond the findings:

- **Task 4**, the probe with real agents ([`sandbox-probe.ts`](../../tests/sandbox-probe.ts)), found the
  heredoc failure under srt (X22) and codex's apps and plugins acting through the login on the
  operator's ChatGPT account (X23). Its checks rest on the OS's refusals in the agents' transcripts, not
  on what they report.
- codex's cheapest model, luna, declined the probe's commands in a pane however they were framed, and
  headless in one run of two. The probe used `gpt-5.6-sol`.
- **Task 5**, sandboxed panes, passed live on srt and docker on 2026-09-26.
- `bun awf` forwards SIGINT once more after the terminal signals the whole process group, so one Ctrl-C
  arrives twice. Handling only the first killed the run mid-cleanup and left a box behind. A repeat
  more than a second later is taken as the operator's second Ctrl-C.
- `docker ps` templates have `.Names`, not `.Name`: the wrong one failed, and expired boxes were never
  swept.
- OrbStack stopped answering twice while several agents drove it at once.

## Left out

- **X13**: whether a copied login's refresh logs the operator out, and whether two refreshing copies
  trip reuse detection. Measuring it needs the operator's consent. When two agents share a credential,
  only the first refresh is written back.
- **What paths cannot protect**, docker's read-only file mounts on macOS first:
  [`sandbox-host-protection`](todo/sandbox-host-protection.md).
- Agents in one docker box share a uid, so each can read another's environment, token included.
- A process that starts its own session outlives a killed turn under srt, still confined (X21).
- A box's Herdr that dies is not restarted; its panes fail.
- An engine killed outright leaves its boxes running until ten minutes past the run's deadline. The next
  docker open removes what has expired; [story 047](047-reap-crash-leftovers.md) covers the rest.
- The operator cannot replace srt's toolchain. Closing a sandbox before the run ends is not built.
- srt on Linux: [`linux-host-sandbox`](todo/linux-host-sandbox.md). A whole workflow in docker or on a
  remote machine: [`workflow-in-sandbox`](todo/workflow-in-sandbox.md).
