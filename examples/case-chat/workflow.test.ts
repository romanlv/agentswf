import { expect, test } from "bun:test";
import { answer, noAnswer, testWorkflow } from "agentswf/testing";
import caseChat from "./workflow";

const event = { name: "case.opened" as const, data: { symptom: "checkout returns 5xx" } };
const wrote = (during: string, eventId: string, text: string) => ({
  during,
  name: "engineer:reply" as const,
  eventId,
  data: { text, author: "Dana", place: "Slack" },
});
const found = answer("The pool is exhausted.");

test("it answers a question, needs no answer to thanks, and closes when it is told the outage is over", async () => {
  const run = await testWorkflow(caseChat, {
    event,
    events: [
      wrote("investigator#1", "m1", "Is it the pool?"),
      wrote("investigator#2", "m2", "thanks"),
      wrote("investigator#3", "m3", "It's over, close it."),
    ],
    agents: {
      investigator: [
        found,
        answer("Yes, since 09:12."),
        answer(null),
        answer(async (turn) => {
          await turn.tool("close_case", { why: "the pool was raised" });
          return "I'm closing it.";
        }),
      ],
    },
  });
  expect(run.value).toEqual({ closed: "the pool was raised" });
  expect(run.answersOf("engineer")).toEqual([
    { events: ["m1"], by: "agent", text: "Yes, since 09:12." },
    { events: ["m2"], by: "agent", text: null },
    { events: ["m3"], by: "agent", text: "I'm closing it." },
  ]);
  expect(run.turnsOf("investigator")[1]?.prompt).toContain('author="Dana" place="Slack"');
});

test("a turn that asks to close and then fails still closes the case", async () => {
  const run = await testWorkflow(caseChat, {
    event,
    events: [wrote("investigator#1", "m1", "It's over, close it.")],
    agents: {
      investigator: [
        found,
        answer(async (turn) => {
          await turn.tool("close_case", { why: "it is over" });
          return noAnswer.failed("usage limit");
        }),
      ],
    },
  });
  expect(run.value).toEqual({ closed: "it is over" });
  expect(run.answersOf("engineer")).toEqual([]);
  expect(run.postsOf("engineer")).toEqual(["The pool is exhausted.", "Closed: it is over"]);
});

test("a turn that fails is tried again a minute later", async () => {
  const run = await testWorkflow(caseChat, {
    event,
    events: [wrote("investigator#1", "m1", "Is it the pool?")],
    agents: { investigator: [found, noAnswer.blocked("a permission prompt"), answer("Yes.")] },
  });
  expect(run.ending.kind).toBe("parked");
  expect(run.answersOf("engineer")).toEqual([{ events: ["m1"], by: "agent", text: "Yes." }]);
});
