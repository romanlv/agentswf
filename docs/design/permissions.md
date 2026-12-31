# Permissions

What an agent may reach and use, who decides, how it is held, and what the record says afterwards.

Left alone, an agent can touch whatever the operator can: write to disk, reach the network, read the
developer's cloud credentials and past transcripts. That is narrowed at two levels. At the first, built
by [story 004](../stories/004-sandboxed-agents.md), a workflow opens **sandboxes** as objects and puts
agents in them. At the second, designed and not built, a harness's own permission system holds a grant.
Skills are at neither level but beside both: a workflow names each agent's, and the engine copies them
to it.

The guide is [sandboxes](../../site/guide/sandboxes.md), and what each harness may do today is in
[security](../../site/guide/security.md). The evidence is
[`sandbox-providers.md`](../findings/sandbox-providers.md) (X, Y and H below), and before it a study of
the same harnesses under Seatbelt and in containers, verified 2026-08-08 and kept outside this
repository, cited as *the study*.

Terms. A **harness** is the coding agent program: claude, codex, cursor, pi, agy. An **adapter** is the
engine's driver for one. The **operator** configures the engine on a machine. A **provider** is one
implementation of a sandbox: `srt` (Anthropic's sandbox-runtime, on the host) or `docker`.

## The model

**The workflow restricts itself.** A sandbox makes agents safe from their inputs: a replayed reviewer
cannot read the answer key, and a coder cannot leak a token to a domain it read about. It does not make
a stranger's workflow safe to run: the workflow is trusted code, and the operator sets no ceiling on
what it asks for. The operator has two
flags of their own: `awf run --sandbox` puts every agent of a run in one of the operator's, and a workflow
that opens its own is refused; `awf run --in` puts the whole run, workflow code included, in one.

**A sandbox is three things:** a **reach**, common to every provider (paths, seen at the same path
inside, and domains beyond the models); an **environment**, the base the agents start from, under a key
named for the provider; and an **instance**, with a key and a lifetime. Sharing it is how agents share a
box.

**Absent means no sandbox.** `sandbox: { srt: {} }` or `{ docker: {} }` is the reader: it reads its
working directory, writes nothing and reaches only its model. An agent without one inherits the
engine's environment variables but the ones [awf withholds](../../site/guide/security.md): every cloud
credential and SSH socket the developer holds. The working directory is where it starts, not where it
stops.

**A sandbox is a trust boundary.** Agents in one share its files and may reach each other's homes, temp
directories and doors: one could post a result as its sibling. Agents in different sandboxes reach none
of each other's. So agents whose outputs must be independent go in separate ones: replay variants, and
a judge and what it judges. An inline spec, the easy path, is already private.

**The provider is not on the alias.** An alias's settings flow into every usage record, and reach is the
most volatile vocabulary in the project. The sandbox record carries it instead.

## Isolation

Harness flags are not a boundary. An agent with a shell can relaunch its own harness with different
flags, so `allowedTools` and `sandbox_mode` bind a cooperative agent and nobody else. A sandbox lives
below the harness, which cannot see it, let alone lift it. It is the only level that holds an
adversarial agent, and the only one that holds pi, which has no permission system. It is also blunt: it
denies SSH, keychain writes, and installs that unpack forbidden filenames, and it cannot be argued with.

### The seam

[`packages/sandbox/src/seam.ts`](../../packages/sandbox/src/seam.ts) gives each type. A sandbox is
applied once, to a process, at launch, and every turn, tool call, shell and subagent it spawns runs
under that policy. Nothing is wrapped per prompt or per tool. So the seam is shallow: **a provider opens
a sandbox, and a sandbox admits agents**, each of which launches its outermost process through it. An
adapter sees only the occupant, and never builds a sandbox.

**Every provider holds seven invariants:**

1. **All or nothing.** `open` and `admit` hold everything asked, or reject before anything launches.
   The engine has no per-provider code.
2. **Same paths.** The working directory, reach paths, homes and launchers have the same paths inside
   as on the host. Nothing translates a path.
3. **The door.** Each agent's launcher runs inside and reaches its endpoint. No agent writes to a
   launcher or reaches a door in another sandbox.
4. **Reach, and nothing else.** Unreadable inside: the operator's home, temp directories and harness
   state, the run root outside this sandbox's directory, and other sandboxes. No domain beyond the
   models and `network`, and no model-side web search unless the spec names `webSearch`; cursor alone
   keeps its web tools ([story 019](../stories/019-cursor-harness.md)).
5. **Trust stops at the boundary.** Invariants 3 and 4 hold between sandboxes.
6. **A killed turn leaves nothing running,** so the next turn resumes a session nothing else writes.
   Each provider has one known exception: under srt, a process that starts its own session escapes the
   group kill and runs, confined, until it exits (X21); under docker, a process that leaves its group
   runs until `close`.
7. **Nothing outlives `close`,** except the agents' homes, and under srt a process that started its own
   session (X21).

The first keeps the seam small. A provider does not advertise what it can hold, and a sandbox does not
report which parts it held, because the answer is always all of them.

**What checks them.** The conformance suite in `@agentswf/sandbox/testing` runs `sh` through a provider
and checks 2, 3, 6 and 7, and 4 and 5 for a provider that confines, which the fake does not. Each
provider's `*.local.test.ts` runs it against the real one. No test covers invariant 1 as such; each
refusal has its own. What real agents are denied is checked by the `sandbox-*` evals, from the agents'
own transcripts.

**What a harness needs to run is a fact about the harness**, in `packages/harness/src/sandbox-needs.ts`:
its home, credential, first-run answers, model domains, install tree, and the flags that take away what
reaches past egress: model-side web search (X15), codex's apps and plugins (X23), pi's extensions. Only
the first can be granted, by `webSearch`: it reaches the web, which the spec already speaks of, where
apps and plugins act through the operator's account. The workflow never names `~/.claude` or
`api.anthropic.com`; the record does, because the agent can reach them.

| | srt | docker |
| --- | --- | --- |
| a sandbox is | a base profile, and a profile file per agent | one container, with an `--internal` network and a filtering proxy |
| shares with the host | the system and the toolchain, outside the denied regions | exactly the mounts |
| network | srt's domain allowlist | the proxy's CONNECT allowlist, port 443 |
| the door | the agent's own socket in its profile | a stdio relay over `docker exec -i` (X6) |
| agents in one sandbox | each lists only its own socket | one uid: each can read another's environment variables, token included, and reach its door |
| panes | in the run's Herdr | in the box's own Herdr, of the version the host runs |

How each provider does it, and why, is in story 004's "The providers".

### A fresh harness home

A sandboxed agent never sees the operator's harness state. Protecting individual files cannot be
complete: that state holds code the host runs (codex's binary sits under `~/.codex`, and hooks, plugins
and extensions under the others), which changes with every release, and transcripts sit beside it. Write
access is host code execution; read access exposes past transcripts, the answers a replay must not see.

So the engine gives each sandboxed agent a home of its own under its sandbox's directory, and the
workflow never declares it:

- **It holds the credential and first-run answers, nothing else of the operator's.** codex and pi get a
  copy of `auth.json`; claude gets its `CLAUDE_CODE_OAUTH_TOKEN` and cursor its `CURSOR_API_KEY` as
  environment variables, and each is refused without it. A refreshed copy is written back to the
  operator's file, only if that file has not changed since it was copied.
- **The operator's skills, `AGENTS.md` and memory are absent**, which is right for a replay. A
  repository's own `AGENTS.md` in the working directory is still read.
- **Accounting reads usage from the home**, and the homes stay after the run as evidence for a
  contamination audit.

### Doors

**The control plane is the one door every provider opens.** The endpoint is a unix socket per agent
under `/tmp`, not the run directory, because `sun_path` is 104 bytes on macOS. srt lists the agent's
socket in its profile. A container cannot connect to a host socket (X6), so docker relays each
connection over `docker exec -i`. An agent that cannot call `wfa result` cannot answer, so a provider
that cannot open the door cannot hold an agent.

**Messaging crosses sandboxes for free**, since the engine owns the inbox and each agent talks to it
through its own door. **Shared files cross only within a sandbox**: agents in different ones, or in a
reader, carry state through results and messages (open question 2).

**A socket a spec names (`sockets`) is a hole the workflow chose.** The sockets that matter are each a
full escape, so docker refuses the field and srt lists exactly what is named. The Herdr socket is a
control channel over every other pane: the study reads a denied private key through a neighbouring pane
in one line. Under srt it lies under the denied `~`; under docker, panes are in a Herdr inside the box,
which reaches nothing outside it.

### Panes

A sandboxed harness is **typed, then adopted**, since Herdr detects an agent from the processes it can
see and `agent start` refuses a pane whose root process is not a shell (H1, H4): the pane's shell execs a
confined shell, the engine waits for a prompt only that shell can draw, types the harness, and adopts it
by name. No token crosses an argv: the prelude reads it from a file it deletes. Under docker the
operator watches the box's Herdr through the `docker exec -it … herdr` the run prints (H2, H3).

### The harness level

Designed, not built. A workflow would hand an agent a **grant**, which the adapter translates into the
harness's own permission configuration, leaving its prompts on and set to never ask:

```ts
/** An allowlist per axis. Absent means the minimum on that axis. */
export type Grant = {
  /** Paths readable beyond the working directory, as `SandboxReach.read`. */
  read?: readonly string[];
  /** Paths writable, as `SandboxReach.write`. */
  write?: readonly string[];
  /** Domains the agent's own commands may reach, as `SandboxReach.network`. */
  network?: readonly Domain[];
  /** Capabilities handed over: `tool:shell`, `mcp:github`. */
  use?: readonly CapabilityRef[];
};

/** Namespaced by convention. The grammar waits until two adapters show what is portable. */
export type CapabilityRef = string;

// AgentOpenSpec would gain:  grant?: Grant.
```

An agent asks for the harness level by carrying a `grant` and no `sandbox`, in the open, where a reader
of the workflow sees that a cooperative agent is trusted with it. That is the agent that needs SSH,
which a sandbox denies by design. `use` applies with or without a sandbox: the harness's tools and MCP
servers are capabilities an agent has none of until they are handed over, as a route is granted for
messaging. Skills are not in `use`: `AgentOpenSpec.skills` names them. Nor are the workflow's own
`tools` ([[035-workflow-tools|story 035]]): each is code the workflow runs, and holding it is the
permission to call it.

| | claude | codex | cursor | pi | agy |
| --- | --- | --- | --- | --- | --- |
| read / write | OS sandbox on shell children, `--add-dir` | `sandbox_mode`, `writable_roots` | `--sandbox`, `--add-dir` | none | `--sandbox`, `--add-dir`; not measured |
| network | domain rules | a boolean | tri-state and allowlist | none | not measured |
| environment variables | none | none | none | none | none |
| use | `--allowed-tools`, argument-scoped | mostly ambient | file rules, no flag | tool names only | `permissions` rules in its settings |
| a denied call | blocked | blocked | blocked | never denied | not measured |

The level is uneven. Codex holds a boolean, so a domain list widens to "any". Pi holds nothing, so it
would be refused. Claude's native sandbox keeps the harness process outside its own boundary and so
withholds claude's credential from the agent, which no provider can do; it may also run inside a
provider's sandbox as a second layer.

## What the record says

`out.json` lists each sandbox once: its resolved spec, every domain reachable in the end, and every
agent admitted, including one whose turns never completed. Membership lives there, not in the
accounting, which would miss an agent that failed before its first operation. An agent without a sandbox
has no entry: nothing held it. A per-axis record of what held each axis at which level waits for the
harness level. Readers must not switch exhaustively over `provider`, which grows.

## Rules

**Refuse, never downgrade.** A spec a provider cannot hold, one that is not installed, a pane in a
sandbox that hosts none, a harness that a whole run's box cannot hold, such as agy: each fails the agent's open,
before its channel opens, and names the cause. A silent downgrade is the one outcome nobody can audit,
and a workflow written against one can never be made strict later.

**Tighten, never loosen.** A provider may hold more strictly than asked: srt's base denies more than
reach names, and docker's image is its own base. It may never hold less and continue, because that
report would arrive after the network call.

### Bypass only inside a sandbox

Inside one, the provider answers every question a permission prompt would have asked, so the prompts
can be off. Outside, the same flags are what E1 and E2 left behind, granting everything to measure
result delivery instead of permission prompts, and nothing holds the agent.

A sandboxed claude's are off by `permissions.defaultMode: "bypassPermissions"` in its home's
`settings.json`, which a repository's own settings cannot set (Claude Code 2.1.257 on). A repository's
settings that name another mode turn the prompts back on. claude's auto mode is not used there: its
classifier would stand in for the sandbox it runs in, at a call on every shell command. It is turned off
there too (`permissions.disableAutoMode`), as a TUI in bypass mode is otherwise offered it, and waits.

A host claude always runs in auto mode, `--permission-mode auto`. With none passed it took the
operator's own default, so one workflow could edit files on one machine and not on another.
`acceptEdits` is the other mode that can work unasked; it refused a read outside the project and a web
fetch, which auto mode allowed (claude 2.1.358, 2026-12-30). A model or an account without auto mode is
left in manual mode, which awf says after the run. Each operation in `output.json` records the mode it
ran in, `permissionMode`.

Auto mode drops the launch's `--allowed-tools Bash` and has a model check most commands, so each
agent's own `wfa` is allowed by its path, and an answer given in flags doesn't wait on that check. An
answer in JSON still does: no rule matches a heredoc. Behind a gateway set in the operator's claude
settings the check may not run at all, and every command that needs it is refused; claude 2.1.358 then
ends a headless turn with exit 1, saying so (2026-12-31).

### Nobody asks a human

There is no person at the pane, and a prompt is a stalled turn. Human approval is a checkpoint that
stops dispatch, not a per-session permission field. So every claude awf drives denies what would ask
(`permissions.denyInsteadOfPrompting`), and only a person's `awf open` prompts.

A TUI also asks before its first prompt. claude saves the answer to its folder question in the
operator's config, and a refused MCP server in the repository's settings, so awf answers neither:

- **The folder's trust.** Starting a workflow in a folder says it is trusted, and headless claude does
  not ask. `CLAUDE_CODE_SANDBOXED=1` in the pane skips the question for that process and saves nothing.
  It is not in claude's own docs, and it says "sandboxed" of an agent that is not.
- **The project's MCP servers.** Those in `.mcp.json` that no settings file enables or refuses are
  turned off for the launch, by name.

If claude asks either all the same, the agent's start fails, naming the question.

### What an agent can't widen

**Nothing an agent runs raises its own authority.** No `wfa` verb opens a sandbox or widens one. A
running box cannot gain mounts, so an agent whose working directory lies outside its sandbox's reach is
refused.

**A harness's own subagent inherits the sandbox, never the right to report.** The launcher is a path
anything in the sandbox can run, so a result race and an impersonation are available to every subagent
that sees the prompt. A subagent that does not call `wfa` is right. Making that a rule the engine
enforces needs a per-process distinction the filesystem does not give.

**A skill is code** ([ADR 0004](../adr/0004-skills-are-copied-per-agent.md)). The workflow runs with the
operator's authority, so a path it names is no more injection than its imports. What must not happen is
an agent writing code that runs later outside its reach: a writable skill is a command at the next
harness startup. So every agent gets a checked copy, never a link to the source, and a copy refuses
links, which could carry what they point at into a sandbox. The same holds for a git hook: in a writable
git directory, what the host's git runs or follows is kept from the agent (`protectedPaths` in
`packages/sandbox/src/git.ts`).

## Still to build

- **Credential rotation (X13):** whether a copy's refresh logs the operator out, and whether two
  refreshing copies trip reuse detection. It needs the operator's consent to measure.
- **An operator-replaceable srt toolchain.** It is derived from `PATH` today.
- **The unsandboxed child's environment variables as an allowlist** instead of a denylist.
- **What a sandbox can't protect by paths:** [[sandbox-host-protection]].
- **The whole workflow in docker or on a remote machine:** [[workflow-in-sandbox]].
- **The harness level, and `use` for tools and MCP servers.**

## Deliberately not built

- **An operator ceiling and floor over a workflow's own sandboxes** (open question 7).
- **Passing named environment variables into a sandbox.** A variable a workflow names is a credential
  more often than not, and would need the egress list reasoned about with it.
- **A provider that declares what it can hold.** `open` rejects, which it needs anyway.
- **Closing a sandbox before the run ends.**
- **Nested providers.** A per-agent Seatbelt inside a container is a real topology, expressible as one
  provider whose `launch` calls another's. First-class when a workflow needs it.
- **Per-command and per-path rules** like `Bash(git *)`. Three rule languages over different things and
  pi has none; a portable one is a lowest common denominator or a translator with silent holes.
- **Harness-native passthrough on the author surface.** It would make workflows harness-specific.

## Alternatives considered

Story 004 has those of the sandbox's own shape. Of the rest:

- **Bake srt in.** Least code. Rejected because a container is tighter beyond reach, and the seam is
  small.
- **Harness only.** Three rule languages, pi with none, all of them requests. One mechanism below the
  harness covers every harness.
- **The sandbox inside the session adapter.** Then every adapter reimplements every provider, and a tmux
  adapter learns Seatbelt.
- **The sandbox as a process runner.** `sandbox(run: RunProcess): RunProcess` is the same seam for a
  headless agent and no seam at all for a pane, which Herdr starts.
- **Network as a boolean.** The egress list is what makes a credential inside a sandbox acceptable at
  all.

## Open questions

1. **How a denial surfaces.** The probe evals show the OS refusing each canary in an agent's own
   transcript. Whether a harness reports a denied call as `blocked`, or works around it, is not
   measured.
2. **Mixed sandboxes in one workflow.** Two agents in different sandboxes share the engine and nothing
   else, and the shared-file pattern assumes one tree without detecting it. Provider shared tree,
   workflow rule, or refusal: undecided.
3. **Remote execution runs the engine where the agents are.** Authority is the unix socket: the agent is
   trusted because it opened a file only it can reach, and nothing about that crosses a network. So the
   engine moves to the remote machine, and only the invocation and `out.json` travel
   ([[workflow-in-sandbox]]).
4. **Harness-level translation loss.** Codex widens domains to a boolean, cursor's rules live in files,
   claude's are argument-scoped. Two adapters before the translation is called a contract.
5. **Sandboxed is not disposable.** The worktree, a shared git object store and a shared package cache
   all outlive the agent, and a worktree's store holds later commits. A private store per agent is the
   cheap win.
6. **No shell, no return channel.** `wfa result` is a shell command. E2 measured a delimited-line channel
   at full delivery, so a no-shell agent is buildable, but it is a different channel.
7. **A ceiling, and one per provider?** A container and a host sandbox share the host differently. Needed
   once workflows come from someone else.
8. **Per-agent credentials.** A credential inside a sandbox is spendable by everything inside it, and
   under docker readable by every agent in the box. Scoped short-lived tokens are the answer for
   untrusted workflows; nothing mints them.
9. **Outside participants.** A session the engine did not start ([composition](composition.md)) cannot be
   held at all: the least trustworthy peer in every run.
