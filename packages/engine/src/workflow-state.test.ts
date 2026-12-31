// `wf.state` and `wf.commitState` in whole runs. A crash is a run continued from what its files held at
// some line: `cut` gives the next attempt the first lines of one that went on.
import { afterAll, describe, expect, test } from "bun:test";
import type { EventLine, RunLine } from "@agentswf/contract/records";
import {
  defineWorkflow,
  type State,
  tool,
  type WorkflowContext,
} from "@agentswf/contract/workflow";
import { createSingleSessionHostFactory } from "@agentswf/harness";
import { createFakeAdapter } from "@agentswf/harness/testing";
import { OPERATOR_ALIASES } from "./operator-aliases";
import { readRunLines } from "./run-lines";
import { createRun } from "./runs";
import { claimLines, createTempRunDirs, future } from "./testing";
import { runWorkflow } from "./workflow-runner";
import { answer, type TestOptions, type TestRun, testWorkflow } from "./workflow-testing";

const runDirs = createTempRunDirs();
afterAll(() => runDirs.cleanup());

const Any = { type: "object", properties: {} } as const;
const TRUE = { type: "boolean" } as const;

type Wf = WorkflowContext<{ go: typeof Any }>;

const looping = (run: (wf: Wf) => Promise<null>) =>
  defineWorkflow({
    meta: { name: "looping", description: "Keeps state between events." },
    file: import.meta.path,
    events: { go: Any },
    run,
  });

const sent = (...ids: string[]): EventLine[] =>
  ids.map((id, n) => ({
    id,
    name: "go",
    data: {},
    from: "operator",
    at: new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString(),
  }));

/** The workflow on `events`, after what earlier attempts left in `run`. */
const running = (
  workflow: ReturnType<typeof looping>,
  events: EventLine[],
  run: readonly RunLine[] = [],
  options: Omit<TestOptions<null, { go: typeof Any }>, "earlier" | "event"> = {},
) => testWorkflow(workflow, { ...options, earlier: { events, run } });

/** The lines up to the first `kind` line that `when` picks, itself included. */
function through(
  { run }: TestRun<unknown>,
  kind: RunLine["kind"],
  when: (line: RunLine) => boolean = () => true,
): RunLine[] {
  const at = run.findIndex((line) => line.kind === kind && when(line));
  expect(at).toBeGreaterThanOrEqual(0);
  return run.slice(0, at + 1);
}
const stagesDone = (run: readonly RunLine[]) =>
  run.flatMap((line) => (line.kind === "stage" && line.outcome === "succeeded" ? [line.name] : []));

/** Applies each event's id to the state in a loop, `handle` in the middle of it. */
const applying = (
  handle: (wf: Wf, id: string, seen: State<{ ids: string[] }>) => Promise<void> = async () => {},
) =>
  looping(async (wf) => {
    const seen = wf.state("seen", { ids: [] as string[] });
    for await (const { go } of wf.select({ go: wf.signal("go") })) {
      seen.set((s) => {
        s.ids.push(go.id);
      });
      await handle(wf, go.id, seen);
    }
    return null;
  });

describe("when a change is saved", () => {
  test("the first value at once, and a change with an event in hand in the line that acknowledges it", async () => {
    const run = await running(applying(), sent("a"));
    expect(run.saved).toEqual({ seen: { ids: ["a"] } });
    const saves = run.run.filter((line) => "state" in line);
    expect(saves).toMatchObject([
      { kind: "state", state: [{ name: "seen", value: { ids: [] } }] },
      { kind: "wait", acks: ["a"], state: [{ name: "seen", value: { ids: ["a"] } }] },
    ]);
  });

  test("a first value given in a handler, at once, though its event comes again", async () => {
    const run = await running(
      looping(async (wf) => {
        await wf.receive();
        wf.state("late", { n: 0 });
        await wf.stage("after", async () => {});
        await wf.receive();
        return null;
      }),
      sent("a"),
    );
    const kinds = run.run.map((line) => line.kind);
    expect(kinds.slice(0, 5)).toEqual(["claimed", "wait", "took", "state", "stage"]);
  });

  test("a time read from state is in hand as an event is", async () => {
    const run = await running(
      looping(async (wf) => {
        const s = wf.state("s", { sent: 0, next: wf.after("1h").toISOString() as string | null });
        for await (const _ of wf.select({
          due: wf.at(() => (s.value.next === null ? null : new Date(s.value.next))),
        }))
          s.set((d) => {
            d.sent++;
            d.next = null;
          });
        return null;
      }),
      [],
    );
    expect(run.run.filter((line) => line.kind === "state")).toHaveLength(1);
    expect(run.run.findLast((line) => line.kind === "wait" && line.acks)).toMatchObject({
      state: [{ name: "s", value: { sent: 1, next: null } }],
    });
  });

  test("code left running when the body returns changes nothing", async () => {
    let accepted = 0;
    const ended = Promise.withResolvers<string>();
    const run = await running(
      looping(async (wf) => {
        const n = wf.state("n", { n: 0 });
        void (async () => {
          for (;;) {
            try {
              n.set((s) => {
                s.n = accepted + 1;
              });
              accepted++;
            } catch (error) {
              return ended.resolve(String(error));
            }
            await new Promise(setImmediate);
          }
        })();
        await wf.commitState();
        return null;
      }),
      [],
    );
    expect(await ended.promise).toContain("the attempt has ended");
    expect(run.saved).toEqual({ n: { n: accepted } });
  });

  test("with nothing in hand, at once, before the line of a stage after it", async () => {
    const run = await running(
      looping(async (wf) => {
        const n = wf.state("n", { n: 0 });
        n.set((s) => {
          s.n = 1;
        });
        await wf.stage("after", async () => {});
        await wf.receive();
        return null;
      }),
      sent("a"),
    );
    const kinds = run.run.map((line) => line.kind);
    expect(kinds.slice(0, 5)).toEqual(["claimed", "state", "state", "stage", "wait"]);
    expect(run.saved).toEqual({ n: { n: 1 } });
  });

  test("a crash in a handler takes the state back, and the event comes again", async () => {
    const whole = await running(
      applying((wf, id) => wf.stage(`did-${id}`, async () => {})),
      sent("a", "b"),
    );
    const cut = through(whole, "stage");
    const again = await running(
      applying((wf, id) => wf.stage(`did-${id}`, async () => {})),
      sent("a", "b"),
      cut,
    );
    expect(again.saved).toEqual({ seen: { ids: ["a", "b"] } });
    expect(stagesDone(again.run)).toEqual(["did-a", "did-b"]);
  });

  test("commitState finishes the event: it doesn't come again, and later changes are saved at once", async () => {
    const committing = applying(async (wf, _id, seen) => {
      await wf.commitState();
      seen.set((s) => {
        s.ids.push("later");
      });
      await wf.stage("work", async () => {});
    });
    const whole = await running(committing, sent("a"));
    const commit = whole.run.find((line) => line.kind === "state" && line.acks);
    expect(commit).toMatchObject({ acks: ["a"], state: [{ value: { ids: ["a"] } }] });
    const afterCommit = await running(
      committing,
      sent("a"),
      through(whole, "state", (line) => line === commit),
    );
    expect(afterCommit.saved).toEqual({ seen: { ids: ["a"] } });
    const afterLater = await running(committing, sent("a"), through(whole, "stage"));
    expect(afterLater.saved).toEqual({ seen: { ids: ["a", "later"] } });
  });

  test("commitState finishes a receive's whole batch, changed state or none", async () => {
    const batch = looping(async (wf) => {
      wf.log(String((await wf.receive()).length));
      await wf.commitState();
      await wf.stage("work", async () => {});
      wf.log(String((await wf.receive()).length));
      return null;
    });
    const whole = await running(batch, sent("a", "b"));
    expect(whole.run.find((line) => line.kind === "state")).toMatchObject({
      acks: ["a", "b"],
      state: [],
    });
    const again = await running(batch, sent("a", "b"), through(whole, "stage"));
    expect(again.logs).toEqual([]);
    expect(again.ending.kind).toBe("parked");
  });

  test("commitState before the loop leaves an earlier attempt's event to come again", async () => {
    const early = looping(async (wf) => {
      const seen = wf.state("seen", { ids: [] as string[] });
      await wf.commitState();
      for await (const { go } of wf.select({ go: wf.signal("go") }))
        seen.set((s) => {
          s.ids.push(go.id);
        });
      return null;
    });
    const whole = await running(early, sent("a"));
    const again = await running(early, sent("a"), through(whole, "took"));
    expect(again.saved).toEqual({ seen: { ids: ["a"] } });
  });

  test("a run parked at a sleep in a handler takes the state back, and so does one that fails", async () => {
    const sleeping = applying((wf, id) => wf.sleep(`pause-${id}`, "1d"));
    const parked = await running(sleeping, sent("a"), [], { maxTimers: 0 });
    expect(parked.ending.kind).toBe("parked");
    expect(parked.saved).toEqual({ seen: { ids: [] } });
    const woken = await running(sleeping, sent("a"), parked.run);
    expect(woken.saved).toEqual({ seen: { ids: ["a"] } });

    const failed = await running(
      applying(async () => {
        throw new Error("broke");
      }),
      sent("a"),
    );
    expect(failed.ending.kind).toBe("failed");
    expect(failed.saved).toEqual({ seen: { ids: [] } });
    expect((await running(applying(), sent("a"), failed.run)).saved).toEqual({
      seen: { ids: ["a"] },
    });
  });

  test("a race in a handler keeps the change in hand", async () => {
    const run = await running(
      applying((wf, id) => wf.sleep(`pause-${id}`, "1m")),
      sent("a"),
    );
    const race = run.run.findIndex((line) => line.kind === "race");
    const saved = run.run.findIndex((line) => line.kind === "wait" && line.state);
    expect(saved).toBeGreaterThan(race);
    expect(run.saved).toEqual({ seen: { ids: ["a"] } });
  });

  test("returning with an event in hand records neither, so a redo of its stage gets both back", async () => {
    let answers = 0;
    const returning = looping(async (wf) => {
      const seen = wf.state("seen", { ids: [] as string[] });
      for await (const { go } of wf.select({ go: wf.signal("go") })) {
        seen.set((s) => {
          s.ids.push(go.id);
        });
        await wf.stage(`reply-${seen.value.ids.length}`, async () => {
          answers++;
        });
        return null;
      }
      return null;
    });
    const whole = await running(returning, sent("a"));
    expect(whole.ending.kind).toBe("completed");
    expect(whole.saved).toEqual({ seen: { ids: [] } });
    const redone = await running(returning, sent("a"), whole.run, { fromStage: "reply-1" });
    expect(redone.ending.kind).toBe("completed");
    expect(answers).toBe(2);
  });

  test("a change made as the body returns is on disk", async () => {
    const run = await running(
      looping(async (wf) => {
        const n = wf.state("n", { n: 0 });
        n.set((s) => {
          s.n = 7;
        });
        return null;
      }),
      sent("a"),
    );
    expect(run.saved).toEqual({ n: { n: 7 } });
  });

  test("a change beside the loop is saved at once while it waits, and moves the time it reads", async () => {
    const run = await running(
      looping(async (wf) => {
        const due = wf.state("due", { at: null as string | null });
        const beside = wf
          .stage("work", async () => {})
          .then(() =>
            due.set((s) => {
              s.at = wf.now().toISOString();
            }),
          );
        for await (const next of wf.select({
          due: wf.at(() => (due.value.at === null ? null : new Date(due.value.at))),
        }))
          if (next.due) {
            await beside;
            return null;
          }
        return null;
      }),
      [],
    );
    expect(run.ending.kind).toBe("completed");
  });
});

describe("a change made as the run ends", () => {
  /** A run that sets `n` to 7 and then ends as `end` does, each of its lines written by `write`. */
  async function ending(
    end: () => null,
    write: (line: RunLine, append: () => Promise<void>) => Promise<void>,
  ) {
    const runRoot = runDirs.tempRunDir();
    const workflow = looping(async (wf) => {
      wf.state("n", { n: 0 }).set((s) => {
        s.n = 7;
      });
      return end();
    });
    const run = await createRun(runRoot, {
      workflow: "looping",
      argv: [],
      cwd: runRoot,
      sandbox: null,
    });
    const { lines, ops } = await claimLines(run.dir, 1);
    const append: typeof lines.append = (line, after) =>
      write(line, () => lines.append(line, after));
    const adapter = createFakeAdapter({ harnesses: ["codex"], script: () => ({}) });
    const ended = runWorkflow(workflow, null, {
      runRoot,
      run: { dir: run.dir, id: run.record.id, lines: { ...lines, append }, ops, events: true },
      runtime: { aliases: OPERATOR_ALIASES, host: createSingleSessionHostFactory(adapter) },
      deadline: future(),
    });
    return { ended, dir: run.dir };
  }

  test("fails a run that returns when it can't be written, rather than complete without it", async () => {
    const { ended } = await ending(
      () => null,
      async (line, append) => {
        if (JSON.stringify(line).includes('"n":7')) throw new Error("disk full");
        await append();
      },
    );
    await expect(ended).rejects.toThrow("disk full");
  });

  test("is on disk before a failed attempt ends", async () => {
    const { ended, dir } = await ending(
      () => {
        throw new Error("broke");
      },
      async (_, append) => {
        await Bun.sleep(300);
        await append();
      },
    );
    await expect(ended).rejects.toThrow("broke");
    expect({ ...(await readRunLines(dir)).view.state }).toEqual({ n: { n: 7 } });
  });
});

describe("the value", () => {
  test("a field newer code added is filled from its first value, and the rest kept", async () => {
    const before = await running(applying(), sent("a"));
    const newer = looping(async (wf) => {
      const seen = wf.state("seen", { ids: [] as string[], pass: 3 });
      wf.log(JSON.stringify(seen.value));
      await wf.receive();
      return null;
    });
    const after = await running(newer, sent("a"), before.run);
    expect(after.logs[0]?.message).toBe('{"ids":["a"],"pass":3}');
    expect(after.saved).toEqual({ seen: { ids: ["a"], pass: 3 } });
  });

  test("a change is whole or nothing, and a value once read stays as it was", async () => {
    const run = await running(
      looping(async (wf) => {
        const s = wf.state("s", { list: [1], on: false });
        const read = s.value;
        const refused = (change: Parameters<typeof s.set>[0], why: string) =>
          expect(() => s.set(change)).toThrow(why);
        refused((d) => {
          d.list.push(2);
          throw new Error("half way");
        }, "half way");
        refused(
          (async (d: { on: boolean }) => {
            d.on = true;
          }) as never,
          "async",
        );
        refused((d) => {
          (d as { list?: number[] }).list = undefined;
        }, "JSON");
        refused((d) => {
          (d as { at?: unknown }).at = new Date();
        }, "Date as its ISO string");
        refused((d) => {
          delete (d as { on?: boolean }).on;
        }, "removes on");
        refused(() => s.set(() => {}), "inside its own change");
        expect(s.value).toBe(read);
        s.set((d) => d.list.push(3));
        expect(read).toEqual({ list: [1], on: false });
        expect(s.value).toEqual({ list: [1, 3], on: false });
        expect(() => (s.value.list as number[]).push(4)).toThrow();
        return null;
      }),
      [],
    );
    expect(run.ending).toMatchObject({ kind: "completed" });
    expect(run.saved).toEqual({ s: { list: [1, 3], on: false } });
  });
});

describe("where it is refused", () => {
  test("a wrong name, a second handle, a first value that isn't an object of JSON", async () => {
    const run = await running(
      looping(async (wf) => {
        wf.state("s", {});
        expect(() => wf.state("s", {})).toThrow("open in this attempt already");
        expect(() => wf.state("S", {})).toThrow("lowercase");
        expect(() => wf.state("t", [])).toThrow("an object");
        expect(() => wf.state("t", { at: new Date() })).toThrow("ISO string");
        return null;
      }),
      [],
    );
    expect(run.ending).toMatchObject({ kind: "completed" });
  });

  test("in a stage, in a tool's handler, and in a time's read", async () => {
    const run = await running(
      looping(async (wf) => {
        const s = wf.state("s", { n: 0 });
        const refused = async (where: string) => {
          expect(() => s.set(() => {})).toThrow(where);
          expect(() => wf.state("other", {})).toThrow(where);
          await expect(wf.commitState()).rejects.toThrow(where);
        };
        await wf.stage("work", () => refused("in stage work"));
        const agent = await wf.agents.open({
          key: "worker",
          runtime: "codex",
          tools: {
            poke: tool({
              description: "Pokes.",
              handler: async () => {
                await refused("in a tool's handler");
                return "poked";
              },
            }),
          },
        });
        const { outcome } = await agent.run({ prompt: "poke" });
        expect(outcome).toMatchObject({ value: expect.stringContaining("poked") });
        const loop = wf.select({
          due: wf.at(() => {
            s.set(() => {});
            return null;
          }),
        });
        await expect(loop[Symbol.asyncIterator]().next()).rejects.toThrow("only reads");
        return null;
      }),
      [],
      [],
      {
        agents: {
          worker: answer(async (turn) => {
            const poked = await turn.tool("poke");
            return JSON.stringify(poked);
          }),
        },
      },
    );
    expect(run.ending).toMatchObject({ kind: "completed" });
  });

  test("in a workflow without events", async () => {
    const run = await testWorkflow(
      defineWorkflow({
        meta: { name: "plain", description: "No events." },
        async run(wf) {
          wf.state("s", {});
          return null;
        },
      }),
      {},
    );
    expect(run.ending).toMatchObject({
      kind: "failed",
      reason: expect.stringContaining("declares events"),
    });
  });
});

describe("a run killed at any line", () => {
  /** A repeatable sequence of numbers under 1. */
  function randomOf(seed: number) {
    let state = seed;
    return () => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return state / 2_147_483_648;
    };
  }

  /**
   * Records each event once, one at a time or, for an even seed, by the batch. An event may ask for a
   * job, done after the event is finished with, by what the state says; it may do a stage or pause
   * first, or commit with no job to do.
   */
  function randomWorkflow(seed: number, ids: readonly string[]) {
    const random = randomOf(seed);
    const batches = seed % 2 === 0;
    const plans = new Map(
      ids.map((id) => [
        id,
        {
          stage: random() < 0.5,
          pause: random() < 0.3,
          commit: random() < 0.4,
          job: random() < 0.5,
        },
      ]),
    );
    const workflow = looping(async (wf) => {
      const seen = wf.state("seen", { ids: [] as string[] });
      const jobs = wf.state("jobs", { todo: [] as string[], done: [] as string[] });
      const beside = wf.state("beside", { steps: [] as number[] });
      void (async () => {
        for (let n = beside.value.steps.length + 1; n <= 6; n++) {
          await Bun.sleep(1);
          beside.set((s) => s.steps.push(n));
        }
      })().catch(() => undefined);
      const work = async () => {
        for (const id of jobs.value.todo) {
          await wf.stage(`job-${id}`, { result: TRUE }, async () => true);
          jobs.set((s) => {
            s.todo.shift();
            s.done.push(id);
          });
        }
      };
      const handle = async (batch: readonly string[]) => {
        for (const id of batch) {
          const plan = plans.get(id)!;
          seen.set((s) => {
            s.ids.push(id);
          });
          if (plan.stage) await wf.stage(`did-${id}`, async () => {});
          if (plan.pause) await wf.sleep(`pause-${id}`, "1m");
          if (plan.job) jobs.set((s) => s.todo.push(id));
        }
        if (batch.some((id) => plans.get(id)!.commit || plans.get(id)!.job)) await wf.commitState();
        await work();
      };
      await work();
      if (batches) for (;;) await handle((await wf.receive()).map(({ id }) => id));
      for await (const { go } of wf.select({ go: wf.signal("go") })) await handle([go.id]);
      return null;
    });
    const done = ids.filter((id) => plans.get(id)!.job);
    /** What it saved, once the steps beside its loop, which a park cuts off, are seen to be in order. */
    const savedBy = ({ saved: { beside, ...saved } }: TestRun<unknown>) => {
      const { steps } = beside as { steps: number[] };
      expect(steps).toEqual(steps.map((_, index) => index + 1));
      return saved;
    };
    return { workflow, savedBy, saved: { seen: { ids: [...ids] }, jobs: { todo: [], done } } };
  }

  test.each([1, 2, 3, 4])(
    "loses no event's change and applies none twice, seed %d",
    async (seed) => {
      const ids = ["a", "b", "c", "d"];
      const { workflow, saved, savedBy } = randomWorkflow(seed, ids);
      const random = randomOf(seed + 100);
      const whole = await running(workflow, sent(...ids));
      expect(savedBy(whole)).toEqual(saved);
      await Promise.all(
        whole.run.map(async (_, at) => {
          const once = await running(workflow, sent(...ids), whole.run.slice(0, at + 1));
          expect({ at, saved: savedBy(once) }).toEqual({ at, saved });
          // And killed again, anywhere in the attempt that went on.
          const second = at + 1 + Math.floor(random() * (once.run.length - at));
          const twice = await running(workflow, sent(...ids), once.run.slice(0, second));
          expect({ at, second, saved: savedBy(twice) }).toEqual({ at, second, saved });
          const done = stagesDone(twice.run);
          expect(done).toHaveLength(new Set(done).size);
        }),
      );
    },
    30_000,
  );

  test("someone's request to run again gives one pass more, not two", async () => {
    let passes: string[] = [];
    const qa = looping(async (wf) => {
      const state = wf.state("qa", { pass: 1, rerun: false, working: false });
      const advance = async () => {
        while (state.value.rerun || state.value.working) {
          if (!state.value.working)
            state.set((s) => {
              Object.assign(s, { pass: s.pass + 1, rerun: false, working: true });
            });
          await wf.stage(`pass-${state.value.pass}`, async () => {});
          state.set((s) => {
            s.working = false;
          });
        }
      };
      await advance();
      for await (const _ of wf.select({ go: wf.signal("go") })) {
        state.set((s) => {
          s.rerun = true;
        });
        await wf.commitState();
        await advance();
      }
      return null;
    });
    const whole = await running(qa, sent("rerun"));
    for (let at = 1; at <= whole.run.length; at++) {
      const again = await running(qa, sent("rerun"), whole.run.slice(0, at));
      passes = stagesDone(again.run);
      expect({ at, passes }).toEqual({ at, passes: ["pass-2"] });
    }
  });
});
