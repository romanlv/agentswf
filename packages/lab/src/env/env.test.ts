import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type EnvValue, TRIAL_ENV, type TrialSettings } from "../format/trial-env";
import type { TrialLine } from "../format/trial-file";
import { blame, readTrialLines } from "../lab/blame";

// End to end: a fixture workflow and its target.ts, run by this checkout's own `awf run` with the
// lab's preload, as a trial is. No agents, no cost.

const REPO = join(import.meta.dir, "../../../..");
const AWF = join(REPO, "packages/agentswf/src/awf.ts");
const FETCH = join(import.meta.dir, "fetch.ts");
const FIXTURES = join(import.meta.dir, "fixtures");
const base = mkdtempSync(join(tmpdir(), "awf-lab-env-"));

type Trial = {
  exitCode: number;
  stdout: string;
  stderr: string;
  /** The trial file, as written. */
  file: string;
  outcome?: string;
  value?: EnvValue;
  lines: TrialLine[];
  cleaned: boolean;
};

type Run = {
  env?: string;
  input?: Record<string, unknown>;
  settings?: Partial<TrialSettings>;
  /** The trial's parameters, as `--param` and `--vary` give them. */
  params?: Record<string, string>;
  /** Run without the lab's variables, as a person running target.ts by hand would. */
  bare?: boolean;
  /** Sent to the trial's process once its body has begun. */
  signal?: "SIGTERM" | "SIGINT";
};

/** The start event of the fixture that reads its subject from its run id. */
const seen = (mode: string) => ({
  runId: "PROJ-7",
  name: "ticket.seen",
  data: { ticket: "PROJ-7", mode },
  eventId: "seen-1",
});

let count = 0;
async function trial(run: Run): Promise<Trial> {
  const dir = join(base, String(++count));
  const [caseDir, scratch, store] = ["case", "scratch", "store"].map((name) => join(dir, name));
  for (const each of [caseDir!, scratch!, store!]) mkdirSync(each, { recursive: true });
  writeFileSync(join(caseDir!, "input.json"), JSON.stringify(run.input ?? {}));
  const trialFile = join(dir, "trial.jsonl");
  const settings: TrialSettings = {
    dataset: "fixture",
    setupMs: 10_000,
    workflowMs: 20_000,
    afterMs: 10_000,
    codeHosts: [],
    ...run.settings,
  };
  const env: Record<string, string | undefined> = { ...process.env };
  for (const name of Object.values(TRIAL_ENV)) delete env[name];
  if (!run.bare) {
    Object.assign(env, {
      [TRIAL_ENV.case]: caseDir,
      [TRIAL_ENV.trial]: trialFile,
      [TRIAL_ENV.scratch]: scratch,
      [TRIAL_ENV.root]: REPO,
      [TRIAL_ENV.settings]: JSON.stringify(settings),
      ...(run.params ? { [TRIAL_ENV.params]: JSON.stringify(run.params) } : {}),
    });
  }
  const child = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      "--preload",
      FETCH,
      AWF,
      "run",
      "--json",
      "--quiet",
      "--cwd",
      scratch!,
      "--run-root",
      store!,
      "--timeout",
      "2m",
      join(FIXTURES, run.env ?? "target.ts"),
    ],
    { cwd: REPO, env, stdout: "pipe", stderr: "pipe", stdin: "ignore" },
  );
  if (run.signal) {
    const signal = run.signal;
    void (async () => {
      for (let waited = 0; waited < 20_000; waited += 50) {
        if (existsSync(trialFile) && readFileSync(trialFile, "utf8").includes('"phase":"body"')) {
          child.kill(signal);
          return;
        }
        await Bun.sleep(50);
      }
    })();
  }
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  let record: { outcome?: string; value?: EnvValue } = {};
  try {
    record = JSON.parse(stdout);
  } catch {}
  const lines = existsSync(trialFile)
    ? readFileSync(trialFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as TrialLine)
    : [];
  return {
    exitCode,
    stdout,
    stderr,
    file: trialFile,
    ...(record.outcome ? { outcome: record.outcome } : {}),
    ...(record.value ? { value: record.value } : {}),
    lines,
    cleaned: existsSync(join(scratch!, "cleaned")),
  };
}

const phases = (t: Trial) => t.lines.flatMap((line) => ("phase" in line ? [line.phase] : []));
const errorOf = (t: Trial) => t.lines.flatMap((line) => ("error" in line ? [line.error] : []))[0];
const refusedOf = (t: Trial) =>
  t.lines.flatMap((line) => ("refused" in line ? [line.refused] : []));
const endOf = (t: Trial) => t.lines.flatMap((line) => ("end" in line ? [line.end] : []))[0];
const unusedOf = (t: Trial) =>
  t.lines.flatMap((line) => ("unused" in line ? [line.unused] : []))[0];
const timedOutOf = (t: Trial) =>
  t.lines.flatMap((line) => ("timedOut" in line ? [line.timedOut] : []))[0];

const real = Bun.serve({
  port: 0,
  fetch: async (request) =>
    new Response(request.method === "POST" ? `got ${await request.text()}` : "real"),
});

const runs = {
  plain: { input: { scenario: "plain", argv: ["plain"] } },
  params: { input: { scenario: "plain", argv: ["plain"] }, params: { model: "b", tz: "utc" } },
  catchRefused: { input: { scenario: "plain", argv: ["catch-refused"] } },
  fetch: {
    input: {
      scenario: "fetch",
      argv: [
        "fetch",
        "https://api.test/items/7",
        "https://api.test/nope",
        "https://elsewhere.test/x",
        `http://localhost:${real.port}/real`,
      ],
    },
    settings: { codeHosts: ["localhost"] },
  },
  fetchAllowed: {
    input: {
      scenario: "plain",
      argv: ["fetch", "https://elsewhere.test/x", `http://localhost:${real.port}/real`],
      allow: ["localhost"],
    },
  },
  allowUrl: { input: { scenario: "plain", argv: ["plain"], allow: ["https://tenant.test"] } },
  allowRouted: { input: { scenario: "plain", argv: ["plain"], allow: ["api.test"] } },
  fake: { input: { scenario: "plain", argv: ["fake", "close"] } },
  nothingToSend: { input: { scenario: "nothing-to-send", argv: ["plain"] } },
  class: { input: { scenario: "plain", argv: ["class"] } },
  stubbed: { input: { scenario: "plain", argv: ["plain"], stubs: { gather: ["g1", "g2"] } } },
  stubRefused: { input: { scenario: "plain", argv: ["plain"], stubs: { gather: [1, 2] } } },
  stopAfter: { input: { scenario: "plain", argv: ["plain"], stopAfter: "gather" } },
  swallow: { input: { scenario: "plain", argv: ["swallow"], stopAfter: "gather" } },
  stopAfterStop: { input: { scenario: "plain", argv: ["stop-after"], stopAfter: "gather" } },
  misspelled: { input: { scenario: "plain", argv: ["plain"], stopAfter: "gahter" } },
  stubValues: { input: { scenario: "plain", argv: ["plain"], stubValues: { gather: ["v1"] } } },
  stubUnentered: {
    input: { scenario: "plain", argv: ["plain"], stubValues: { gahter: ["v1"] } },
  },
  early: { input: { scenario: "plain", argv: ["early"], stopAfter: "decide" } },
  throws: { input: { scenario: "plain", argv: ["throw"], stopAfter: "decide" } },
  noEvidence: { input: { scenario: "plain", argv: ["plain"], evidence: "none" } },
  evidenceThrows: { input: { scenario: "plain", argv: ["plain"], evidence: "throws" } },
  evidenceSlow: {
    input: { scenario: "plain", argv: ["plain"], evidence: "slow" },
    // `limits.after` alone: setup's own limit stays long.
    settings: { afterMs: 500, setupMs: 60_000 },
  },
  evidenceBad: { input: { scenario: "plain", argv: ["plain"], evidence: "bad" } },
  evidenceOutside: { input: { scenario: "plain", argv: ["plain"], evidence: "outside" } },
  setupAnswer: { input: { scenario: "plain", argv: ["plain"], answer: true } },
  mockTwice: { input: { scenario: "mock-twice", argv: ["plain"] } },
  setupThrows: { input: { scenario: "setup-throws", argv: ["plain"] } },
  setupSlow: {
    input: { scenario: "setup-slow", argv: ["plain"] },
    // `limits.setup` alone: after's own limit stays long.
    settings: { setupMs: 300, afterMs: 60_000 },
  },
  bodySlow: { input: { scenario: "plain", argv: ["slow"] }, settings: { workflowMs: 500 } },
  mockNode: { input: { scenario: "mock-node", argv: ["plain"] } },
  envModule: { input: { scenario: "env-module", argv: ["configured"] } },
  preconditionFalsy: { input: { scenario: "precondition-falsy", argv: ["plain"] } },
  preconditionThrows: { input: { scenario: "precondition-throws", argv: ["plain"] } },
  preconditionCaught: { input: { scenario: "precondition-caught", argv: ["plain"] } },
  preconditionCaughtThrows: {
    input: { scenario: "precondition-caught-throws", argv: ["plain"] },
  },
  preconditionUnawaited: { input: { scenario: "precondition-unawaited", argv: ["plain"] } },
  preconditionLate: { input: { scenario: "precondition-late", argv: ["plain"] } },
  requireEvidence: { input: { scenario: "require-evidence", argv: ["plain"] } },
  prepare: { input: { scenario: "plain", argv: ["bad"] } },
  eventStarted: { env: "events.target.ts", input: { event: seen("plain") } },
  eventStopAfter: {
    env: "events.target.ts",
    input: { event: seen("signal"), stopAfter: "plan-seen-1" },
  },
  eventStubbed: {
    env: "events.target.ts",
    input: { event: seen("plain"), stubs: { "plan-seen-1": "given plan" } },
  },
  eventTimer: { env: "events.target.ts", input: { event: seen("timer") } },
  eventSignal: { env: "events.target.ts", input: { event: seen("signal") } },
  eventReceive: { env: "events.target.ts", input: { event: seen("receive") } },
  eventSelect: { env: "events.target.ts", input: { event: seen("select") } },
  eventSelectStopped: {
    env: "events.target.ts",
    input: { event: seen("select"), stopAfter: "plan-seen-1" },
  },
  eventKeepAlive: { env: "events.target.ts", input: { event: seen("keep-alive") } },
  eventReceiveInStage: { env: "events.target.ts", input: { event: seen("receive-in-stage") } },
  eventNotJson: {
    env: "events.target.ts",
    input: { event: { ...seen("plain"), eventId: undefined }, notJson: true },
  },
  eventUnknown: { env: "events.target.ts", input: { event: { ...seen("plain"), name: "nope" } } },
  eventNotAStart: {
    env: "events.target.ts",
    input: { event: { runId: "PROJ-7", name: "ticket.closed", data: { by: "x" } } },
  },
  eventBadData: {
    env: "events.target.ts",
    input: { event: { ...seen("plain"), data: { ticket: 7, mode: "plain" } } },
  },
  eventBadRunId: { env: "events.target.ts", input: { event: { ...seen("plain"), runId: "-x" } } },
  eventAwfId: { env: "events.target.ts", input: { event: { ...seen("plain"), eventId: "awf.x" } } },
  eventAndArgv: { env: "events.target.ts", input: { event: seen("plain"), argv: ["plain"] } },
  eventMissing: { env: "events.target.ts", input: { argv: ["plain"] } },
  eventOnPlain: { env: "events.target.ts", input: { plain: true, event: seen("plain") } },
  loadedEarly: { env: "early.target.ts" },
  located: { env: "located.target.ts" },
  missing: { env: "missing.target.ts" },
  bare: { bare: true },
  cancelTerm: { input: { scenario: "plain", argv: ["slow"] }, signal: "SIGTERM" },
  cancelInt: { input: { scenario: "plain", argv: ["slow"] }, signal: "SIGINT" },
  exits: { input: { scenario: "plain", argv: ["exit"] } },
  post: {
    input: { scenario: "plain", argv: ["post", `http://localhost:${real.port}/echo`] },
    settings: { codeHosts: ["localhost"] },
  },
  refusedFailed: { input: { scenario: "plain", argv: ["catch-refused-throw"] } },
  refusedTimedOut: {
    input: { scenario: "plain", argv: ["catch-refused-slow"] },
    settings: { workflowMs: 1_500 },
  },
} satisfies Record<string, Run>;

const results = {} as Record<keyof typeof runs, Trial>;

beforeAll(async () => {
  await Promise.all(
    Object.entries(runs).map(async ([name, run]) => {
      results[name as keyof typeof runs] = await trial(run);
    }),
  );
}, 120_000);

afterAll(() => {
  real.stop(true);
  rmSync(base, { recursive: true, force: true });
});

const PLAIN_RESULT = { mode: "plain", count: 2, sent: ["a", "b"], notes: [] };

describe("a trial that completes", () => {
  test("trial.params holds the trial's parameters, {} without them", () => {
    expect(endOf(results.params)?.values).toMatchObject({ params: { model: "b", tz: "utc" } });
    expect(endOf(results.plain)?.values).toMatchObject({ params: {} });
  });

  test("writes each phase, the workflow, unused fakes and the record, and returns it", () => {
    const t = results.plain;
    expect(t.exitCode).toBe(0);
    expect(phases(t)).toEqual(["setup", "body", "evidence", "teardown"]);
    expect(t.lines).toContainEqual({ workflow: { name: "case-fixture", version: "1.2.0" } });
    expect(endOf(t)).toEqual({
      result: PLAIN_RESULT,
      stages: { gather: ["a", "b"], decide: { count: 2, sent: ["a", "b"] } },
      stubbedStages: {},
      calls: {
        service: {
          list: [[]],
          send: [
            ["a", "hi"],
            ["b", "hi"],
          ],
          connect: [],
        },
        fake: { query: [] },
        client: { ping: [] },
      },
      requests: [],
      values: {
        count: 2,
        stages: ["gather", "decide"],
        sends: 2,
        answered: "yes",
        params: {},
      },
      files: ["out.txt"],
    });
    expect(t.value).toMatchObject({ ...endOf(t), refused: [] });
    expect(t.cleaned).toBe(true);
  });

  test("lists fakes and routes never called, refusing stand-ins left out", () => {
    expect(unusedOf(results.plain)).toEqual([
      "service.connect",
      "service.client.ping",
      "fake.query",
      "GET https://api.test/items/:id",
      "POST https://api.test/forms",
    ]);
    expect(results.plain.value?.unused).toEqual(unusedOf(results.plain));
  });

  test("leaves out a mock never called whose .mock.calls evidence read", () => {
    const t = results.nothingToSend;
    expect(endOf(t)?.values).toMatchObject({ sends: 0 });
    expect(endOf(t)?.calls.service?.send).toEqual([]);
    expect(unusedOf(t)).not.toContain("service.send");
  });

  test("a workflow that gives its own file runs", () => {
    expect(results.located.exitCode).toBe(0);
    expect(endOf(results.located)?.result).toEqual({ located: true });
  });

  test("with no evidence, the record holds no values and no files", () => {
    const t = results.noEvidence;
    expect(t.exitCode).toBe(0);
    expect(endOf(t)?.values).toBeUndefined();
    expect(endOf(t)?.files).toEqual([]);
    expect(endOf(t)?.result).toEqual(PLAIN_RESULT);
  });

  test("a mock name used twice is refused", () => {
    expect(errorOf(results.mockTwice)).toMatchObject({ by: "dataset", phase: "setup" });
    expect(errorOf(results.mockTwice)?.reason).toContain("service is named twice");
  });
});

describe("refused calls", () => {
  test("a strict mock refuses an export not given, recorded even though the workflow caught it", () => {
    const t = results.catchRefused;
    expect(t.exitCode).toBe(0);
    expect(t.value?.result).toMatchObject({
      notes: [
        "no fake for service.remove in this case: fake it, or name it in `real` if it is a pure helper",
      ],
    });
    expect(refusedOf(t)).toEqual([
      {
        what: "service.remove",
        by: "function",
        phase: "body",
        message:
          "no fake for service.remove in this case: fake it, or name it in `real` if it is a pure helper",
      },
    ]);
    expect(errorOf(t)).toMatchObject({ by: "dataset", phase: "body", code: "refused" });
    expect(t.value?.refused).toHaveLength(1);
  });

  test("a module that reads process.env as it loads: setup sets it, imports it, and mocks it, typed", () => {
    const t = results.envModule;
    expect(errorOf(t)).toBeUndefined();
    expect(t.value?.result).toMatchObject({ notes: ["faked: hi"] });
    expect(t.value?.calls.configured?.send).toEqual([["hi"]]);
  });

  test("fetch: a host the case allowed goes to the real fetch, and only that host", () => {
    const t = results.fetchAllowed;
    expect(t.value?.result).toMatchObject({
      notes: [
        "refused: reached elsewhere.test: add a route, list it in target.ts's sandbox.network.code, or trial.mockFetch.allow it",
        "200 real",
      ],
    });
    expect(refusedOf(t).map(({ what }) => what)).toEqual(["GET https://elsewhere.test/x"]);
  });

  test("trial.mockFetch.allow takes a host name, never a URL or a host the case routes", () => {
    expect(errorOf(results.allowUrl)).toMatchObject({ by: "dataset", phase: "setup" });
    expect(errorOf(results.allowUrl)?.reason).toContain("takes a host name");
    expect(errorOf(results.allowRouted)?.reason).toContain("api.test has routes in this case");
  });

  test("fetch: a route answers, an unmatched routed host and an unknown host are refused, sandbox.network.code's hosts pass", () => {
    const t = results.fetch;
    expect(t.value?.result).toMatchObject({
      notes: [
        '200 {"id":"7"}',
        "refused: no route for GET https://api.test/nope in this case: add one to trial.mockFetch",
        "refused: reached elsewhere.test: add a route, list it in target.ts's sandbox.network.code, or trial.mockFetch.allow it",
        "200 real",
      ],
    });
    expect(refusedOf(t).map(({ what, by, phase }) => ({ what, by, phase }))).toEqual([
      { what: "GET https://api.test/nope", by: "host", phase: "body" },
      { what: "GET https://elsewhere.test/x", by: "host", phase: "body" },
    ]);
    expect(errorOf(t)).toMatchObject({ by: "dataset", code: "refused" });
    expect(endOf(t)?.requests).toEqual([
      { method: "GET", url: "https://api.test/items/7" },
      { method: "GET", url: "https://api.test/nope" },
      { method: "GET", url: "https://elsewhere.test/x" },
      { method: "GET", url: `http://localhost:${real.port}/real` },
    ]);
    expect(unusedOf(t)).toContain("POST https://api.test/forms");
    expect(unusedOf(t)).not.toContain("GET https://api.test/items/:id");
  });

  test("a trial.fake from async () => db is awaited; a member not given is refused", () => {
    const t = results.fake;
    expect(t.value?.result).toMatchObject({
      notes: ["row", "db1", "no fake for fake.close in this case: fake it"],
    });
    expect(refusedOf(t).map((each) => each.what)).toEqual(["fake.close"]);
    expect(unusedOf(t)).not.toContain("service.connect");
    expect(endOf(t)?.calls.fake?.query).toEqual([["q"]]);
  });

  test("a strictly mocked module's class still works with instanceof, and a real helper runs", () => {
    expect(results.class.value?.result).toMatchObject({ notes: ["true", "a+b"] });
    expect(refusedOf(results.class)).toEqual([]);
  });
});

describe("stages", () => {
  test("a stubbed stage runs none of its work, is kept apart from the stages, and the stage after it runs live", () => {
    const t = results.stubbed;
    expect(t.exitCode).toBe(0);
    expect(endOf(t)?.stages).toEqual({ decide: { count: 2, sent: ["g1", "g2"] } });
    expect(endOf(t)?.stubbedStages).toEqual({ gather: ["g1", "g2"] });
    expect(endOf(t)?.values).toMatchObject({ stages: ["decide"] });
    expect(unusedOf(t)).toContain("service.list");
  });

  test("a stubbed value its schema refuses errors the trial as the dataset's", () => {
    const t = results.stubRefused;
    expect(t.exitCode).toBe(1);
    expect(errorOf(t)).toMatchObject({ by: "dataset", phase: "body", code: "given-refused" });
  });

  test("stopAfterStage completes the run once the stage returned, with no result", () => {
    const t = results.stopAfter;
    expect(t.exitCode).toBe(0);
    expect(t.value?.result).toBeUndefined();
    expect(endOf(t)).toMatchObject({
      stoppedAfter: "gather",
      stages: { gather: ["a", "b"] },
      values: { count: null, sends: 0 },
    });
    expect(endOf(t) && "result" in endOf(t)!).toBe(false);
  });

  test("a workflow that swallows the signal gets it again at its next stage, and completes at stopAfterStage", () => {
    const t = results.swallow;
    expect(t.exitCode).toBe(0);
    expect(endOf(t)).toMatchObject({ stoppedAfter: "gather", stages: { gather: ["a", "b"] } });
  });

  test("a wf.stop after stopAfterStage writes the record and passes through", () => {
    const t = results.stopAfterStop;
    expect(t.outcome).toBe("stopped");
    expect(endOf(t)).toMatchObject({ stoppedAfter: "gather", stages: { gather: ["a", "b"] } });
    expect(t.lines).toContainEqual({ stopped: { reason: "enough" } });
  });

  test("a misspelt stopAfterStage errors the trial as the dataset's, never entered", () => {
    const t = results.misspelled;
    expect(t.exitCode).toBe(1);
    expect(errorOf(t)).toMatchObject({ by: "dataset", phase: "body", code: "stage-not-entered" });
    expect(errorOf(t)?.reason).toContain("never entered stage gahter, which stopAfterStage names");
    expect(endOf(t)).toBeUndefined();
  });

  test("a stage stubbed with a value, not a function, returns it in place of its work", () => {
    const t = results.stubValues;
    expect(t.exitCode).toBe(0);
    expect(endOf(t)).toMatchObject({ stubbedStages: { gather: ["v1"] } });
    expect(endOf(t)?.stages).not.toHaveProperty("gather");
  });

  test("a stubbed stage the run never enters errors the trial as the dataset's", () => {
    const t = results.stubUnentered;
    expect(errorOf(t)).toMatchObject({ by: "dataset", code: "stage-not-entered" });
    expect(errorOf(t)?.reason).toContain("gahter, which stubStages names");
  });

  test("a body that returns before stopAfterStage errors the trial: the case should leave it out", () => {
    const t = results.early;
    expect(errorOf(t)).toMatchObject({ by: "dataset", code: "stage-not-entered" });
  });

  test("a workflow that throws before stopAfterStage fails as the workflow's, its evidence gathered", () => {
    const t = results.throws;
    expect(t.exitCode).toBe(1);
    expect(errorOf(t)).toEqual({ by: "workflow", phase: "body", reason: "the workflow broke" });
    expect(phases(t)).toContain("evidence");
    expect(endOf(t)).toMatchObject({ stages: {}, files: ["out.txt"] });
    expect(endOf(t) && "result" in endOf(t)!).toBe(false);
    expect(t.cleaned).toBe(true);
  });
});

describe("a workflow an event starts", () => {
  test("gets the event as wf.started and from its first receive, its id and the run id as the case names them", () => {
    const t = results.eventStarted;
    expect(t.exitCode).toBe(0);
    expect(endOf(t)?.result).toEqual({
      runId: "PROJ-7",
      started: { name: "ticket.seen", data: { ticket: "PROJ-7", mode: "plain" }, from: "operator" },
      firstReceived: true,
      plan: "plan for PROJ-7",
      act: "acted on PROJ-7",
    });
    expect(endOf(t)?.stages).toEqual({ "plan-seen-1": "plan for PROJ-7", act: "acted on PROJ-7" });
  });

  test("stopAfterStage ends it before a wait on a later event", () => {
    const t = results.eventStopAfter;
    expect(t.exitCode).toBe(0);
    expect(endOf(t)).toMatchObject({
      stoppedAfter: "plan-seen-1",
      stages: { "plan-seen-1": "plan for PROJ-7" },
    });
  });

  test("stubStages gives a stage its value", () => {
    const t = results.eventStubbed;
    expect(t.exitCode).toBe(0);
    expect(endOf(t)).toMatchObject({
      stages: { act: "acted on PROJ-7" },
      stubbedStages: { "plan-seen-1": "given plan" },
    });
  });

  test("a wait on a later event errors the trial at once as the dataset's, naming stopAfterStage", () => {
    for (const [t, what] of [
      [results.eventSignal, "race closed's closed waits for ticket.closed"],
      [results.eventSelect, "race closed's closed waits for ticket.closed"],
      [results.eventReceive, "a receive() after the one that took the start event"],
      [results.eventTimer, "a receive() after the one that took the start event"],
    ] as const) {
      expect(t.exitCode).toBe(1);
      expect(errorOf(t)).toMatchObject({ by: "dataset", phase: "body", code: "events" });
      expect(errorOf(t)?.reason).toStartWith(what);
      expect(errorOf(t)?.reason).toContain("stopAfterStage");
      expect(timedOutOf(t)).toBeUndefined();
    }
  });

  test("a select whose branch is a signal of its name takes the start event, a signal made early waits for nothing", () => {
    const t = results.eventSelectStopped;
    expect(t.exitCode).toBe(0);
    expect(endOf(t)).toMatchObject({ stoppedAfter: "plan-seen-1" });
  });

  test("an agent with keepAlive errors the trial as the dataset's, before it opens", () => {
    const t = results.eventKeepAlive;
    expect(errorOf(t)).toMatchObject({ by: "dataset", phase: "body", code: "events" });
    expect(errorOf(t)?.reason).toStartWith("agent helper has keepAlive");
  });

  test("receive() in a stage is refused as the engine refuses it", () => {
    const t = results.eventReceiveInStage;
    expect(errorOf(t)).toMatchObject({ by: "workflow", phase: "body" });
    expect(errorOf(t)?.reason).toStartWith("receive() is refused in stage early");
  });

  test("an event the workflow can't start with is refused before it runs", () => {
    const reasons = {
      eventUnknown: "declares no event nope; its events are ticket.seen, ticket.closed",
      eventNotAStart:
        "ticket.closed starts no run of case-fixture-events; its starts are ticket.seen",
      eventBadData: "ticket.seen's data does not fit its schema: /ticket: ",
      eventMissing: "starts on events: setup returns event",
      eventOnPlain: "declares no events: give it argv",
    } as const;
    for (const [name, reason] of Object.entries(reasons)) {
      const t = results[name as keyof typeof reasons];
      expect(errorOf(t)).toMatchObject({ by: "dataset", phase: "body", code: "events" });
      expect(errorOf(t)?.reason).toContain(reason);
      expect(endOf(t)).toBeUndefined();
    }
  });

  test("an event with argv, or an id awf would refuse, is a wrong setup", () => {
    expect(errorOf(results.eventAndArgv)).toMatchObject({ by: "dataset", code: "threw" });
    expect(errorOf(results.eventAndArgv)?.reason).toContain("argv and event");
    expect(errorOf(results.eventBadRunId)?.reason).toContain("event.runId");
    expect(errorOf(results.eventAwfId)?.reason).toContain("event.eventId");
    expect(errorOf(results.eventNotJson)?.reason).toContain("event.data is JSON");
  });
});

describe("evidence", () => {
  test("evidence throwing is the dataset's, and keeps no record", () => {
    const t = results.evidenceThrows;
    expect(t.exitCode).toBe(1);
    expect(errorOf(t)).toEqual({
      by: "dataset",
      phase: "evidence",
      code: "threw",
      reason: "evidence broke",
    });
    expect(endOf(t)).toBeUndefined();
    expect(t.cleaned).toBe(true);
  });

  test("evidence running past its limit times out as the dataset's", () => {
    const t = results.evidenceSlow;
    expect(timedOutOf(t)).toBe("evidence");
    expect(endOf(t)).toBeUndefined();
    expect(t.cleaned).toBe(true);
  });

  test("evidence returning another shape, or a file outside the scratch folder, is refused", () => {
    expect(errorOf(results.evidenceBad)).toMatchObject({ by: "dataset", code: "evidence" });
    expect(errorOf(results.evidenceBad)?.reason).toContain("evidence returned kept");
    expect(errorOf(results.evidenceOutside)).toMatchObject({ by: "dataset", code: "evidence" });
    expect(errorOf(results.evidenceOutside)?.reason).toContain("reaches outside trial.scratch");
  });
});

describe("whose error", () => {
  test("setup returning answer is the dataset's, naming the known good record that replaced it", () => {
    expect(errorOf(results.setupAnswer)).toMatchObject({ by: "dataset", phase: "setup" });
    expect(errorOf(results.setupAnswer)?.reason).toContain(
      "setup returned answer, which it doesn't take: a case's known good record is its key/good/record.json",
    );
  });

  test("setup throwing is the dataset's, and teardown still runs", () => {
    const t = results.setupThrows;
    expect(t.exitCode).toBe(1);
    expect(errorOf(t)).toEqual({
      by: "dataset",
      phase: "setup",
      code: "threw",
      reason: "setup broke",
    });
    expect(t.cleaned).toBe(true);
  });

  test("setup timing out writes the line, and runs teardown", () => {
    const t = results.setupSlow;
    expect(timedOutOf(t)).toBe("setup");
    expect(t.cleaned).toBe(true);
    expect(phases(t)).not.toContain("body");
  });

  test("the body timing out writes the line after the evidence it gathered, and runs teardown", () => {
    const t = results.bodySlow;
    expect(t.exitCode).toBe(1);
    expect(timedOutOf(t)).toBe("body");
    expect(endOf(t)).toMatchObject({ files: ["out.txt"] });
    expect(t.cleaned).toBe(true);
  });

  test("a failed trial.require errors the trial as the dataset's before the body runs", () => {
    const falsy = results.preconditionFalsy;
    expect(falsy.exitCode).toBe(1);
    expect(errorOf(falsy)).toEqual({
      by: "dataset",
      phase: "setup",
      code: "precondition",
      reason: 'precondition "the site answers" failed',
    });
    expect(phases(falsy)).not.toContain("body");
    expect(falsy.cleaned).toBe(true);
    expect(errorOf(results.preconditionThrows)?.reason).toBe(
      'precondition "a fresh name" failed: t1 is taken',
    );
    expect(phases(results.preconditionThrows)).not.toContain("body");
  });

  test("a failed trial.require that setup caught still holds the workflow back", () => {
    const t = results.preconditionCaught;
    expect(errorOf(t)).toMatchObject({ by: "dataset", phase: "setup", code: "precondition" });
    expect(phases(t)).not.toContain("body");
  });

  test("a failed trial.require caught, then setup throwing, is the precondition's", () => {
    expect(errorOf(results.preconditionCaughtThrows)).toEqual({
      by: "dataset",
      phase: "setup",
      code: "precondition",
      reason: 'precondition "the config" failed',
    });
  });

  test("a trial.require not awaited holds the workflow back, with no unhandled rejection", () => {
    const t = results.preconditionUnawaited;
    expect(t.stderr).not.toContain('error: precondition "quick" failed');
    expect(errorOf(t)).toEqual({
      by: "dataset",
      phase: "setup",
      code: "precondition",
      reason: 'precondition "quick" failed',
    });
    expect(phases(t)).not.toContain("body");
    expect(t.cleaned).toBe(true);
  });

  test("a trial.require not awaited that fails after setup errors the trial at its end", () => {
    const t = results.preconditionLate;
    expect(t.stderr).not.toContain('error: precondition "still fresh" failed');
    expect(errorOf(t)).toMatchObject({
      by: "dataset",
      code: "precondition",
      reason: 'precondition "still fresh" failed',
    });
    expect(endOf(t)).toBeUndefined();
    expect(t.cleaned).toBe(true);
  });

  test("trial.require outside setup is the dataset's wiring error", () => {
    expect(errorOf(results.requireEvidence)).toMatchObject({
      by: "dataset",
      phase: "evidence",
      code: "threw",
      reason: 'trial.require("late") belongs in setup, not evidence',
    });
  });

  test("trial.mock of a node: module is refused", () => {
    expect(errorOf(results.mockNode)).toMatchObject({ by: "dataset", phase: "setup" });
    expect(errorOf(results.mockNode)?.reason).toContain("trial.mock refuses node:fs");
  });

  test("the workflow's prepare refusing the argv is the dataset's", () => {
    expect(errorOf(results.prepare)).toMatchObject({ by: "dataset", code: "prepare" });
  });

  test("a workflow target.ts imported before setup is refused", () => {
    expect(errorOf(results.loadedEarly)).toMatchObject({
      by: "dataset",
      code: "workflow-loaded-early",
    });
  });

  test("a workflow module that doesn't exist is the dataset's", () => {
    expect(errorOf(results.missing)).toMatchObject({ by: "dataset", code: "workflow-missing" });
  });

  test("target.ts run without the lab is refused, saying how to run it", () => {
    const t = results.bare;
    expect(t.exitCode).toBe(2);
    expect(t.stdout).toContain("awf-lab run");
    expect(t.lines).toEqual([]);
  });
});

describe("a cancel, and an exit short of the deadline", () => {
  for (const name of ["cancelTerm", "cancelInt"] as const) {
    test(`${name === "cancelTerm" ? "SIGTERM" : "SIGINT"}: the cancel is recorded, teardown runs, and no timeout is written`, () => {
      const t = results[name];
      expect(t.lines).toContainEqual({ cancelled: "body" });
      expect(timedOutOf(t)).toBeUndefined();
      expect(t.cleaned).toBe(true);
      const blamed = blame(t.lines, {
        stderr: "",
        loginRefused: false,
        ...(t.outcome ? { outcome: t.outcome } : {}),
      });
      expect(blamed.errored).toMatchObject({ by: "lab", phase: "body" });
    });
  }

  test("process.exit in the body writes an exit, not a timeout, and teardown still runs", () => {
    const t = results.exits;
    expect(t.lines).toContainEqual({ exited: "body" });
    expect(timedOutOf(t)).toBeUndefined();
    expect(t.cleaned).toBe(true);
  });
});

test("fetch: a stream body and a built Request reach a real host whole", () => {
  expect(results.post.value?.result).toMatchObject({ notes: ["got streamed", "got built"] });
});

describe("refused calls reach the lab on a run that failed or timed out", () => {
  for (const name of ["refusedFailed", "refusedTimedOut"] as const) {
    test(name === "refusedFailed" ? "failed" : "timed out", () => {
      const t = results[name];
      expect(t.exitCode).not.toBe(0);
      expect(refusedOf(t)).toEqual([
        {
          what: "service.remove",
          by: "function",
          phase: "body",
          message:
            "no fake for service.remove in this case: fake it, or name it in `real` if it is a pure helper",
        },
      ]);
      const { lines, bad } = readTrialLines(readFileSync(t.file, "utf8"));
      expect(bad).toBe(0);
      const blamed = blame(lines, {
        stderr: "",
        loginRefused: false,
        ...(t.outcome ? { outcome: t.outcome } : {}),
      });
      expect(blamed.errored).toMatchObject({ by: "dataset", phase: "body", code: "refused" });
      expect(blamed.refused).toHaveLength(1);
    });
  }
  test("the timed-out one timed out", () => {
    expect(timedOutOf(results.refusedTimedOut)).toBe("body");
  });
});
