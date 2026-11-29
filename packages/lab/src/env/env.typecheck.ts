// Checked by `tsc --noEmit`, never run: what `defineTrial` and the rest let a trial.ts write, and what
// they refuse before any trial.

import type * as service from "./fixtures/app/service";
import {
  better,
  defineGrader,
  defineGrading,
  defineLab,
  defineTrial,
  required,
  sentences,
  workflowGrader,
} from "./index";

export const typed = defineTrial({
  version: "1.0.0",
  sandbox: "workflow",
  agentReach: { network: [] },
  workflow: () => import("./fixtures/app/workflow"),

  async setup(trial) {
    const input: { today: string } = trial.input;
    const count: number = trial.readJson<{ count: number }>("x.json").count;
    const mod: typeof service = await import("./fixtures/app/service");

    const spies = trial.mock(mod, { list: async () => [input.today], send: async () => {} });
    spies.list.mockResolvedValueOnce([]);
    // @ts-expect-error An export the module doesn't have.
    trial.mock(mod, { nope: async () => {} });
    // @ts-expect-error Sync where the function is async.
    trial.mock(mod, { list: () => ["x"] });
    // @ts-expect-error A wrong parameter.
    trial.mock(mod, { send: async (_to: number) => {} });
    trial.mock(mod, {}, { real: ["parse"] });

    const db = trial.fake<service.Db>({ name: "db1", query: async () => ["row"] });
    // @ts-expect-error A fake of the wrong shape.
    trial.fake<service.Db>({ query: async () => 1 });
    // @ts-expect-error A member the type doesn't have.
    trial.fake<service.Db>({ drop: async () => {} });
    trial.mock(mod, { connect: async () => db });

    trial.mockFetch({
      "GET https://api.test/x/:id": (_request, { params }) => Response.json(params.id),
    });
    const seen: readonly { method: string; url: string }[] = trial.mockFetch.requests;
    const fresh: string = await trial.require("a fresh name", async () => "n1");
    await trial.require("the site answers", () =>
      fetch("https://api.test/health").then((r) => r.ok),
    );
    // @ts-expect-error A precondition is named.
    await trial.require(() => true);

    return {
      argv: ["plain"],
      observe: (result, { stages }) => {
        const sent: string[] = result.sent;
        // @ts-expect-error `result` is the workflow's own result, inferred from its run.
        result.nope;
        return {
          count: result.count + count,
          sent: sent.join(","),
          reads: db.query.mock.calls.length + seen.length,
          gathered: stages.gather === undefined,
          fresh,
        };
      },
    };
  },
});

// Under `until` the result is `null`, which observe says by its parameter's type.
export const untilStage = defineTrial({
  version: "1.0.0",
  sandbox: "workflow",
  agentReach: { network: [] },
  workflow: () => import("./fixtures/app/workflow"),
  setup: () => ({
    until: "gather",
    observe: (result: import("./fixtures/app/workflow").Outcome | null) => ({
      count: result?.count ?? null,
    }),
  }),
});

export const badFacts = defineTrial({
  version: "1.0.0",
  sandbox: "workflow",
  agentReach: { network: [] },
  workflow: () => import("./fixtures/app/workflow"),
  setup: () => ({
    // @ts-expect-error A fact is flat: an object isn't one.
    observe: (result) => ({ result }),
  }),
});

// `trial.params` holds what `params` declares, a default or `required()`, and nothing else.
export const declared = defineTrial({
  version: "1.0.0",
  sandbox: "workflow",
  agentReach: { network: [] },
  params: { model: "claude-haiku-5-5", helpdesk: required() },
  workflow: () => import("./fixtures/app/workflow"),
  setup(trial) {
    const argv: string[] = [trial.params.model, trial.params.helpdesk];
    // @ts-expect-error A parameter `params` doesn't declare.
    trial.params.other;
    return { argv, observe: () => ({}) };
  },
});

export const undeclared = defineTrial({
  version: "1.0.0",
  sandbox: "workflow",
  agentReach: { network: [] },
  workflow: () => import("./fixtures/app/workflow"),
  setup(trial) {
    // @ts-expect-error No `params`, so no parameter.
    trial.params.model;
    return { observe: () => ({}) };
  },
});

export const grading = defineGrading({
  graders: [
    defineGrader({ name: "short", version: "1.0.0", grade: () => ({ verdict: "passed" }) }),
    defineGrader({
      name: "counts",
      version: "1.1.0-tag",
      readsFacts: true,
      grade: ({ facts }) => ({ numbers: { n: { value: Object.keys(facts).length } } }),
    }),
    workflowGrader(() => import("./fixtures/app/workflow"), {
      name: "tone",
      version: "2.0.0",
      manual: true,
    }),
    sentences({ agent: "claude/claude-sonnet-5-5", voters: 3, version: "1.0.0" }),
  ],
  pass: "2/3",
  compare: better.paired({ primary: "passed" }),
});

// @ts-expect-error A code grader is named.
defineGrader({ version: "1.0.0", grade: () => ({}) });

// @ts-expect-error A grader is versioned.
defineGrader({ name: "unversioned", grade: () => ({}) });

// @ts-expect-error A trial is versioned.
defineTrial({
  sandbox: "workflow",
  agentReach: { network: [] },
  workflow: () => import("./fixtures/app/workflow"),
  setup: () => ({ observe: () => ({}) }),
});

/** A version may come from a function, called once per command in the column's own checkout. */
export const versionedByFunction = defineTrial({
  version: () => "3.2.0",
  sandbox: "workflow",
  agentReach: { network: [] },
  workflow: () => import("./fixtures/app/workflow"),
  setup: () => ({ observe: () => ({}) }),
});

export const lab = defineLab({
  reuse: { days: 7 },
  ignore: ["docs/**"],
  datasets: { bench: { eval: "./desk", data: "../../bench/data", params: { helpdesk: "none" } } },
});
