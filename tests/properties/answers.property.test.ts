import { expect } from "bun:test";
import { join } from "node:path";
import * as fc from "fast-check";
import { OPERATOR_WAKE } from "../../packages/contract/src/records";
import { appendIn } from "../../packages/engine/src/in-lines";
import {
  type AnsweringAgent,
  ParticipantAnswers,
} from "../../packages/engine/src/participant-answers";
import { claimRunLines, type RunLines } from "../../packages/engine/src/run-lines";
import { createTempRunDirs } from "../../packages/engine/src/testing";
import { RunParked, RunWaits } from "../../packages/engine/src/waits";
import { property } from "./property";

const T0 = Date.parse("2026-12-01T09:00:00.000Z");
const MINUTE = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const PEOPLE = ["ana", "ben"];

type Said = { from: string; thread: string };
/** How a turn ends, and what is said while it runs; `busy`: other work holds the agent first. */
type Turn = {
  ends: "answers" | "says nothing" | "fails" | "closes" | "is cancelled";
  busy: boolean;
  meanwhile?: Said;
};
type Step =
  | { do: "say"; said: Said }
  | { do: "pass"; minutes: number }
  /** Time passes until what the run is parked until, as `awf tick` finds it. */
  | { do: "come due" }
  | { do: "wake"; person: string }
  /** The loop runs until it parks with no turn left in the script, or dies at its `lines`-th line, before or once it is written. */
  | { do: "run"; turns: Turn[]; codeAnswers: boolean; crash?: { lines: number; written: boolean } };

const is = <K extends string>(kind: K) => fc.constant(kind);
const said = fc.record({ from: fc.constantFrom(...PEOPLE), thread: fc.constantFrom("a", "b") });
const turn = fc.record({
  ends: fc.oneof(
    { weight: 2, arbitrary: fc.constantFrom("answers" as const, "says nothing" as const) },
    { weight: 12, arbitrary: is("fails") },
    { weight: 2, arbitrary: fc.constantFrom("closes" as const, "is cancelled" as const) },
  ),
  busy: fc.boolean(),
  meanwhile: fc.option(said, { nil: undefined, freq: 3 }),
});
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ do: is("say"), said }) },
  { weight: 1, arbitrary: fc.record({ do: is("pass"), minutes: fc.constantFrom(1, 10, 60, 240) }) },
  { weight: 2, arbitrary: fc.record({ do: is("come due") }) },
  { weight: 1, arbitrary: fc.record({ do: is("wake"), person: fc.constantFrom(...PEOPLE) }) },
  {
    weight: 6,
    arbitrary: fc.record({
      do: is("run"),
      turns: fc.array(turn, { maxLength: 8, size: "max" }),
      codeAnswers: fc.nat(3).map((n) => n === 0),
      crash: fc.option(fc.record({ lines: fc.nat(25), written: fc.boolean() }), {
        nil: undefined,
        freq: 3,
      }),
    }),
  },
);

/** `select one`: a select that answers only the person each event is from. */
type Loop = "receive" | "select" | "select one";

class Crashed extends Error {}

type Message = Said & { id: string; settled: boolean; failedTurns: number };

/** A run whose loop has an agent answer two people, and what its agent and they saw. */
class Chat implements Disposable {
  readonly #dirs = createTempRunDirs();
  readonly dir = this.#dirs.tempRunDir();
  readonly messages = new Map<string, Message>();
  #now = T0;
  #attempt = 0;
  #parkedUntil: string | undefined;
  /** What the agent's last turn was given. */
  #given: string[] = [];

  constructor(readonly loop: Loop) {}

  [Symbol.dispose](): void {
    this.#dirs.cleanup();
  }

  async step(step: Step): Promise<void> {
    if (step.do === "say") await this.#say(step.said);
    else if (step.do === "pass") this.#now += step.minutes * MINUTE;
    else if (step.do === "come due") this.#comeDue();
    else if (step.do === "wake") await this.#wake(step.person);
    else await this.#run(step);
  }

  /** The agent works again, and the run continues only as `awf tick` would: when its retry is due. */
  async settle(): Promise<void> {
    await this.#run({ do: "run", turns: [], codeAnswers: false });
    while (this.#parkedUntil !== undefined) {
      this.#comeDue();
      await this.#run({ do: "run", turns: [], codeAnswers: false });
    }
  }

  #comeDue(): void {
    if (this.#parkedUntil) this.#now = Math.max(this.#now, Date.parse(this.#parkedUntil));
  }

  async #say({ from, thread }: Said): Promise<void> {
    const id = `m${this.messages.size}`;
    this.#now += 1;
    this.messages.set(id, { id, from, thread, settled: false, failedTurns: 0 });
    const data = { text: `[${id}]`, thread };
    await appendIn(this.dir, { id, name: "participant:reply", from, at: iso(this.#now), data });
  }

  /** `awf wake`, which fires a retry the parked run's wait takes: a `receive`'s. */
  async #wake(person: string): Promise<void> {
    if (this.loop !== "receive" || this.#parkedUntil === undefined) return;
    const data = { timer: `${person}:retry` };
    const id = `w${++this.#now}`;
    await appendIn(this.dir, {
      id,
      name: OPERATOR_WAKE,
      from: "operator",
      at: iso(this.#now),
      data,
    });
  }

  async #run({ turns, codeAnswers, crash }: Step & { do: "run" }): Promise<void> {
    this.#attempt += 1;
    this.#now += 100;
    this.#parkedUntil = undefined;
    const script = [...turns];
    const lines = await claimRunLines(this.dir, this.#attempt, iso(this.#now));
    const waits = new RunWaits({
      runDir: this.dir,
      lines: { attempt: lines.attempt, append: this.#writer(lines, crash) },
      now: () => this.#now,
      locked: (work) => work(),
      parking: {
        idle: () => true,
        timeout: async () => false,
        liveUntil: () => undefined,
        park: async () => undefined,
        // Its retries come while the script has turns for them.
        skip: async (until) => {
          if (script.length === 0) return false;
          this.#now = until;
          return true;
        },
      },
    });
    const beside: Promise<void>[] = [];
    const agent = this.#agent(script);
    const people = new Map(
      PEOPLE.map((participant) => [
        participant,
        new ParticipantAnswers({
          participant,
          waits,
          textDir: join(this.dir, "messages"),
          now: () => this.#now,
          ending: () => false,
          copy: async () => undefined,
          warn: () => undefined,
          beside: (work) => void beside.push(work),
        }),
      ]),
    );
    try {
      await waits.open();
      for (const person of PEOPLE) await waits.beginAnswering(person);
      for (let round = 0; ; round += 1) {
        expect(round, "the loop is woken again and again").toBeLessThan(60);
        const taken = await this.#wait(waits);
        const first = taken.find(({ name }) => name === "participant:reply");
        if (codeAnswers && first) await people.get(first.from)?.answer(first, "By code.");
        const woken = this.loop === "select one" ? taken[0]?.from.replace(" again", "") : undefined;
        for (const [person, answers] of people)
          if (woken === undefined || person === woken)
            await answers.answerWith(agent, (messages) => ({ prompt: messages }));
        await Promise.all(beside.splice(0));
      }
    } catch (error) {
      if (error instanceof RunParked) this.#parked(error.wait.until);
      else if (!(error instanceof Crashed)) throw error;
    }
  }

  async #wait(waits: RunWaits) {
    if (this.loop === "receive") return waits.receive(undefined);
    const event = await waits.select(
      () =>
        PEOPLE.flatMap((from) => {
          const due = waits.retryAt(from)?.toISOString();
          return [
            { name: "participant:reply", from },
            { name: "at:due", from: `${from} again`, ...(due ? { due } : {}) },
          ];
        }),
      undefined,
    );
    return [event];
  }

  /** The attempt's writer, which notes each message settled and dies where `crash` says. */
  #writer(lines: RunLines, crash: (Step & { do: "run" })["crash"]): RunLines["append"] {
    let left = crash?.lines ?? Number.POSITIVE_INFINITY;
    return async (line) => {
      if (left < 0 || (left === 0 && !crash?.written)) {
        left = -1;
        throw new Crashed();
      }
      await lines.append(line);
      if (line.kind === "answered" && line.by === "agent") expect(line.events).toEqual(this.#given);
      if (line.kind === "answered")
        for (const id of line.events) {
          const message = this.messages.get(id) as Message;
          expect(message.settled, `${id} is settled twice`).toBe(false);
          message.settled = true;
          if (line.by === "awf") expect(message.failedTurns).toBeGreaterThanOrEqual(5);
        }
      left -= 1;
      if (left < 0) throw new Crashed();
    };
  }

  #agent(script: Turn[]): AnsweringAgent {
    let closed: string | undefined;
    let freed = false;
    return {
      key: "agent",
      readsRunFolder: true,
      closedReason: () => closed,
      hasStartedTurn: () => false,
      busy: () => !freed && (script[0]?.busy ?? false),
      idle: async () => {
        freed = true;
      },
      run: async ({ prompt }) => {
        freed = false;
        const { ends, meanwhile } = script.shift() ?? { ends: "answers" as const };
        this.#now += 1_000;
        const shown = this.#shown(prompt);
        if (meanwhile) await this.#say(meanwhile);
        if (ends === "answers" || ends === "says nothing")
          return outcome({
            answered: true,
            kind: "answered",
            value: { answer: ends === "answers" ? "Yes." : null },
          });
        if (ends === "is cancelled")
          return outcome({ answered: false, kind: "cancelled", reason: "stopped" });
        for (const message of shown) message.failedTurns += 1;
        if (ends === "closes") {
          closed = "its login expired";
          script.length = 0;
        }
        return outcome({ answered: false, kind: "blocked", reason: "a usage limit" });
      },
    };
  }

  /** The messages a prompt holds: one thread's, none of them settled. */
  #shown(prompt: string): Message[] {
    const ids = [...prompt.matchAll(/\[(m\d+)\]/g)].map(([, id]) => id as string);
    this.#given = ids;
    const shown = ids.map((id) => this.messages.get(id) as Message);
    expect(shown.filter(({ settled }) => settled)).toEqual([]);
    expect(new Set(shown.map(({ from, thread }) => `${from} ${thread}`)).size).toBe(1);
    return shown;
  }

  #parked(until: string | undefined): void {
    this.#parkedUntil = until;
    const open = [...this.messages.values()].filter(({ settled }) => !settled);
    if (open.length > 0)
      expect(until, "parked with messages nothing will wake it for").toBeDefined();
  }
}

type Outcome = Awaited<ReturnType<AnsweringAgent["run"]>>;
type Ended = Outcome extends infer O ? (O extends unknown ? Omit<O, "usage"> : never) : never;
const outcome = (ended: Ended) => ended as Outcome;

for (const loop of ["receive", "select", "select one"] as const)
  property(
    `in a ${loop} loop, every message is settled once, whatever fails, crashes or comes meanwhile`,
    fc.array(step, { minLength: 1, maxLength: 10, size: "max" }),
    async (steps) => {
      using chat = new Chat(loop);
      for (const step of steps) await chat.step(step);
      await chat.settle();
      expect([...chat.messages.values()].filter(({ settled }) => !settled)).toEqual([]);
    },
    { runs: 200 },
  );
