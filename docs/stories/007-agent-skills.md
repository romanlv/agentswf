---
id: "007"
title: Give each agent the skills the workflow names
type: story
status: done
---

# Give each agent the skills the workflow names

A workflow names each agent's skills, as a path or a public skill in a git repository. The engine
pins and copies them, and the agent sees exactly those, on the host or in a sandbox. Built because
skills are one of the variables autoresearch compares, and an agent on the host otherwise has
whatever the operator installed. The decision is
[ADR 0004](../adr/0004-skills-are-copied-per-agent.md), and what each harness loads is in
[`agent-skills`](../findings/agent-skills.md), K1–K12.

## Decisions

- **Leaving `skills` out keeps the operator's on the host**, none in a sandbox, and `skills: []`
  means none. An exact set always would be more reproducible, but breaks agents that lean on an
  operator's skill without naming it. Confirmed by the owner, 2026-09-29.
- **A relative path is refused.** A workflow called by another has no file the engine knows;
  `new URL("./skills/x", import.meta.url)` is right wherever it runs.
- **Objects, not a string grammar.** `owner/repo@name` beside `./path` is a grammar.
- **A copy per agent, never a link.** A link would hand the agent the source, and with it what the
  next agent or the operator's own harness runs. Links inside a skill are refused: one to `~/.ssh`
  would carry the key into a sandbox.
- **Unpinned public skills are allowed.** A repository's ref resolves once per run, so two agents
  can't see two versions of `main`, and the commit is recorded.
- **A public skill is read from git's objects, not `git archive`**, which drops `export-ignore`
  files. An annotated tag is recorded as its commit. A commit behind a shallow cache needs
  `--unshallow`. ssh never prompts.
- **Refused, never downgraded.** A harness that can't hold the set refuses the agent. Since story 019
  cursor takes skills, in a sandbox only; agy takes none.
- **claude on the host** gets `--setting-sources project,local`, which also drops the operator's
  permissions, model settings, environment and hooks. A workflow that wants those hooks leaves
  `skills` out. claude silently ignores an `--add-dir` inside its working directory, so that layout
  is refused.
- **codex given skills on the host gets a home of its own.** It holds the credential and folder trust
  only, so the operator's `config.toml` and `~/.codex/AGENTS.md` don't apply, and an operator logged
  in only by API key, with no `auth.json`, is refused. A copy of the credential stays in the run
  directory afterwards.

Rejected: installing with the skills CLI, which has no directory of our choosing (K12); claude
plugins, claude-only and carrying hooks and MCP servers; pointing codex's `HOME` at the agent's home
on the host (K9), which also moves git's config, ssh and every CLI the agent calls.

## Measured

- A pane lists more of claude's bundled skills than `-p` does.
- The `skills` eval tests use, not sight: an agent's word for which skills it sees proves little. Its
  prompt never mentions skills, and each value asked for can only be made by a script inside one.
  First run 5/5 in 38 s, about $0.08.

## Left out

- **Hooks.** They are not portable: claude's take `--settings` JSON, codex's live in its config, pi's
  are extensions. They would be a separate field per harness, not a kind of `SkillRef`, and could use
  the same pinned copy.
- A ceiling on which repositories a workflow may fetch from (ADR 0004, "What would change it").
- In one docker box agents share a uid, so one could change another's copy. That is inside the trust
  a shared sandbox already is.
- `sandbox-docker` and `sandbox-panes-docker` were not run for this story.
