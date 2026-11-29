import * as fs from "node:fs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineTrial } from "../index";
import * as service from "./app/service";

// One environment for the end-to-end tests: `input.json` names the scenario.
type Input = {
  scenario: string;
  argv: string[];
  until?: string;
  given?: Record<string, unknown>;
  givenValues?: Record<string, unknown>;
  allow?: string[];
  facts?: "null" | "undefined" | "object" | "reserved";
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
    if (input.scenario === "mock-node") trial.mock(fs, {});
    if (input.scenario === "env-module") {
      // A module that reads process.env as it loads: set it, import it, then mock it.
      process.env.FIXTURE_CLIENT_KEY = "case-key";
      const client = await import("./app/configured");
      trial.mock(client, { send: async (text) => `faked: ${text}` });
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
      service,
      { list: async () => items, send: async () => {}, connect: async () => db },
      { real: ["parse"] },
    );
    const db = trial.fake<service.Db>({ name: "db1", query: async () => ["row"] });
    trial.mock(service.client, { ping: async () => "pong" });
    trial.mockFetch({
      "GET https://api.test/items/:id": (_request, { params }) => Response.json({ id: params.id }),
      "POST https://api.test/forms": () => new Response(null, { status: 201 }),
    });
    for (const host of input.allow ?? []) trial.mockFetch.allow(host);

    const given = input.given;
    return {
      argv: input.argv,
      until: input.until,
      // `given` as functions returning the value, `givenValues` as the values themselves.
      stages: given
        ? Object.fromEntries(Object.entries(given).map(([name, value]) => [name, () => value]))
        : input.givenValues,
      observe: (result, { stages }) => {
        if (input.scenario === "precondition-late") {
          release();
          return Bun.sleep(10).then(() => ({ late: true }));
        }
        if (input.scenario === "require-observe") {
          return trial.require("late", () => true).then(() => ({ late: true }));
        }
        if (input.facts === "undefined") return { missing: (result as { nope?: string }).nope };
        if (input.facts === "object") return { stages: stages as never };
        if (input.facts === "reserved") return { _turns: 1 };
        return {
          count: result?.count ?? null,
          notes: result?.notes.join("|") ?? null,
          sends: spies.send.mock.calls.length,
          gathered: JSON.stringify(stages.gather ?? null),
          requests: trial.mockFetch.requests
            .map((request) => `${request.method} ${request.url}`)
            .join("|"),
          none: input.facts === "null" ? null : "x",
          answered,
          params: JSON.stringify(trial.params),
        };
      },
    };
  },
});
