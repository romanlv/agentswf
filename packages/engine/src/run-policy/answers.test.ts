import { describe, expect, test } from "bun:test";
import {
  type EventLine,
  OPERATOR_WAKE,
  type RunLine,
  type WaitTake,
} from "@agentswf/contract/records";
import { afterFailure, dueThreads, pendingRetries, retryAtOnce, strandedMessages } from "./answers";
import {
  type DerivedIds,
  foldWaits,
  hasWork,
  nextTimer,
  untakenAtReturn,
  wakeCause,
} from "./waits";

const ids: DerivedIds = {
  timer: (name) => `awf.timer.${name}`,
  retry: (participant, attempt, due) => `awf.timer.${participant}.${attempt}.${due}`,
  at: (branch, due) => `awf.at.${branch}.${due}`,
};
const T = Date.parse("2026-12-24T19:00:00.000Z");
const MINUTE = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const head = (attempt = 1, ms = T) => ({ attempt, at: iso(ms) });
const reply = (id: string, from = "engineer"): EventLine => ({
  at: iso(T),
  id,
  name: "participant:reply",
  data: { text: id },
  from,
});
const wait = (acks?: string[], takes?: WaitTake[]): RunLine => ({
  kind: "wait",
  ...head(),
  ...(acks ? { acks } : {}),
  ...(takes ? { takes } : {}),
});
const took = (...ids: string[]): RunLine => ({
  kind: "took",
  ...head(),
  took: ids.map((id) => ({ id })),
});
const answering: RunLine = { kind: "answering", ...head(), participant: "engineer" };
const answered = (...events: string[]): RunLine => ({
  kind: "answered",
  ...head(),
  participant: "engineer",
  events,
  by: "agent",
  text: "Yes.",
});
const failed = (events: string[], retry: number, more: { untried?: true; ms?: number } = {}) =>
  ({
    kind: "answer-failed",
    ...head(1, more.ms),
    participant: "engineer",
    events,
    reason: "login expired",
    retry: iso(retry),
    ...(more.untried ? { untried: true } : {}),
  }) satisfies RunLine;
const fold = (lines: RunLine[], events: EventLine[], now = T) =>
  foldWaits({ lines, events, now, ids });
const unanswered = (state: ReturnType<typeof fold>) =>
  state.unanswered.map(({ event, tries }) => [event.id, tries]);

test("of two people's retries at the same time, a select's took is of one", () => {
  const lead = { participant: "lead" };
  const lines: RunLine[] = [
    answering,
    { ...answering, ...lead },
    took("m1", "n1"),
    failed(["m1"], T),
    { ...failed(["n1"], T), ...lead },
  ];
  const events = [reply("m1"), reply("n1", "lead")];
  const due = (more: RunLine[]) =>
    [...pendingRetries(fold([...lines, ...more], events).unanswered)].map(([who, retry]) => [
      who,
      Date.parse(retry.due) - T,
    ]);
  expect(due([])).toEqual([
    ["engineer", 0],
    ["lead", 1],
  ]);
  const id = ids.at("chat", iso(T));
  const woken: RunLine = { kind: "took", ...head(), took: [{ id, branch: "chat", due: iso(T) }] };
  expect(due([woken])).toEqual([["lead", 1]]);
});

test("a repeat that comes at a retry's time takes no retry", () => {
  const repeat = { id: ids.at("daily", iso(T)), branch: "daily", due: iso(T), since: iso(T - 1) };
  const lines: RunLine[] = [
    answering,
    took("m1"),
    failed(["m1"], T),
    { kind: "took", ...head(), took: [repeat] },
  ];
  expect(pendingRetries(fold(lines, [reply("m1")]).unanswered).get("engineer")?.due).toBe(iso(T));
});

describe("what is unanswered", () => {
  test("a taken reply, until it is settled: not one no wait took, nor another participant's", () => {
    const events = [reply("m1"), reply("m2"), reply("x", "other"), reply("late")];
    const lines = [answering, wait(), took("m1", "m2", "x")];
    expect(unanswered(fold(lines, events))).toEqual([
      ["m1", 0],
      ["m2", 0],
    ]);
    expect(unanswered(fold([...lines, answered("m1")], events))).toEqual([["m2", 0]]);
  });

  test("replies acknowledged before the run began to answer are not its, the batch being handled is", () => {
    const lines = [wait(), took("old"), wait(["old"]), took("m1"), answering];
    const events = [reply("old"), reply("m1")];
    expect(unanswered(fold(lines, events))).toEqual([["m1", 0]]);
    // A later attempt connects again: what was acknowledged since stays unanswered.
    expect(unanswered(fold([...lines, wait(["m1"]), answering], events))).toEqual([["m1", 0]]);
  });

  test("a batch a first select hands back is unanswered only once taken again", () => {
    const lines: RunLine[] = [
      answering,
      wait(),
      took("m1"),
      { ...wait(), returns: true } as RunLine,
    ];
    expect(unanswered(fold(lines, [reply("m1")]))).toEqual([]);
    expect(unanswered(fold([...lines, took("m1")], [reply("m1")]))).toEqual([["m1", 0]]);
  });
});

describe("a retry", () => {
  const due = T + MINUTE;
  const lines = [answering, wait(), took("m1"), failed(["m1"], due), wait(["m1"])];
  const events = [reply("m1")];

  test("wakes a receive when due, as timer:due from {key}:retry, once", () => {
    expect(nextTimer(fold(lines, events), undefined)).toBe(due);
    const state = fold(lines, events, due);
    expect(wakeCause(state, undefined)).toBe("timer");
    const [id] = state.unacknowledged as [string];
    expect(state.events.get(id)).toMatchObject({
      name: "timer:due",
      from: "engineer:retry",
      at: iso(due),
    });
    const taken: RunLine = { kind: "took", ...head(), took: [{ id, timer: "engineer:retry" }] };
    const after = fold([...lines, taken, wait([id])], events, due + MINUTE);
    expect(after.unacknowledged).toEqual([]);
    expect(nextTimer(after, undefined)).toBeUndefined();
    expect(after.events.get(id)?.at).toBe(iso(due));
    // A second failure's retry fires in its turn.
    const again = fold([...lines, taken, failed(["m1"], due + 10 * MINUTE), wait([id])], events);
    expect(unanswered(again)).toEqual([["m1", 2]]);
    expect(nextTimer(again, undefined)).toBe(due + 10 * MINUTE);
  });

  test("leaves alone a select that doesn't name it, and is not an event left untaken", () => {
    const takes = [{ name: "dd.changes" }];
    const state = fold([...lines, wait([], takes)], events, due);
    expect(hasWork(state, takes)).toBe(false);
    expect(untakenAtReturn(state)).toBe(0);
  });

  test("is dropped once its message is settled", () => {
    const state = fold([...lines, answered("m1")], events, due);
    expect(state.unacknowledged).toEqual([]);
    expect(nextTimer(state, undefined)).toBeUndefined();
  });

  test("an operator's wake makes it due then, and not the retry after it", () => {
    const wake: EventLine = {
      at: iso(T + 1_000),
      id: "w1",
      name: OPERATOR_WAKE,
      data: { timer: "engineer:retry" },
      from: "operator",
    };
    const woken = fold(lines, [...events, wake], T + 1_000);
    expect(wakeCause(woken, undefined)).toBe("timer");
    const next = failed(["m1"], T + 10 * MINUTE, { ms: T + 2_000 });
    const later = fold([...lines, next], [...events, wake], T + 3_000);
    expect(wakeCause(later, undefined)).toBeUndefined();
  });

  test("a line no turn ran for sets the retry and counts as no try", () => {
    const state = fold([...lines, failed(["m1"], T + 5 * MINUTE, { untried: true })], events);
    expect(unanswered(state)).toEqual([["m1", 1]]);
    expect(nextTimer(state, undefined)).toBe(T + 5 * MINUTE);
  });
});

describe("what a crash left stranded", () => {
  const events = [reply("m1"), reply("m2")];
  const stranded = (lines: RunLine[]) => [...strandedMessages(fold(lines, events))];

  test("a message whose batch was acknowledged, not one in the held batch", () => {
    const lines = [answering, wait(), took("m1"), wait(["m1"]), took("m2")];
    expect(stranded(lines)).toEqual([["engineer", ["m1"]]]);
  });

  test("a message whose retry woke the loop, by a receive or a select's time, not one still to come", () => {
    const due = iso(T + MINUTE);
    const waiting = [answering, wait(), took("m1"), failed(["m1"], T + MINUTE), wait(["m1"])];
    expect(stranded(waiting)).toEqual([]);
    const timer: RunLine = {
      kind: "took",
      ...head(),
      took: [{ id: ids.retry("engineer", 1, due), timer: "engineer:retry" }],
    };
    expect(stranded([...waiting, timer])).toEqual([["engineer", ["m1"]]]);
    const time: RunLine = {
      kind: "took",
      ...head(),
      took: [{ id: ids.at("chat", due), branch: "chat", due }],
    };
    expect(stranded([...waiting, time])).toEqual([["engineer", ["m1"]]]);
  });
});

test("a retry made due again at once is later than the one that woke the loop, or it would wake it no more", () => {
  const lines = [
    answering,
    wait(),
    took("m1", "m2"),
    failed(["m1"], T),
    failed(["m2"], T + MINUTE),
  ];
  const { unanswered } = fold(lines, [reply("m1"), reply("m2")]);
  const due = dueThreads(unanswered, T).flat();
  expect(retryAtOnce(due, T)).toBe(iso(T + 1));
  expect(retryAtOnce(due, T + 5)).toBe(iso(T + 5));
});

test("with no turn run, the last wait is repeated, and a message is never given up", () => {
  const event = { ...reply("m1"), origin: "timer" as const };
  const next = (tries: number, untried: boolean) =>
    afterFailure([{ participant: "engineer", event, tries }], { untried, now: T });
  const again = (minutes: number) => ({
    givenUp: [],
    again: { events: ["m1"], retry: iso(T + minutes * MINUTE) },
  });
  expect([0, 1, 2, 4].map((tries) => next(tries, true))).toEqual([1, 1, 10, 240].map(again));
  expect(next(4, false)).toEqual({ givenUp: ["m1"] });
});
