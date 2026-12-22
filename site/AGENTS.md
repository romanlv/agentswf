# site

The agents.wf site: VitePress, default theme. A page's path here is its URL: `guide/agents.md` is
`/guide/agents`, `guide/index.md` is `/guide/`. The site map and what each page covers are in
[the story](../docs/stories/038-agents-wf-site.md#site-map).

```sh
bun install        # in site/; the root install never touches it
bun run dev        # http://localhost:5173, reloads on a page, a sample or an included file
bun run build      # fails on a dead link, a missing sample or a missing include
bun run preview    # serves the build
```

`site/` is not a workspace: it has its own `package.json` and `bun.lock`, and imports no
`@agentswf/*` package. Biome skips it; the build is its check.

## Writing rules

- Second person and present tense.
- Code before prose.
- One word per idea, the ones How it works defines: workflow, run, agent, turn, outcome, harness,
  TUI, stage. A run is never also a "job".
- `wf` is a workflow's context and `wfa` the agent's command.
- Placeholders are `{name}` in prose, and `<name>` only inside CLI usage, in a code block. A bare
  `<name>` in prose is an HTML tag.
- No claim about spend beyond the records' own words: `billing` is read from a login, not a bill,
  and `reportedCost` is what a harness or provider printed. Never "charged" or "spent".
- No private project's name.
- The pitch (the landing page, the overview, the README opening) says "coding agents" or "the
  agents you already use", never a list of harnesses: more are coming. Harnesses are named where
  they are documented.
- agents.wf is in its evaluation phase, and what people build with it shapes the design. Don't
  say "beta" or warn that things break. The landing page and the overview invite an issue on
  GitHub for a bug, a missing use case or a design idea, as the README does, and the
  landing page asks once for a star; Install says how an update reaches a workflow.
- Enough guidance, not everything: a page explains an idea so a newcomer gets it on one read, and
  stops. What only a contributor needs (how awf is tested, the measurements, the design record)
  stays on GitHub, and the page links to it.
- One home per fact. Link the page that owns it instead of explaining it again.
- GitHub-flavoured Markdown. No Obsidian syntax (`[[…]]`, `%%…%%`). VitePress-only syntax
  (custom containers, Vue components) only where a page gains a lot from it.
- No ASCII art. A diagram is a ` ```mermaid ` fence: the build draws it as a static SVG with
  [pele](https://pele.run), with no script on the page, and the page's `.md` keeps the Mermaid
  text for agents. A layout Mermaid can't draw is a little HTML with a class in
  `.vitepress/theme/style.css`, like `.pane-layout` on Harnesses.
- A diagram fits the 688px doc column at full size, 656px inside its padding. A wider SVG is
  scaled down to the column and its text shrinks with it, so five boxes left to right come out at
  half size. A long chain goes in rows: a `flowchart TD` of named `subgraph`s, each
  `direction LR` with two or three boxes, one row per phase (run, then grade). A single column
  of boxes wastes the width. Keep each label to a few words. The build fails on a diagram wider
  than the column (`MAX_DIAGRAM_WIDTH` in `.vitepress/config.ts`).

  ```text
  flowchart TD
    subgraph run
      direction LR
      A["case"] --> B["trial"] --> C["trial record"]
    end
    subgraph grade
      direction LR
      D["facts"] --> E["graders"]
    end
    run --> grade
  ```

## A guide page's shape

1. What it is for.
2. The smallest working example.
3. The details.
4. The catches.
5. Links to its Reference entry and a Pattern.

## Frontmatter

Every page starts with a `title` and a `description`. They become its `<title>`, meta description,
link-preview text and its line in `/llms.txt`, so the description is one sentence saying what the
page gives a reader.

```md
---
title: Agents
description: "Calling an agent: opening one, giving it work, and getting a typed answer back."
---
```

Quote a `description` (or `title`) that holds a `: `, or YAML fails the whole build.

A new page shows in the sidebar once its `.md` exists, if it is in `SITE_MAP` in
`.vitepress/config.ts`; the dev server picks up a new page after a restart.

## Links

- To another page: an absolute path without `.md`, `/guide/agents` or `/reference/workflow-api#agent-run`.
  The build fails on a dead one.
- To a file in the repository: a full GitHub URL on main,
  `https://github.com/romanlv/agentswf/blob/main/docs/status.md` (`tree/main/…` for a folder).
  The build doesn't follow these, so a moved file is found with `grep`, not the build.

## Samples are checked code

A sample longer than a line is imported from a `.ts` file that the root checks run, so it can't go
stale without a red check. Two sources:

- **An example**, as it is: `<<< @/../examples/{example}/workflow.ts`. Use this when a page walks
  through a whole example, as Patterns do.
- **A page's own sample**, in `examples/site/`, at the page's path: `examples/site/guide/agents.ts`
  for `/guide/agents`. Root `tsc --noEmit`, Biome and the boundaries check it as they check every
  example. A runnable sample is a workflow with a `*.test.ts` beside it, written as an example's
  test is (`agentswf/testing`); root `bun test` runs it, as `awf test` would. A program's sample is a
  `*.driver.ts` (`agentswf/client`), tested with `fakeClient`.

Show part of a file with a region, and the import picks out the lines between the markers:

```ts
// #region turns
const planner = await wf.agents.open({ key: "planner", runtime: "codex" });
const first = await planner.run({ prompt: "Read ISSUE.md and plan its fix." });
// #endregion turns
```

```md
<<< @/../examples/site/guide/agents.ts#turns
```

`@/` is `site/`, so `@/../` is the repository root, from any page. An example's file imports
`agentswf/workflow` and `agentswf/testing`, the names a reader's workflow imports and `awf` serves,
so the page shows what it imports. A top-level declaration in a sample is exported, or
`noUnusedLocals` fails it.

`/reference/workflow-api` keeps its own check instead: `tests/workflow-api-samples.test.ts` runs
the samples written on the page.

## Including a text file

A command's help is included verbatim, in a fenced block, from the file the command prints:

````md
```text
<!--@include: @/../packages/engine/src/help/run.txt-->
```
````

The build fails if the file is missing.

## Where each fact lives

One page owns each of these; every other page says it in a clause at most and links the owner.

| Fact | Owner |
| --- | --- |
| The words: workflow, run, agent, turn, outcome, harness, TUI, stage, nudge, `wf`, `wfa` | `/guide/how-it-works` |
| What a run keeps (out.json, report.md), briefly | `/guide/how-it-works#the-record`; the full layout on `/reference/data` |
| What `awf init` writes and never overwrites | `/guide/quick-start` |
| Harness requirements (logins, binaries, Herdr, srt, docker) | `/guide/install` |
| Subscription vs metered, API keys in the environment refused | `/guide/harnesses` |
| The list of refused metered-key variables, and every other environment variable | `/reference/configuration` (harnesses states the rule and links it) |
| Outcome kinds and what each leaves of the agent; a failed or timed-out turn closes it; fields taught as flags; switching model costs the cache | `/guide/agents` |
| The JSON Schema subset a typed answer may use | `/guide/agents` (the reference links it) |
| `wf.stop` and what it means for a run | `/guide/workflows` |
| Nudges: the default, custom, `nudge: false`, a claude TUI agent's `wfa waiting` | `/guide/timeouts` |
| `parallel`'s deadline rejecting and dropping gathered results | `/guide/timeouts` |
| Timers: a name's fixed time, moving one (cancel and rename, or `wf.at`), when a due timer fires | `/guide/timers` |
| Schedules: starting runs and repeating tasks, `awf schedule`, late, held and failed | `/guide/schedules`; every field on the references |
| What an agent's `.md` file decides and what the code does; placeholders; extending it; routers | `/guide/definitions`; every field on `/reference/definitions` |
| `testWorkflow` doesn't call `prepare`; deadlines are real time in tests | `/guide/testing` |
| Exit codes and how a run ends; the commands (`--id`, `--continue`, `--from-stage`, `--values`) and the stage rules | `/guide/runs` |
| What survives a failure, stop or crash; what a code change between attempts does | `/guide/durability` |
| Keeping `.awf/runs` out of git (awf writes `.awf/runs/.gitignore` itself on first use) | `/guide/how-it-works#the-record` |
| A workflow is trusted code; what agents may do; what awf refuses | `/guide/security` |
| Every `wfa` command's flags, exit codes, refusal codes and limits | `/reference/wfa` |
| What an eval is, a case, a trial, facts, the three ways to grade, verdicts, columns, `compare` in words | `/guide/evals` |
| What the loop needs, one try, the holdout, the spread, when it stops | `/guide/autoresearch` |
| A one- or two-sentence definition of each eval and autoresearch word, linking its owner | `/guide/glossary`; it explains nothing in full |
| Every `awf-lab` command, flag, file field, `trial` call, grader field, `compare` option, outcome, exit code, the box, reuse, the store | `/reference/awf-lab` |
| The review-loop sample | `examples/site/index.ts#loop`; pages that extend it keep its shape (`VERDICT` with `changes`) |

## Typing a schema

One style across the site: a TypeBox schema wrapped in `typed(...)` from `agentswf/typebox`, and
no type argument, `agent.run({ prompt, schema: VERDICT })`. The same wrapper types a tool's `input`
and an event's `data`. Name the type, `Type.Static<typeof VERDICT>`, only where code outside the
call needs it.
