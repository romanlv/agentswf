import * as fs from "node:fs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineTrial } from "../index";
import * as service from "./app/service";

// One environment for the end-to-end tests: `input.json` names the scenario.
type Input = {
  scenario: string;
  argv: string[];
  stopAfter?: string;
  stubs?: Record<string, unknown>;
  stubValues?: Record<string, unknown>;
  allow?: string[];
  evidence?: "throws" | "slow" | "bad" | "outside" | "none";
  /** Returns `answer` from setup, as a trial.ts written before known good records did. */
  answer?: true;
};

export default defineTrial({
  version: "1.0.0",
  sandbox: "workflow",
  agentReach: { network: [] },
  workflow: () => import("./app/workflow"),

  async setup(trial) {
    const input: Input = trial.input;
    trial.cleanup(() => writeFileSync(join(trial.scratch, "cleaned"), input.scenario));
    if (input.scenario === "setup-throws") throw new Error("setup broke");
    if (input.scenario === "setup-slow") await Bun.sleep(30_000);
    if (input.scenario === "mock-node") trial.mock("fs", fs, {});
    if (input.scenario === "mock-twice") {
      trial.mock("service", service.client, {});
      trial.mock("service", service, {});
    }
    if (input.scenario === "env-module") {
      // A module that reads process.env as it loads: set it, import it, then mock it.
      process.env.FIXTURE_CLIENT_KEY = "case-key";
      const client = await import("./app/configured");
      trial.mock("configured", client, { send: async (text) => `faked: ${text}` });
    }
    if (input.scenario === "precondition-falsy")
      await trial.require("the site answers", () => false);
    if (input.scenario === "precondition-throws") {
      await trial.require("a fresh name", async () => {
        throw new Error("t1 is taken");
      });
    }
    if (input.scenario === "precondition-caught") {
      await trial.require("the config", () => 0).catch(() => {});
    }
    if (input.scenario === "precondition-caught-throws") {
      await trial.require("the config", () => 0).catch(() => {});
      throw new Error("no config to read");
    }
    if (input.scenario === "precondition-unawaited") void trial.require("quick", () => false);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    if (input.scenario === "precondition-late") {
      void trial.require("still fresh", async () => {
        await gate;
        return false;
      });
    }
    const answered: string = await trial.require("always", () => "yes");

    const items: string[] = input.scenario === "nothing-to-send" ? [] : ["a", "b"];
    const spies = trial.mock(
      "service",
      service,
      { list: async () => items, send: async () => {}, connect: async () => db },
      { real: ["parse"] },
    );
    const db = trial.fake<service.Db>({ name: "db1", query: async () => ["row"] });
    trial.mock("client", service.client, { ping: async () => "pong" });
    trial.mockFetch({
      "GET https://api.test/items/:id": (_request, { params }) => Response.json({ id: params.id }),
      "POST https://api.test/forms": () => new Response(null, { status: 201 }),
    });
    for (const host of input.allow ?? []) trial.mockFetch.allow(host);

    const stubs = input.stubs;
    return {
      ...(input.answer ? ({ answer: () => ({}) } as never) : {}),
      argv: input.argv,
      stopAfterStage: input.stopAfter,
      // `stubs` as functions returning the value, `stubValues` as the values themselves.
      stubStages: stubs
        ? Object.fromEntries(Object.entries(stubs).map(([name, value]) => [name, () => value]))
        : input.stubValues,
      ...(input.evidence === "none"
        ? {}
        : {
            evidence: async ({ result, stages }) => {
              if (input.scenario === "precondition-late") {
                release();
                await Bun.sleep(10);
                return {};
              }
              if (input.scenario === "require-evidence") await trial.require("late", () => true);
              if (input.evidence === "throws") throw new Error("evidence broke");
              if (input.evidence === "slow") await Bun.sleep(30_000);
              if (input.evidence === "bad") return { kept: ["out.txt"] } as never;
              if (input.evidence === "outside") return { files: ["../case/input.json"] };
              writeFileSync(join(trial.scratch, "out.txt"), "made");
              return {
                files: ["out.txt"],
                values: {
                  count: result?.count ?? null,
                  stages: Object.keys(stages),
                  sends: spies.send.mock.calls.length,
                  answered,
                  params: trial.params,
                },
              };
            },
          }),
    };
  },
});
