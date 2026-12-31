import { describe, expect, test } from "bun:test";
import { answer, testWorkflow } from "agentswf/testing";
import nudges, { Nudge } from "./workflow";

const asked = {
  name: "question.asked" as const,
  data: {
    question: "Is the index unique?",
    nudgeAfter: "4h",
    putOff: "1d",
    maxNudges: 3,
  },
};
const writer = answer(Nudge, { text: "Any thoughts on the index?" });
const reply = (during: string, text: string) => ({
  during,
  name: "engineer:reply" as const,
  data: { text },
});
const HOUR = 3_600_000;
/** When each nudge went out, in hours from the first: the times its waits took, read from state. */
const nudgedAt = (run: Awaited<ReturnType<typeof testWorkflow>>) => {
  const posts = run.run.flatMap((line) =>
    line.kind === "took"
      ? line.took.flatMap(({ due }) => (due === undefined ? [] : [due]))
      : [],
  );
  const first = Date.parse(posts[0] ?? "");
  return posts.map((due) => Math.round((Date.parse(due) - first) / HOUR));
};

describe("nudges", () => {
  test("nudges every four hours, and gives up after the third", async () => {
    const run = await testWorkflow(nudges, {
      id: "q1",
      event: asked,
      agents: { writer },
    });
    expect(run.value).toEqual({ answer: null, nudges: 3 });
    expect(run.turnsOf("writer")).toHaveLength(3);
    expect(nudgedAt(run)).toEqual([0, 4, 8]);
  });

  test("a reply of later puts the next nudge off a day, and an answer ends it", async () => {
    const run = await testWorkflow(nudges, {
      id: "q1",
      event: asked,
      agents: { writer },
      events: [
        reply("writer#1", "later, in a meeting"),
        reply("writer#2", "Yes, it is unique."),
      ],
    });
    expect(run.value).toEqual({ answer: "Yes, it is unique.", nudges: 2 });
    // The second nudge came a day after the "later", not four hours after the first.
    expect(nudgedAt(run)).toEqual([0, 24]);
  });

  test("it parks until the next nudge its state holds", async () => {
    const run = await testWorkflow(nudges, {
      id: "q1",
      event: asked,
      agents: { writer },
      maxTimers: 0,
    });
    expect(run.ending).toMatchObject({
      kind: "parked",
      label: "awaiting an answer, 0 nudged",
      until: expect.any(String),
    });
    const until = run.ending.kind === "parked" ? run.ending.until : undefined;
    expect(run.saved).toEqual({
      nudging: { sent: 0, next: until as string },
    });
  });

  test("woken after two nudges, it goes on from there", async () => {
    const run = await testWorkflow(nudges, {
      id: "q1",
      event: asked,
      agents: { writer },
      maxTimers: 2,
    });
    const woken = await testWorkflow(nudges, {
      id: "q1",
      agents: { writer },
      earlier: { events: run.events, run: run.run },
    });
    expect(woken.value).toEqual({ answer: null, nudges: 3 });
    expect(woken.turnsOf("writer")).toHaveLength(1);
  });
});
