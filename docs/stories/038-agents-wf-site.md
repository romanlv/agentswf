---
id: "038"
title: "agents.wf shows what the project is and how to use it, for people and agents"
type: story
status: done
---

# agents.wf shows what the project is and how to use it, for people and agents

[agents.wf](https://agents.wf) is a VitePress site built from the Markdown in `site/`: a landing page,
a guide, patterns and the reference, with every page also served as plain Markdown and an `/llms.txt`
index for agents. How to write for it is `site/AGENTS.md`; its pages and their order are `SITE_MAP` in
`site/.vitepress/config.ts`. Signed off 2026-11-01, live.

## Decisions

- **User docs live only in `site/`,** and `docs/` keeps what is for developing awf. Rejected: publishing
  chosen files from `docs/`, which puts public and internal side by side, and moving the internals out,
  which breaks every link to them for a name. `docs/workflow-api.md` stays as a one-line pointer, for
  folders `awf init` set up when it linked there.
- **`site/` is not a workspace,** or VitePress, Vue and their tree would land in the lockfile every
  package installs against.
- **VitePress** over Starlight, as capable, for a lighter build and the most reference sites with an
  `llms.txt`; over Mintlify, whose pages live in its format and its build.
- **Learn is ordered by idea** (agents, workflows, runs), not by API area, which mirrors the reference
  and hides which pages are the core. Pages are few and long: many short ones mean every API change
  touches more of them. Patterns name the reader's problem, not the example.
- **No page for:** limits or "beta" warnings (each page's catches own them; the site says once that
  agents.wf is in evaluation), a comparison with other tools (goes stale, invites argument), how awf is
  tested and measured (linked on GitHub), or using awf with a coding agent (the agent learns from
  `llms.txt`, never from that page).
- **The pitch is any work done again and again,** in code you control, not code review.
- **A release deploys the site,** so it describes the version npm has; `bun run deploy-site` does it by
  hand. The story first deployed on every push to main; that changed 2026-11-29.
- **`/reference/awf` includes the same help files the commands print,** `packages/engine/src/help/`, so
  there is one copy. They are text, not Markdown: `<file>` in prose would be an HTML tag.
- **The agent files are built from each page as VitePress renders it** (`site/.vitepress/llms.ts`), with
  samples and includes expanded; a raw source would hand an agent an import line where the sample
  belongs. Not `vitepress-plugin-llms`: 1.14.0, tried 2026-11-01, left an `@include` inside a fence
  unexpanded, served `/guide/` as `/guide.md`, kept a frontmatter block and added no `rel="alternate"`
  link.
- **No MCP server for the docs and no `llms-small.txt`,** unless agents are seen to struggle.

## Measured

- VitePress 1.6.4 leaves an `@include` it can't read in the page silently, and checks neither a link's
  `#anchor` nor the links in the landing page's frontmatter. The config and `site/scripts/check-links.ts`
  fail the build on them.
- Cloudflare serves it as Workers static assets, a Worker with no script; `site/public/_headers` gives
  `.md` files `text/markdown`. `CLOUDFLARE_API_TOKEN` has to be a dashboard token, from the "Edit
  Cloudflare Workers" template: wrangler's OAuth login can't create one.
- Claude Code skips the `AGENTS.md` that `awf init` writes under a `CLAUDE.md`
  (code.claude.com/docs/en/memory), so Quick start's prompt names `llms.txt` and the rules itself.

## Left out

- **Not run:** a fresh agent told only "agents.wf documents awf" writing a working workflow from it;
  the quick start followed word for word in an empty directory; the newcomer reviews.
- **Patterns carry no cost or time:** each marks the spot `TODO(operator)`, waiting for a recorded run of
  its example.
- The landing page's visual design beyond the default theme; a runnable example of a chat app; error
  messages that link to their Troubleshooting entry; docs for more than one release line.
