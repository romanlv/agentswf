// Checked by `tsc --noEmit`, never run: what `defineTarget` and the rest let a target.ts write, and what
// they refuse before any trial.

import type * as service from "./fixtures/app/service";
import {
  better,
  defineGrader,
  defineGrading,
  defineLab,
  defineTarget,
  required,
  sentences,
  workflowGrader,
} from "./index";

export const typed = defineTarget({
  version: "1.0.0",
  sandbox: { by: "workflow" },
  workflow: () => import("./fixtures/app/workflow"),

  async setup(trial) {
    const input: { today: string } = trial.input;
    const count: number = trial.readJson<{ count: number }>("x.json").count;
    const mod: typeof service = await import("./fixtures/app/service");

    const spies = trial.mock("service", mod, {
      list: async () => [input.today],
      send: async () => {},
    });
    spies.list.mockResolvedValueOnce([]);
    // @ts-expect-error An export the module doesn't have.
    trial.mock("a", mod, { nope: async () => {} });
    // @ts-expect-error Sync where the function is async.
    trial.mock("b", mod, { list: () => ["x"] });
    // @ts-expect-error A wrong parameter.
    trial.mock("c", mod, { send: async (_to: number) => {} });
    // @ts-expect-error A mock is named first.
    trial.mock(mod, {});
    trial.mock("d", mod, {}, { real: ["parse"] });

    const db = trial.fake<service.Db>({ name: "db1", query: async () => ["row"] });
    // @ts-expect-error A fake of the wrong shape.
    trial.fake<service.Db>({ query: async () => 1 });
    // @ts-expect-error A member the type doesn't have.
    trial.fake<service.Db>({ drop: async () => {} });
    trial.mock("e", mod, { connect: async () => db });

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
      stubStages: { gather: () => [input.today] },
      evidence: ({ result, stages }) => {
        // @ts-expect-error `result` is the workflow's own result, or undefined when it ended without one.
        const sent: string[] = result.sent;
        return {
          files: ["report.md"],
          values: {
            sent,
            reads: db.query.mock.calls.length + seen.length + count,
            gathered: stages.gather === undefined,
            fresh,
          },
        };
      },
    };
  },
});

/** `facts` reads the record `typed` ends in: its result and values typed, the rest unknown. */
export const typedGrading = defineGrading<typeof typed>({
  facts: (record) => {
    const reads: number = record.values?.reads ?? 0;
    const fresh: string | undefined = record.values?.fresh;
    // @ts-expect-error A value evidence never returned.
    record.values?.nope;
    // @ts-expect-error `result` is undefined for a run that stopped after a stage.
    const count: number = record.result.count;
    const decided = record.stages.decide as { count: number } | undefined;
    // @ts-expect-error A stage's value went through JSON, and is cast.
    const gathered: string[] = record.stubbedStages.gather;
    return {
      count: record.result?.count ?? count,
      reads,
      fresh: fresh ?? null,
      decided: decided?.count ?? null,
      gathered: gathered.length,
      sends: record.calls.service?.send?.length ?? 0,
      requests: record.requests.length,
      files: record.files.length,
    };
  },
});

export const badFacts = defineGrading<typeof typed>({
  // @ts-expect-error A fact is flat: an object isn't one.
  facts: (record) => ({ result: record.result }),
});

/** Stopped after a stage: no evidence, so no values. */
export const stopAfter = defineTarget({
  version: "1.0.0",
  sandbox: { by: "workflow" },
  workflow: () => import("./fixtures/app/workflow"),
  setup: () => ({ stopAfterStage: "gather" }),
});

export const stopAfterGrading = defineGrading<typeof stopAfter>({
  facts: (record) => {
    // @ts-expect-error No evidence, so its values are undefined.
    record.values.x;
    return { stopped: record.stoppedAfter ?? null };
  },
});

/** A run an event starts: the event in place of argv, never both. */
export const eventStarted = defineTarget({
  version: "1.0.0",
  sandbox: { by: "workflow" },
  workflow: () => import("./fixtures/app/events"),
  setup: () => ({
    event: {
      runId: "PROJ-7",
      name: "ticket.seen",
      data: { ticket: "PROJ-7", mode: "plain" },
      eventId: "seen-1",
    },
    stopAfterStage: "plan-seen-1",
  }),
});

export const eventAndArgv = defineTarget({
  version: "1.0.0",
  sandbox: { by: "workflow" },
  workflow: () => import("./fixtures/app/events"),
  // @ts-expect-error A run an event starts has no argv.
  setup: () => ({ argv: ["x"], event: { runId: "PROJ-7", name: "ticket.seen", data: {} } }),
});

// `trial.params` holds what `params` declares, a default or `required()`, and nothing else.
export const declared = defineTarget({
  version: "1.0.0",
  sandbox: { by: "workflow" },
  params: { model: "claude-haiku-5-5", helpdesk: required() },
  workflow: () => import("./fixtures/app/workflow"),
  setup(trial) {
    const argv: string[] = [trial.params.model, trial.params.helpdesk];
    // @ts-expect-error A parameter `params` doesn't declare.
    trial.params.other;
    return { argv };
  },
});

export const undeclared = defineTarget({
  version: "1.0.0",
  sandbox: { by: "workflow" },
  workflow: () => import("./fixtures/app/workflow"),
  setup(trial) {
    // @ts-expect-error No `params`, so no parameter.
    trial.params.model;
    return {};
  },
});

export const grading = defineGrading({
  graders: [
    defineGrader({
      name: "short",
      version: "1.0.0",
      reads: "trial",
      grade: ({ result, kept }) => ({ verdict: result && kept ? "passed" : "failed" }),
    }),
    defineGrader({
      name: "counts",
      version: "1.1.0-tag",
      reads: "facts",
      grade: ({ facts }) => ({ numbers: { n: { value: Object.keys(facts).length } } }),
    }),
    defineGrader({
      name: "factsAlone",
      version: "1.0.0",
      reads: "facts",
      // @ts-expect-error A grader of the facts alone is given no result.
      grade: ({ result }) => ({ verdict: result ? "passed" : "failed" }),
    }),
    workflowGrader(() => import("./fixtures/app/workflow"), {
      name: "tone",
      version: "2.0.0",
      reads: "trial",
      manual: true,
    }),
    sentences({ agent: "claude/claude-sonnet-5-5", voters: 3, version: "1.0.0" }),
    sentences({ name: "other", agent: "codex/gpt-5.5", version: "1.0.0", manual: true }),
  ],
  pass: "2/3",
  compare: better.paired({ primary: "passed" }),
});

// @ts-expect-error A code grader is named.
defineGrader({ version: "1.0.0", reads: "facts", grade: () => ({}) });

// @ts-expect-error A grader is versioned.
defineGrader({ name: "unversioned", reads: "facts", grade: () => ({}) });

// @ts-expect-error A grader says what it reads.
defineGrader({ name: "unread", version: "1.0.0", grade: () => ({}) });

// @ts-expect-error A trial is versioned.
defineTarget({
  sandbox: { by: "workflow" },
  workflow: () => import("./fixtures/app/workflow"),
  setup: () => ({}),
});

/** A version may come from a function, called once per command in the column's own checkout. */
export const versionedByFunction = defineTarget({
  version: () => "3.2.0",
  sandbox: { by: "workflow" },
  workflow: () => import("./fixtures/app/workflow"),
  setup: () => ({}),
});

/** No sandbox: the lab's box, everything closed; limits by phase. */
export const boxedByDefault = defineTarget({
  version: "1.0.0",
  limits: { setup: "2m", workflow: "5m", after: "2m" },
  workflow: () => import("./fixtures/app/workflow"),
  setup: () => ({}),
});

export const opened = defineTarget({
  version: "1.0.0",
  sandbox: {
    by: "lab",
    provider: "srt",
    network: { agents: ["*.example.com"], code: ["api.example.com"], webSearch: true, sockets: [] },
  },
  workflow: () => import("./fixtures/app/workflow"),
  setup: () => ({}),
});

defineTarget({
  version: "1.0.0",
  // @ts-expect-error The sandbox is an object: { by: "workflow" }.
  sandbox: "workflow",
  workflow: () => import("./fixtures/app/workflow"),
  setup: () => ({}),
});

defineTarget({
  version: "1.0.0",
  // @ts-expect-error A limit names its phase: limits: { workflow: "5m" }.
  timeout: "5m",
  workflow: () => import("./fixtures/app/workflow"),
  setup: () => ({}),
});

export const lab = defineLab({
  reuse: { days: 7 },
  ignore: ["docs/**"],
  datasets: { bench: { eval: "./desk", data: "../../bench/data", params: { helpdesk: "none" } } },
});
