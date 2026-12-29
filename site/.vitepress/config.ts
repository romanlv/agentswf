import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { render as renderDiagram } from "pele";
import { type DefaultTheme, defineConfig } from "vitepress";
import { captureMarkdown, markdownHref, writeAgentFiles } from "./llms";

const SITE = resolve(import.meta.dirname, "..");
const REPO = "https://github.com/romanlv/agentswf";
// The doc column is 688px and `.diagram` pads 16px a side: a diagram up to this width shows its text at full size.
const MAX_DIAGRAM_WIDTH = 656;

const { version } = JSON.parse(
  readFileSync(join(SITE, "../packages/agentswf/package.json"), "utf8"),
) as { version: string };

/** The site map, in the story's order. A page shows once its `.md` exists, so sections fill in. */
const SITE_MAP: { text: string; items: [link: string, text: string][] }[] = [
  {
    text: "Get started",
    items: [
      ["/guide/", "Why agents.wf"],
      ["/guide/install", "Install"],
      ["/guide/quick-start", "Quick start"],
      ["/guide/how-it-works", "How it works"],
    ],
  },
  {
    text: "Learn: agents",
    items: [
      ["/guide/agents", "Agents"],
      ["/guide/harnesses", "Harnesses"],
      ["/guide/sandboxes", "Sandboxes"],
      ["/guide/tools", "Tools"],
    ],
  },
  {
    text: "Learn: workflows",
    items: [
      ["/guide/workflows", "Workflows"],
      ["/guide/parallel-and-loops", "Parallel and loops"],
      ["/guide/timeouts", "Timeouts and nudges"],
      ["/guide/messaging", "Messaging"],
      ["/guide/decisions", "Decisions"],
      ["/guide/testing", "Testing"],
    ],
  },
  {
    text: "Learn: runs",
    items: [
      ["/guide/runs", "Runs"],
      ["/guide/durability", "Durability"],
      ["/guide/following-runs", "Following runs"],
    ],
  },
  {
    text: "In depth",
    items: [
      ["/guide/events", "Events"],
      ["/guide/timers", "Timers"],
      ["/guide/schedules", "Schedules"],
      ["/guide/people", "People"],
      ["/guide/hosting-events", "Hosting events"],
      ["/guide/definitions", "Definitions"],
      ["/guide/programs", "Programs"],
      ["/guide/calling-session", "Calling session"],
    ],
  },
  {
    text: "Learn: evals",
    items: [
      ["/guide/evals", "Evals"],
      ["/guide/autoresearch", "Autoresearch"],
      ["/guide/glossary", "Glossary"],
    ],
  },
  {
    text: "Running",
    items: [
      ["/guide/cost", "Cost"],
      ["/guide/security", "Security"],
      ["/guide/troubleshooting", "Troubleshooting"],
    ],
  },
  {
    text: "Patterns",
    items: [
      ["/patterns/review-loop", "Review loop"],
      ["/patterns/plan-implement", "Plan, implement, review"],
      ["/patterns/review-on-event", "Review on event"],
    ],
  },
  {
    text: "Reference",
    items: [
      ["/reference/workflow-api", "Workflow API"],
      ["/reference/definitions", "Definitions"],
      ["/reference/testing-api", "Testing API"],
      ["/reference/client-api", "Client API"],
      ["/reference/awf", "awf"],
      ["/reference/wfa", "wfa"],
      ["/reference/awf-lab", "awf-lab"],
      ["/reference/data", "Data"],
      ["/reference/configuration", "Configuration"],
    ],
  },
];

const exists = (link: string) =>
  existsSync(join(SITE, link.endsWith("/") ? `${link}index.md` : `${link}.md`));

const sidebar: DefaultTheme.SidebarItem[] = SITE_MAP.map(({ text, items }) => ({
  text,
  items: items.filter(([link]) => exists(link)).map(([link, text]) => ({ text, link })),
})).filter((group) => group.items.length > 0);

const firstIn = (prefix: string) =>
  SITE_MAP.flatMap(({ items }) => items.map(([link]) => link)).find(
    (link) => link.startsWith(prefix) && exists(link),
  );

const nav: DefaultTheme.NavItem[] = [
  ...(
    [
      ["Guide", "/guide/", "^/(guide|ai)/"],
      ["Patterns", "/patterns/", "^/patterns/"],
      ["Reference", "/reference/", "^/reference/"],
    ] as const
  ).flatMap(([text, prefix, activeMatch]) => {
    const link = firstIn(prefix);
    return link ? [{ text, link, activeMatch }] : [];
  }),
  { text: `v${version}`, link: `https://www.npmjs.com/package/agentswf/v/${version}` },
];

export default defineConfig({
  title: "agents.wf",
  description: "Workflows for coding agents, in TypeScript.",
  lang: "en-US",
  cleanUrls: true,
  lastUpdated: true,
  srcExclude: ["**/AGENTS.md", "**/README.md", "parts/**"],
  sitemap: { hostname: "https://agents.wf" },
  markdown: {
    config(md) {
      // A `mermaid` fence is drawn at build time: the page gets a static SVG and no script, and
      // its `.md` keeps the Mermaid text, which agents read as it is.
      const fence = md.renderer.rules.fence!;
      md.renderer.rules.fence = (tokens, idx, ...rest) => {
        const token = tokens[idx]!;
        if (token.info.trim() !== "mermaid") return fence(tokens, idx, ...rest);
        const { svg } = renderDiagram(token.content);
        // A wider SVG is scaled down to the column, and its text with it.
        const width = Number(svg.match(/width="(\d+(?:\.\d+)?)"/)?.[1]);
        if (width > MAX_DIAGRAM_WIDTH) {
          throw new Error(
            `a diagram is ${width}px wide, more than the ${MAX_DIAGRAM_WIDTH}px column: put it in rows or use fewer words; site/AGENTS.md`,
          );
        }
        return `<div class="diagram">${svg}</div>\n`;
      };
      // VitePress leaves an `@include` it cannot read in the page, silently.
      md.core.ruler.push("unresolved-include", (state) => {
        const unresolved = state.src.match(/<!--\s*@include:\s*(.*?)\s*-->/);
        if (unresolved) {
          throw new Error(`${state.env.relativePath}: cannot include ${unresolved[1]}`);
        }
      });
      captureMarkdown(md);
    },
  },
  transformHead({ pageData }) {
    if (pageData.isNotFound) return;
    return [
      ["link", { rel: "alternate", type: "text/markdown", href: markdownHref(pageData.relativePath) }],
    ];
  },
  buildEnd(siteConfig) {
    writeAgentFiles(siteConfig, SITE_MAP);
  },
  themeConfig: {
    nav,
    sidebar,
    socialLinks: [
      { icon: "github", link: REPO },
      { icon: "npm", link: "https://www.npmjs.com/package/agentswf" },
    ],
    editLink: {
      pattern: `${REPO}/edit/main/site/:path`,
      text: "Edit this page on GitHub",
    },
    search: { provider: "local" },
  },
});
