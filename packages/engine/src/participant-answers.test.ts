import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { EventLine, RunLine } from "@agentswf/contract/records";
import {
  AgentEnded,
  type AgentRef,
  defineWorkflow,
  type JsonValue,
  type ParticipantRef,
  ParticipantReply,
  tool,
  type WorkflowContext,
} from "@agentswf/contract/workflow";
import { createSingleSessionHostFactory } from "@agentswf/harness";
import { createFakeAdapter, type FakeAdapterTurnContext } from "@agentswf/harness/testing";
import { appendIn } from "./in-lines";
import { inboxCommand } from "./inbox-command";
import { OPERATOR_ALIASES } from "./operator-aliases";
import { ANSWER_SCHEMA, type AnsweringAgent, ParticipantAnswers } from "./participant-answers";
import { readRunLines } from "./run-lines";
import { GIVE_UP_TEXT, type UnansweredMessage } from "./run-policy/answers";
import { createRun, logFile, readEvents } from "./runs";
import { claimLines, createTempRunDirs, future, submit } from "./testing";
import { RunWaits } from "./waits";
import { runWorkflow } from "./workflow-runner";
import { answer, noAnswer, testWorkflow } from "./workflow-testing";

const dirs = createTempRunDirs();
afterAll(() => dirs.cleanup());

const Go = { type: "object", properties: {} } as const;
const chatEvents = {
  go: Go,
  "engineer:reply": ParticipantReply,
  "agent:ended": AgentEnded,
};
type Chat = WorkflowContext<typeof chatEvents>;

const chatRun = (run: (wf: Chat) => Promise<JsonValue>) =>
  defineWorkflow({
    meta: { name: "chat", description: "Answers its engineer." },
    file: import.meta.path,
    events: chatEvents,
    run,
  });

const openAgent = (wf: Chat, key = "agent") => wf.agents.open({ key, runtime: "codex" });
const connect = (wf: Chat) => wf.participants.connect({ key: "engineer", answers: true });
const chat = (engineer: ParticipantRef, agent: AgentRef) =>
  engineer.answerWith(agent, (messages) => ({ prompt: messages }));

/** Answers whatever each wait takes, until it parks. */
const loop = chatRun(async (wf) => {
  const engineer = await connect(wf);
  const agent = await openAgent(wf);
  for (;;) {
    await wf.receive();
    await chat(engineer, agent);
  }
});

const says = (text: string | null) => answer(ANSWER_SCHEMA, { answer: text });

let sent = Date.now() - 3_600_000;
const message = (id: string, text: string, more: Partial<ParticipantReply> = {}): EventLine => {
  sent += 1_000;
  return {
    id,
    name: "participant:reply",
    from: "engineer",
    at: new Date(sent).toISOString(),
    data: { text, ...more },
  };
};

const answered = (lines: readonly RunLine[]) =>
  lines.flatMap((line) =>
    line.kind === "answered" ? [{ events: line.events, by: line.by, text: line.text }] : [],
  );
const failures = (lines: readonly RunLine[]) =>
  lines.flatMap((line) =>
    line.kind === "answer-failed"
      ? [
          {
            events: line.events,
            minutes: Math.round(Math.max(0, Date.parse(line.retry) - Date.parse(line.at)) / 60_000),
            untried: line.untried ?? false,
          },
        ]
      : [],
  );
const copies = async (dir: string) =>
  (await readEvents(dir)).flatMap((event) =>
    event.kind === "participant-post" ? [{ text: event.text, answers: event.answers }] : [],
  );

test("a turn per thread, the longest waiting first, each settling only what it was given", async () => {
  const lateTaken = Promise.withResolvers<void>();
  const run = await testWorkflow(
    chatRun(async (wf) => {
      const engineer = await connect(wf);
      const agent = await openAgent(wf);
      await wf.receive();
      const answering = chat(engineer, agent);
      const [late] = await wf.receive();
      lateTaken.resolve();
      return [late?.id ?? null, await answering, await chat(engineer, agent)];
    }),
    {
      earlier: {
        events: [
          message("m1", "same as last week?", { thread: "a" }),
          message("m2", "thanks", { thread: "b" }),
          message("m3", "safe to deploy?", { thread: "a" }),
        ],
      },
      events: [
        {
          during: "agent#1",
          name: "engineer:reply",
          eventId: "m4",
          data: { text: "?", thread: "a" },
        },
      ],
      agents: {
        agent: [
          answer(ANSWER_SCHEMA, async () => {
            await lateTaken.promise;
            return { answer: "Yes." };
          }),
          says(null),
          says("Go on."),
        ],
      },
    },
  );
  expect(run.value).toEqual(["m4", "answered", "none"]);
  expect(answered(run.run)).toEqual([
    { events: ["m1", "m3"], by: "agent", text: "Yes." },
    { events: ["m2"], by: "agent", text: null },
    { events: ["m4"], by: "agent", text: "Go on." },
  ]);
  expect(run.postsOf("engineer")).toEqual(["Yes.", "Go on."]);
  expect(run.turns[0]?.prompt).toContain("same as last week?");
  expect(run.turns[0]?.prompt).toContain("safe to deploy?");
  expect(run.turns[0]?.prompt).not.toContain("thanks");
});

test("a reply in the batch the run connects during is answered; one an earlier version handled isn't", async () => {
  const old = await testWorkflow(
    chatRun(async (wf) => {
      await wf.participants.connect({ key: "engineer" });
      for (;;) await wf.receive();
    }),
    { earlier: { events: [message("old", "handled the old way")] } },
  );
  const run = await testWorkflow(
    chatRun(async (wf) => {
      await wf.receive();
      return chat(await connect(wf), await openAgent(wf));
    }),
    {
      earlier: { events: [...old.events, message("new", "hello?")], run: old.run },
      agents: { agent: says("Hello.") },
    },
  );
  expect(answered(run.run)).toEqual([{ events: ["new"], by: "agent", text: "Hello." }]);
});

test("failures wait longer each time; a new message is due at once, and has its own five tries", async () => {
  const run = await testWorkflow(loop, {
    earlier: { events: [message("m1", "anyone?")] },
    events: [
      { during: "agent#1", name: "engineer:reply", eventId: "m2", data: { text: "hello?" } },
    ],
    agents: { agent: [...Array(5).fill(noAnswer.blocked("a usage limit")), says("Here.")] },
  });
  const [first, second] = run.run.filter((line) => line.kind === "answer-failed");
  expect(Date.parse(second!.at)).toBeLessThan(Date.parse(first!.at) + 30_000);
  expect(failures(run.run)).toEqual([
    { events: ["m1"], minutes: 1, untried: false },
    { events: ["m1", "m2"], minutes: 1, untried: false },
    { events: ["m1", "m2"], minutes: 10, untried: false },
    { events: ["m1", "m2"], minutes: 60, untried: false },
    { events: ["m2"], minutes: 240, untried: false },
  ]);
  expect(answered(run.run)).toEqual([
    { events: ["m1"], by: "awf", text: GIVE_UP_TEXT },
    { events: ["m2"], by: "agent", text: "Here." },
  ]);
  expect(run.postsOf("engineer")).toEqual([GIVE_UP_TEXT, "Here."]);
});

test("a closed agent uses up no try, and every thread due waits for a retry to come", async () => {
  const run = await testWorkflow(
    chatRun(async (wf) => {
      const engineer = await connect(wf);
      const agent = await openAgent(wf);
      await wf.receive();
      const before = engineer.retryAt() === null;
      await agent.close();
      const outcome = await chat(engineer, agent);
      return [before, outcome, (engineer.retryAt()?.getTime() ?? 0) > wf.now().getTime()];
    }),
    {
      earlier: {
        events: [message("m1", "a?", { thread: "a" }), message("m2", "b?", { thread: "b" })],
      },
    },
  );
  expect(run.value).toEqual([true, "failed", true]);
  expect(failures(run.run)).toEqual([
    { events: ["m1"], minutes: 1, untried: true },
    { events: ["m2"], minutes: 1, untried: true },
  ]);
});

test("a loop that starts other turns starts none on an agent a failed turn closed", async () => {
  const seen: string[] = [];
  await testWorkflow(
    chatRun(async (wf) => {
      const engineer = await connect(wf);
      const agent = await openAgent(wf);
      for (;;) {
        const events = await wf.receive();
        const outcome = await chat(engineer, agent);
        seen.push(`${events.map(({ name }) => name).join()} ${outcome}`);
        if (outcome === "failed") continue;
        await agent.start({ prompt: "Look." });
      }
    }),
    {
      earlier: { events: [message("m1", "hello?")] },
      events: [{ during: "agent#1", name: "go", data: {} }],
      agents: { agent: noAnswer.failed("expired login") },
      maxTimers: 0,
    },
  );
  expect(seen).toEqual(["engineer:reply failed", "go failed"]);
});

test("a thread too long for one turn takes several, and a failed one holds the rest to its retry", async () => {
  const ids = ["m1", "m2", "m3", "m4", "m5"];
  const run = await testWorkflow(loop, {
    earlier: { events: ids.map((id) => message(id, "x".repeat(20_000))) },
    agents: { agent: [noAnswer.blocked("a usage limit"), answer("First."), answer("Last.")] },
  });
  expect(failures(run.run)).toEqual([
    { events: ["m1", "m2", "m3", "m4"], minutes: 1, untried: false },
    { events: ["m5"], minutes: 1, untried: true },
  ]);
  expect(run.answersOf("engineer")).toEqual([
    { events: ["m1", "m2", "m3", "m4"], by: "agent", text: "First." },
    { events: ["m5"], by: "agent", text: "Last." },
  ]);
});

test("a message a gated workflow leaves is answered later, and never keeps the run waking", async () => {
  let gateOpen = false;
  let waits = 0;
  const gated = chatRun(async (wf) => {
    const engineer = await connect(wf);
    const agent = await openAgent(wf);
    for (;;) {
      await wf.receive();
      waits += 1;
      if (gateOpen) await chat(engineer, agent);
    }
  });
  const first = await testWorkflow(gated, { earlier: { events: [message("m1", "hello?")] } });
  expect(first.ending.kind).toBe("parked");
  waits = 0;
  const second = await testWorkflow(gated, {
    earlier: { events: first.events, run: first.run },
    event: { name: "go", data: {}, eventId: "g1" },
  });
  expect(second.ending).toMatchObject({ kind: "parked" });
  expect(second.ending).not.toHaveProperty("until");
  expect(waits, "the event and the claim's one retry").toBeLessThanOrEqual(2);
  gateOpen = true;
  const third = await testWorkflow(gated, {
    earlier: { events: second.events, run: second.run },
    event: { name: "go", data: {}, eventId: "g2" },
    agents: { agent: [says("Hello.")] },
  });
  expect(answered(third.run)).toEqual([{ events: ["m1"], by: "agent", text: "Hello." }]);
  expect(third.ending.kind).toBe("parked");
});

test("busy: two calls at once, and an agent in a turn of the workflow's", async () => {
  const run = await testWorkflow(
    chatRun(async (wf) => {
      const engineer = await connect(wf);
      const agent = await openAgent(wf);
      await wf.receive();
      const other = await openAgent(wf, "other");
      const both = await Promise.all([chat(engineer, agent), chat(engineer, other)]);
      await agent.start({ prompt: "Look." });
      await wf.receive();
      const during = await chat(engineer, agent);
      return [...both, during];
    }),
    {
      earlier: { events: [message("m1", "hello?")] },
      events: [{ during: "agent#2", name: "engineer:reply", data: { text: "and?" } }],
      agents: {
        agent: [
          says("Hello."),
          answer(async () => {
            await Bun.sleep(300);
            return "looked";
          }),
        ],
      },
    },
  );
  expect(run.value).toEqual(["answered", "busy", "busy"]);
  expect(failures(run.run)).toEqual([]);
});

const work = (ms: number) =>
  answer(async () => {
    await Bun.sleep(ms);
    return "done";
  });
const answers = (text: string) => ({ by: "agent" as const, text });

/** Takes `ms` to read what is unanswered, after `reads` at full speed: time in which a run could park. */
function slowRead({ reads, ms }: { reads: number; ms: number }): Disposable {
  const read = RunWaits.prototype.unanswered;
  let left = reads;
  const spy = spyOn(RunWaits.prototype, "unanswered").mockImplementation(async function (
    this: RunWaits,
    participant,
  ) {
    if (left-- === 0) await Bun.sleep(ms);
    return read.call(this, participant);
  });
  return { [Symbol.dispose]: () => spy.mockRestore() };
}

test("a message that finds the agent in a message operation is answered once that ends", async () => {
  // The read of what to make due again, longer than a wait goes without looking whether to park.
  using _ = slowRead({ reads: 1, ms: 1_100 });
  const run = await testWorkflow(
    chatRun(async (wf) => {
      const engineer = await connect(wf);
      const lead = await wf.participants.connect({ key: "lead" });
      const agent = await openAgent(wf);
      await wf.messages.allow({ between: [lead, agent], purpose: "steer" });
      for (;;) {
        await wf.receive();
        await chat(engineer, agent);
      }
    }),
    {
      events: [
        { during: "agent#1", name: "engineer:reply", eventId: "m1", data: { text: "hello?" } },
      ],
      participants: {
        lead: (item) => (item.kind === "route" ? item.send("look at the pool") : undefined),
      },
      messages: { agent: () => Bun.sleep(400) },
      agents: { agent: says("Hello.") },
    },
  );
  expect(run.answersOf("engineer")).toEqual([{ events: ["m1"], ...answers("Hello.") }]);
  expect(failures(run.run)).toEqual([{ events: ["m1"], minutes: 0, untried: true }]);
});

test("a message that finds the agent in another branch's run() is answered once that ends, each time", async () => {
  const run = await testWorkflow(
    chatRun(async (wf) => {
      const engineer = await connect(wf);
      const agent = await openAgent(wf);
      const answeredOnce = Promise.withResolvers<void>();
      await Promise.all([
        (async () => {
          await agent.run({ prompt: "Work." });
          await answeredOnce.promise;
          await agent.run({ prompt: "Work on." });
        })(),
        (async () => {
          for (;;) {
            await wf.receive();
            if ((await chat(engineer, agent)) === "answered") answeredOnce.resolve();
          }
        })(),
      ]);
      return null;
    }),
    {
      earlier: { events: [message("m1", "hello?")] },
      events: [
        { during: "agent#3", name: "engineer:reply", eventId: "m2", data: { text: "and?" } },
      ],
      agents: { agent: [work(300), says("Hello."), work(300), says("Yes.")] },
    },
  );
  expect(run.answersOf("engineer")).toEqual([
    { events: ["m1"], ...answers("Hello.") },
    { events: ["m2"], ...answers("Yes.") },
  ]);
});

test("two participants' messages on one agent are both answered, in a select loop too", async () => {
  const run = await testWorkflow(
    defineWorkflow({
      meta: { name: "chat", description: "Answers two people." },
      file: import.meta.path,
      events: { ...chatEvents, "lead:reply": ParticipantReply },
      run: async (wf) => {
        const agent = await wf.agents.open({ key: "agent", runtime: "codex" });
        const people = [
          await wf.participants.connect({ key: "engineer", answers: true }),
          await wf.participants.connect({ key: "lead", answers: true }),
        ] as const;
        await wf.receive();
        const chatAll = () => Promise.all(people.map((person) => chat(person, agent)));
        await chatAll();
        const [engineer, lead] = people;
        const wakes = wf.select({
          engineer: wf.at(() => engineer.retryAt()),
          lead: wf.at(() => lead.retryAt()),
        });
        for await (const _ of wakes) await chatAll();
        return null;
      },
    }),
    {
      earlier: { events: [message("m1", "hello?"), { ...message("n1", "and me?"), from: "lead" }] },
      agents: { agent: [says("One."), says("Two.")] },
    },
  );
  const texts = ["engineer", "lead"].flatMap((key) => run.answersOf(key).map(({ text }) => text));
  expect(texts.sort()).toEqual(["One.", "Two."]);
});

/** Answers on a select, noting the next retry as each wake finds it. */
const selecting = (retries: (number | undefined)[] = []) =>
  chatRun(async (wf) => {
    const engineer = await connect(wf);
    const agent = await openAgent(wf);
    const wakes = wf.select({
      reply: wf.signal("engineer:reply"),
      chat: wf.at(() => engineer.retryAt()),
    });
    for await (const _ of wakes) {
      retries.push(engineer.retryAt()?.getTime());
      await chat(engineer, agent);
    }
    return null;
  });

test("a select loop parked until a retry is woken for it in a later attempt", async () => {
  const first = await testWorkflow(selecting(), {
    earlier: { events: [message("m1", "hello?")] },
    agents: { agent: noAnswer.blocked("a usage limit") },
    maxTimers: 0,
  });
  expect(first.ending).toMatchObject({ kind: "parked", until: expect.any(String) });
  const second = await testWorkflow(selecting(), {
    earlier: { events: first.events, run: first.run },
    agents: { agent: says("Hello.") },
  });
  expect(second.answersOf("engineer")).toEqual([{ events: ["m1"], ...answers("Hello.") }]);
});

test("retryAt is the next retry to come, not the one that has just woken the loop", async () => {
  const retries: (number | undefined)[] = [];
  const blocked = noAnswer.blocked("a usage limit");
  const run = await testWorkflow(selecting(retries), {
    earlier: { events: [message("m1", "a?", { thread: "a" })] },
    events: [
      {
        during: "agent#1",
        name: "engineer:reply",
        eventId: "m2",
        data: { text: "b?", thread: "b" },
      },
    ],
    agents: { agent: [blocked, blocked, says("A."), says("B.")] },
  });
  const due = run.run.flatMap((line) =>
    line.kind === "answer-failed" ? [Date.parse(line.retry)] : [],
  );
  expect(due[1]).toBeGreaterThan(due[0]!);
  expect(retries).toEqual([undefined, due[0], due[1], undefined]);
});

test("a turn cut short by its agent's close uses up no try", async () => {
  const run = await testWorkflow(
    chatRun(async (wf) => {
      const engineer = await connect(wf);
      const agent = await openAgent(wf);
      await wf.receive();
      const answering = chat(engineer, agent);
      await wf.receive();
      await agent.close();
      return answering;
    }),
    {
      earlier: { events: [message("m1", "hello?")] },
      events: [{ during: "agent#1", name: "go", data: {} }],
      agents: { agent: work(5_000) },
    },
  );
  expect(run.value).toBe("failed");
  expect(failures(run.run)).toEqual([{ events: ["m1"], minutes: 1, untried: true }]);
});

test("a run waiting beside answerWith doesn't park before its turn", async () => {
  using _ = slowRead({ reads: 0, ms: 300 });
  const run = await testWorkflow(
    chatRun(async (wf) => {
      const engineer = await connect(wf);
      const agent = await openAgent(wf);
      await wf.receive();
      const answering = chat(engineer, agent);
      await wf.receive();
      return answering;
    }),
    {
      earlier: { events: [message("m1", "hello?")] },
      agents: { agent: says("Hello.") },
    },
  );
  expect(run.answersOf("engineer")).toEqual([{ events: ["m1"], ...answers("Hello.") }]);
});

test("a message taken as answerWith looks for the last time is answered by that call", async () => {
  const looking = Promise.withResolvers<void>();
  const taken: UnansweredMessage[] = [];
  let looks = 0;
  const waits = {
    unanswered: async () => {
      looks += 1;
      if (looks > 1) return [...taken];
      await looking.promise;
      return [];
    },
    settleMessages: async () => void taken.splice(0),
  } as unknown as RunWaits;
  const people = new ParticipantAnswers({
    participant: "engineer",
    waits,
    textDir: dirs.tempRunDir(),
    now: Date.now,
    ending: () => false,
    copy: async () => undefined,
    warn: () => undefined,
    beside: () => undefined,
  });
  let turns = 0;
  const agent: AnsweringAgent = {
    key: "agent",
    closedReason: () => undefined,
    busy: () => false,
    hasStartedTurn: () => false,
    idle: async () => undefined,
    readsRunFolder: false,
    run: async () => {
      turns += 1;
      return { answered: true, value: { answer: "Hello." } } as never;
    },
  };
  const first = people.answerWith(agent, (prompt) => ({ prompt }));
  taken.push({
    participant: "engineer",
    event: { ...message("m1", "hello?"), origin: "in" } as never,
    tries: 0,
  });
  expect(await people.answerWith(agent, (prompt) => ({ prompt }))).toBe("busy");
  looking.resolve();
  expect(await first).toBe("answered");
  expect(turns).toBe(1);
});

test("two answers to one message at once settle it once", async () => {
  const run = await testWorkflow(
    chatRun(async (wf) => {
      const engineer = await connect(wf);
      const [event] = await wf.receive();
      return Promise.all(["One.", "Two."].map((text) => engineer.answer(event!, text)));
    }),
    { earlier: { events: [message("m1", "hello?")] } },
  );
  expect((run.value as boolean[]).filter(Boolean)).toHaveLength(1);
  expect(run.postsOf("engineer")).toHaveLength(1);
});

test("a message acknowledged before the run began to answer is refused, saying why", async () => {
  const run = await testWorkflow(
    chatRun(async (wf) => {
      await wf.race("first", { reply: wf.signal("engineer:reply") });
      return (await connect(wf)).answer({ id: "m1" }, "Hello.").then(String, String);
    }),
    { earlier: { events: [message("m1", "hello?")] } },
  );
  expect(run.value).toContain('"m1" was taken and acknowledged before the run connected engineer');
});

test("a test sees what its own attempt answered, not what an earlier one did", async () => {
  const first = await testWorkflow(loop, {
    earlier: { events: [message("m1", "hello?")] },
    agents: { agent: answer("Hello.") },
  });
  const second = await testWorkflow(loop, {
    earlier: { events: [...first.events, message("m2", "thanks, and?")], run: first.run },
    agents: { agent: answer("Nothing more.") },
  });
  expect(second.answersOf("engineer")).toEqual([
    { events: ["m2"], by: "agent", text: "Nothing more." },
  ]);
  expect(second.postsOf("engineer")).toEqual(["Nothing more."]);
  const text = chatRun(async (wf) => {
    await (await openAgent(wf)).run({ prompt: "Look." });
    return null;
  });
  await expect(testWorkflow(text, { agents: { agent: answer(null) } })).rejects.toThrow(
    "null answers only a turn of answerWith",
  );
});

test("answer settles a message once, and refuses one no wait took", async () => {
  const run = await testWorkflow(
    chatRun(async (wf) => {
      const engineer = await connect(wf);
      const agent = await openAgent(wf);
      const [event] = await wf.receive();
      const first = await engineer.answer(event!, "Trying again now.");
      const second = await engineer.answer(event!, "Twice?");
      const unknown = await engineer.answer({ id: "nope" }, "Who?").catch(String);
      return [first, second, unknown, await chat(engineer, agent)];
    }),
    { earlier: { events: [message("m1", "retry it")] } },
  );
  expect(run.value).toEqual([true, false, expect.stringContaining('"nope" is none'), "none"]);
  expect(run.postsOf("engineer")).toEqual(["Trying again now."]);
  expect(answered(run.run)).toEqual([
    { events: ["m1"], by: "workflow", text: "Trying again now." },
  ]);
});

test("a turn with a schema of its own fails the run, and uses up no try", async () => {
  const run = await testWorkflow(
    chatRun(async (wf) => {
      const engineer = await connect(wf);
      const agent = await openAgent(wf);
      await wf.receive();
      return engineer.answerWith(agent, (messages) => ({ prompt: messages, schema: Go }) as never);
    }),
    { earlier: { events: [message("m1", "hello?")] } },
  );
  expect(() => run.value).toThrow("takes no schema");
  expect(failures(run.run)).toEqual([]);
});

test("answering without what it needs is refused, naming the fix", async () => {
  const run = await testWorkflow(
    chatRun(async (wf) => {
      const plain = await wf.participants.connect({ key: "engineer" });
      const agent = await openAgent(wf);
      return [
        await chat(plain, agent).catch(String),
        await plain.answer({ id: "m1" }, "hi").catch(String),
        await wf.participants.connect({ key: "lead", answers: true }).then(() => "", String),
      ];
    }),
  );
  const [chatting, answering, undeclared] = run.value as string[];
  for (const refusal of [chatting, answering])
    expect(refusal).toContain('connect({ key: "engineer", answers: true })');
  expect(undeclared).toContain('declare "lead:reply": ParticipantReply');
  const plain = await testWorkflow(
    defineWorkflow({
      meta: { name: "plain", description: "No events." },
      run: (wf) =>
        wf.participants.connect({ key: "engineer", answers: true }).then(() => "", String),
    }),
  );
  expect(plain.value).toContain('declare "engineer:reply": ParticipantReply');
});

test("it answers while another agent is mid-turn in an open stage", async () => {
  const settled = Promise.withResolvers<void>();
  const run = await testWorkflow(
    chatRun(async (wf) => {
      const engineer = await connect(wf);
      const [agent, other] = [await openAgent(wf), await openAgent(wf, "other")];
      const events = await wf.receive();
      await Promise.all([
        wf.stage("work", async () => {
          await other.run({ prompt: "Work." });
        }),
        (async () => {
          await engineer.answer(events[0]!, "On it.");
          await chat(engineer, agent);
          settled.resolve();
        })(),
      ]);
      return null;
    }),
    {
      earlier: {
        events: [message("m1", "a?", { thread: "a" }), message("m2", "b?", { thread: "b" })],
      },
      agents: {
        agent: says("Yes."),
        other: answer(async () => {
          await settled.promise;
          return "done";
        }),
      },
    },
  );
  expect(run.postsOf("engineer")).toEqual(["On it.", "Yes."]);
  expect(run.stages).toMatchObject([{ name: "work", outcome: "succeeded" }]);
});

/** A run kept on disk between attempts, its agent's turns answered by `act`. */
async function keptRun(events: EventLine[]) {
  const runRoot = dirs.tempRunDir();
  const run = await createRun(runRoot, {
    id: "k",
    workflow: "chat",
    argv: [],
    cwd: process.cwd(),
    sandbox: null,
  });
  for (const line of events) await appendIn(run.dir, line);
  const attempt = async (
    n: number,
    act: (context: FakeAdapterTurnContext) => Promise<unknown>,
    signal?: AbortSignal,
  ) => {
    const adapter = createFakeAdapter({
      harnesses: ["codex"],
      continues: true,
      script: (context) => ({
        act: async () => {
          await act(context);
        },
      }),
    });
    const ended = await runWorkflow(loop, null, {
      runRoot,
      run: {
        dir: run.dir,
        id: "k",
        ...(await claimLines(run.dir, n)),
        events: true,
        park: async () => undefined,
      },
      runtime: { aliases: OPERATOR_ALIASES, host: createSingleSessionHostFactory(adapter) },
      deadline: future(),
      ...(signal ? { signal } : {}),
    }).then(() => "returned", String);
    return { ended, turns: adapter.turns };
  };
  const lines = async () => (await readRunLines(run.dir)).lines;
  return { runRoot, dir: run.dir, attempt, lines };
}

const yes = ({ binding }: FakeAdapterTurnContext) => submit(binding!, { answer: "Yes." });

test("an answer whose copy can't be written is settled, and the next attempt copies it once", async () => {
  const { dir, attempt, lines } = await keptRun([message("m1", "hello?")]);
  const log = logFile(dir);
  const { ended } = await attempt(1, async (context) => {
    await rm(log);
    await mkdir(log);
    await yes(context);
  });
  expect(ended).toContain("parked");
  expect(answered(await lines())).toEqual([{ events: ["m1"], by: "agent", text: "Yes." }]);
  expect(failures(await lines())).toEqual([]);
  await rm(log, { recursive: true });
  for (const n of [2, 3]) {
    expect((await attempt(n, yes)).turns).toEqual([]);
    expect(await copies(dir)).toEqual([{ text: "Yes.", answers: ["m1"] }]);
  }
});

test("a run stopped during the turn records no failed try, and the next attempt runs it again", async () => {
  const { attempt, lines } = await keptRun([message("m1", "hello?")]);
  const stopping = new AbortController();
  await attempt(
    1,
    async ({ signal }) => {
      stopping.abort(new Error("stopped"));
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        signal.addEventListener("abort", () => resolve());
      });
    },
    stopping.signal,
  );
  expect(failures(await lines())).toEqual([]);
  await attempt(2, yes);
  expect(answered(await lines())).toEqual([{ events: ["m1"], by: "agent", text: "Yes." }]);
  expect(failures(await lines()).filter(({ untried }) => !untried)).toEqual([]);
});

test("a turn that calls a tool and then fails keeps the request, and its second call changes nothing", async () => {
  const requests: string[] = [];
  let closed = 0;
  const run = await testWorkflow(
    chatRun(async (wf) => {
      const engineer = await connect(wf);
      const agent = await wf.agents.open({
        key: "agent",
        runtime: "codex",
        tools: {
          close_case: tool({
            description: "Close the case.",
            handler: () => {
              if (requests.length > 0) return "It is being closed already.";
              requests.push("close");
              return "It will be closed.";
            },
          }),
        },
      });
      const outcomes: string[] = [];
      while (outcomes.at(-1) !== "answered") {
        await wf.receive();
        outcomes.push(await chat(engineer, agent));
        if (requests.length > closed) closed += 1;
      }
      return [...outcomes, closed];
    }),
    {
      earlier: { events: [message("m1", "it's fixed, close it")] },
      agents: {
        agent: [
          answer(ANSWER_SCHEMA, async (turn) => {
            await turn.tool("close_case");
            return noAnswer.blocked("a usage limit");
          }),
          answer(ANSWER_SCHEMA, async (turn) => {
            const said = await turn.tool("close_case");
            return { answer: said.kind === "result" ? (said.output ?? null) : null };
          }),
        ],
      },
    },
  );
  expect(run.value).toEqual(["failed", "answered", 1]);
  expect(run.postsOf("engineer")).toEqual(["It is being closed already."]);
});

const long = `${"log line\n".repeat(5_000)}the end`;

test("an agent in a sandbox is told a very long message was cut, and given no path", async () => {
  const run = await testWorkflow(
    chatRun(async (wf) => {
      const engineer = await connect(wf);
      const agent = await wf.agents.open({ key: "agent", runtime: "codex", sandbox: { srt: {} } });
      await wf.receive();
      return chat(engineer, agent);
    }),
    { earlier: { events: [message("m1", long)] }, agents: { agent: says("Read.") } },
  );
  const [opening] = run.turns[0]!.prompt.split("\n");
  expect(opening).toContain(" cut=");
  expect(opening).not.toContain(" whole=");
});

test("a very long message is cut, and its whole text is in the run's folder", async () => {
  const { attempt } = await keptRun([message("m1", long)]);
  const { turns } = await attempt(1, yes);
  const prompt = turns[0]!.prompt;
  expect(prompt).not.toContain("the end");
  const path = /whole="([^"]+)"/.exec(prompt)?.[1];
  expect(await Bun.file(path!).text()).toBe(long);
});

describe("an attempt killed", () => {
  async function crash(when: "before" | "after") {
    const { runRoot, dir, lines } = await keptRun([message("m1", "same as last week?")]);
    const attempt = (n: number, killed: string) =>
      Bun.spawn(
        [
          process.execPath,
          join(import.meta.dir, "answer-crash.fixture.ts"),
          runRoot,
          String(n),
          killed,
        ],
        { stdout: "inherit", stderr: "inherit" },
      ).exited;
    const posted = () => copies(dir);
    const turns = async () =>
      (await Bun.file(join(runRoot, "turns")).text()).split("\n").length - 1;
    expect(await attempt(1, when)).not.toBe(0);
    expect(await posted()).toEqual([]);
    return { runRoot, attempt, posted, turns, lines };
  }
  const once = [{ text: "Yes, the same.", answers: ["m1"] }];

  test("between the agent's answer and its line runs the turn again", async () => {
    const { attempt, posted, turns, lines } = await crash("before");
    expect(await attempt(2, "never")).toBe(0);
    expect(await turns()).toBe(2);
    expect(await posted()).toEqual(once);
    expect(answered(await lines())).toHaveLength(1);
  }, 30_000);

  test("between the line and its copy posts the answer once, on this attempt and the next", async () => {
    const { runRoot, attempt, posted, turns } = await crash("after");
    for (const n of [2, 3]) {
      expect(await attempt(n, "never")).toBe(0);
      expect(await posted()).toEqual(once);
    }
    expect(await turns()).toBe(1);
    const shown: string[] = [];
    await inboxCommand(
      ["chat/k", "--json", "--run-root", runRoot],
      runRoot,
      {
        stdout: (line) => shown.push(line),
        stderr: () => undefined,
      },
      { home: runRoot },
    );
    const posts = shown.map((line) => JSON.parse(line)).filter(({ kind }) => kind === "post");
    expect(posts).toMatchObject(once);
  }, 30_000);
});
