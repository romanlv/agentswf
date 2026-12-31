import { describe, expect, test } from "bun:test";
import {
  answer,
  noAnswer,
  type TestOptions,
  type TestRun,
  type Turn,
  testWorkflow,
} from "agentswf/testing";
import { PLAN, planner, RESULT, tester } from "./agents";
import qa from "./workflow";

const SIGN_IN = { id: "sign-in", title: "Sign in", steps: ["Open /login", "Sign in"] };
const EXPORT = { id: "export", title: "Export a report", steps: ["Open /reports", "Export"] };
const good = answer(PLAN, { cases: [SIGN_IN, EXPORT] });
const passes = answer(RESULT, { passed: true, notes: "as expected" });
const fails = answer(RESULT, { passed: false, notes: "a 500 on export" });

const ready = {
  name: "pr.ready" as const,
  data: { pr: 212, ticket: "Reports can be exported.", url: "https://pr-212.example.com" },
};
const team = { team: () => undefined };

/** Runs the first round, with what changes from one test to the next. */
const testing = (agents: NonNullable<TestOptions["agents"]>, options: object = {}) =>
  testWorkflow(qa, {
    id: "212",
    event: ready,
    agents: { planner: good, "tester-*": passes, reporter: answer("All good."), ...agents },
    participants: team,
    ...options,
  });

describe("the first round", () => {
  test("plans, tests each case as its file says, and reports", async () => {
    const run = await testing({});
    expect(run.ending).toMatchObject({ kind: "parked", label: "what the team says" });
    expect(run.postsOf("team")).toEqual(["All good."]);

    expect(run.turnsOf("planner")[0]!.prompt).toStartWith(
      "Write at most 8 test cases for pull request #212, which is about this ticket:\n\nReports can",
    );
    const opened = run.agentOf("tester-first-1");
    expect(opened.instructions).toContain("Sign in as `qa@example.com`");
    expect(run.turnsOf("tester-first-1")[0]!.prompt).toStartWith(
      "Test this at https://pr-212.example.com: Sign in\n\n- Open /login\n- Sign in\n\nStop at",
    );
  });

  test("a case that fails gets a second try, by a new tester", async () => {
    const run = await testing({ "tester-first-2": fails, "tester-first-2-again": passes });
    expect(run.turnsOf("reporter")[0]!.prompt).toContain(
      '- {"case":"Sign in","verdict":"passed","notes":"as expected"}\n- {"case":"Export a report","verdict":"flaky","notes":"as expected"}',
    );
  });

  test("a tester that can't answer leaves its case not tested", async () => {
    const stuck = noAnswer.blocked("no browser");
    const run = await testing({ "tester-first-2": stuck, "tester-first-2-again": stuck });
    expect(run.turnsOf("reporter")[0]!.prompt).toContain('"verdict":"not tested"');
  });

  test("a plan that can't be used is sent back, and the third is the last", async () => {
    const twice = answer(PLAN, { cases: [SIGN_IN, SIGN_IN] });
    const mended = await testing({ planner: [twice, good] });
    expect(mended.turnsOf("planner")[1]!.prompt).toBe(
      "Your plan can't be used. Send the whole plan again without these problems:\n- sign-in is there twice",
    );
    const stopped = await testing({ planner: twice });
    expect(stopped.ending).toMatchObject({
      kind: "stopped",
      reason: "no good plan: sign-in is there twice",
    });
  });
});

describe("talking with the team", () => {
  const question = { "team.question": 0.93, "team.retest": 0.1 };
  const request = { "team.question": 0.2, "team.retest": 0.9 };
  const says = (during: string, text: string) => ({
    during,
    name: "team:reply" as const,
    data: { author: "sam", text },
  });
  /**
   * Answers as the reporter and as the testers do, and keeps the order of it all. `asked` settles
   * once the reporter is asked something.
   */
  function workers(
    whileTesting: (turn: Turn, asked: Promise<void>) => Promise<void> | void = () => {},
  ) {
    const order: string[] = [];
    const { promise: asked, resolve } = Promise.withResolvers<void>();
    const agents = {
      reporter: answer((turn) => {
        const question = /asks:\n\n(.*)/.exec(turn.prompt)?.[1];
        order.push(question ? `asked: ${question}` : "report");
        if (question) resolve();
        return question ? `About "${question}".` : "The report.";
      }),
      "tester-*": answer(RESULT, async (turn) => {
        await whileTesting(turn, asked);
        order.push(`tested: ${turn.agent}`);
        return { passed: true, notes: "" };
      }),
    };
    return { order, agents, asked };
  }
  const askedOf = (run: TestRun<unknown>) =>
    run.turnsOf("reporter").filter(({ prompt }) => prompt.startsWith("sam asks:"));

  test("a reporter whose turn fails is replaced, and both rounds and questions go on", async () => {
    const run = await testing(
      { reporter: noAnswer.failed("it crashed"), "reporter-2": answer("All well.") },
      { decisions: { message: question }, events: [says("reporter#1", "all well?")] },
    );
    const [first, second] = run.postsOf("team");
    // Without the reporter's words, the results as they are.
    expect(first).toBe("- passed: Sign in\n- passed: Export a report");
    expect(second).toBe("All well.");
    expect(run.ending.kind).toBe("parked");
  });

  test("a question is answered while the cases are tested, with how far it is", async () => {
    const answered = Promise.withResolvers<void>();
    const order: string[] = [];
    const run = await testing(
      {
        // Done only once the answer is out: a run that waited for the round first would never end.
        "tester-first-2": answer(RESULT, async () => {
          await answered.promise;
          order.push("the last case tested");
          return { passed: true, notes: "" };
        }),
        "tester-first-1": passes,
        reporter: answer(({ prompt }) => {
          if (!prompt.startsWith("sam asks:")) return "The report.";
          order.push("the question answered");
          answered.resolve();
          return "Sign in works.";
        }),
      },
      {
        decisions: {
          // Long enough for the first case to be done.
          message: async () => {
            await Bun.sleep(300);
            return question;
          },
        },
        events: [says("tester-first-2#1", "how is it going?")],
      },
    );
    expect(order).toEqual(["the question answered", "the last case tested"]);
    expect(run.postsOf("team")).toEqual(["Sign in works.", "The report."]);
    expect(askedOf(run)[0]!.prompt).toContain(
      "sam asks:\n\nhow is it going?\n\nWhere the testing stands now:\n1 of 2 cases are tested so far.\n- passed: Sign in\n",
    );
  });

  test("a question is answered while the cases are planned", async () => {
    const { order, agents, asked } = workers();
    // Planned only once the question is out: a run that waited for the plan first would never end.
    const planning = answer(PLAN, async () => {
      await asked;
      return { cases: [SIGN_IN, EXPORT] };
    });
    const run = await testing(
      { ...agents, planner: planning },
      {
        decisions: { message: question },
        events: [says("planner#1", "have you started?")],
      },
    );
    expect(order[0]).toBe("asked: have you started?");
    expect(askedOf(run)[0]!.prompt).toContain("The test cases are being planned.");
  });

  test("with nothing to do it parks, and a message wakes it, days later, to no work done twice", async () => {
    const { order, agents } = workers();
    const done = await testing(agents);
    expect(done.ending).toMatchObject({ kind: "parked", label: "what the team says" });
    order.length = 0;

    const woken = await testWorkflow(qa, {
      id: "212",
      earlier: {
        run: done.run,
        events: [
          ...done.events,
          {
            id: "slack-1",
            name: "team:reply",
            from: "team",
            at: new Date().toISOString(),
            data: { author: "sam", text: "what was broken?" },
          },
        ],
      },
      agents,
      participants: team,
      decisions: { message: question },
    });
    expect(order).toEqual(["asked: what was broken?"]);
    expect(askedOf(woken)[0]!.prompt).toContain(
      "Where the testing stands now:\nNo test is running.",
    );
    expect(woken.ending.kind).toBe("parked");
  });

  test("a request to test again is told at once, and done by new testers", async () => {
    const { order, agents } = workers();
    const run = await testing(agents, {
      decisions: { message: request },
      events: [says("reporter#1", "fixed, try again")],
    });
    // The word that it will can be out before the first report or after it, never after the second.
    const posts = run.postsOf("team");
    expect(posts.toSorted()).toEqual(["I'll test it again.", "The report.", "The report."]);
    expect(posts.at(-1)).toBe("The report.");
    expect(order.filter((each) => each.startsWith("tested"))).toHaveLength(4);
    expect(run.agents.filter(({ key }) => key.startsWith("tester"))).toHaveLength(4);
    expect(run.turnsOf("planner")).toHaveLength(1);
  });

  test("a request to test again survives a crash before its testers are done", async () => {
    const { agents } = workers();
    const again = says("reporter#1", "fixed, try again");
    const whole = await testing(agents, { decisions: { message: request }, events: [again] });
    const taken = whole.run.findIndex((line) => line.kind === "wait" && line.state);
    const { order, agents: others } = workers();
    const run = await testWorkflow(qa, {
      id: "212",
      agents: others,
      participants: team,
      earlier: { events: whole.events, run: whole.run.slice(0, taken + 1) },
    });
    expect(order.filter((each) => each.startsWith("tested"))).toHaveLength(2);
    expect(order.filter((each) => each === "report").length).toBeGreaterThan(0);
    expect(run.saved).toEqual({ todo: { rounds: [] } });
  });

  test("a request during a round waits for it, and the run still answers", async () => {
    const { order, agents } = workers((_, asked) => asked);
    const run = await testing(agents, {
      decisions: {
        message: ({ state }: { state: unknown }) =>
          String(state).includes("again") ? request : question,
      },
      events: [says("tester-first-1#1", "test it again"), says("tester-first-1#1", "all well?")],
    });
    expect(order.indexOf("asked: all well?")).toBeLessThan(order.indexOf("report"));
    const second = order.findIndex((each) => /^tested: tester-(?!first)/.test(each));
    expect(order.indexOf("report")).toBeLessThan(second);
    expect(order.filter((each) => each === "report")).toHaveLength(2);
    expect(run.ending.kind).toBe("parked");
  });

  test("a message that is both is answered, and tested again", async () => {
    const { agents } = workers();
    const run = await testing(agents, {
      decisions: { message: { "team.question": 0.9, "team.retest": 0.95 } },
      events: [says("reporter#1", "what broke? try again please")],
    });
    expect(run.postsOf("team")).toEqual([
      "The report.",
      'About "what broke? try again please".',
      "I'll test it again.",
      "The report.",
    ]);
  });

  test("what the model isn't sure of is left alone, and it is given the message and the ticket", async () => {
    const { agents } = workers();
    const run = await testing(agents, {
      decisions: { message: { "team.question": 0.79, "team.retest": 0.89 } },
      events: [says("reporter#1", "lunch?")],
    });
    expect(run.postsOf("team")).toEqual(["The report."]);
    expect(run.decisions.map(({ state }) => state)).toEqual([
      "An agent is testing a pull request, made for this ticket:\nReports can be exported.\n\nSomeone wrote this message in the team's channel:\nlunch?",
    ]);
  });

  test("a decision model that fails loses no message: it is taken as a question", async () => {
    const { agents } = workers();
    const run = await testing(agents, {
      decisions: { message: new Error("the provider is down") },
      events: [says("reporter#1", "how did it go?")],
    });
    expect(run.postsOf("team")).toEqual(["The report.", 'About "how did it go?".']);
    expect(run.ending.kind).toBe("parked");
  });

  test("the pull request closing ends the run, in the middle of a round too", async () => {
    const { order, agents } = workers(() => Bun.sleep(300));
    const closed = { during: "tester-first-1#1", name: "pr.closed", data: { pr: 212 } };
    const run = await testing(agents, { events: [closed] });
    expect(run.value).toEqual({ pr: 212 });
    expect(order).not.toContain("report");
    expect(run.postsOf("team")).toEqual([]);
  });
});

test("the files are what the agents open with", () => {
  expect(tester.fields).toEqual({ account: "qa@example.com", concurrency: 3 });
  expect(tester.open.runtime).toEqual({ alias: "codex", placement: "headless" });
  expect(planner.open.runtime).toBe("claude");
});
