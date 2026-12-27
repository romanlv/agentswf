import { expect } from "bun:test";
import { stat, truncate } from "node:fs/promises";
import * as fc from "fast-check";
import { OPERATOR_WAKE, type RunLine, type WaitTake } from "../../packages/contract/src/records";
import { DERIVED_IDS } from "../../packages/engine/src/event-ids";
import { appendIn } from "../../packages/engine/src/in-lines";
import { claimRunLines, readRunLines, runLinesFile } from "../../packages/engine/src/run-lines";
import { foldWaits, hasWork, nextTimer } from "../../packages/engine/src/run-policy/waits";
import { createTempRunDirs } from "../../packages/engine/src/testing";
import { RunParked, RunWaits, readWaits } from "../../packages/engine/src/waits";
import { property } from "./property";

const T0 = Date.parse("2026-12-01T09:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

const EVENTS = ["pushed", "closed"];
const TIMERS = ["nudge", "expiry"];

/** What the workflow's code does. It runs again from the top on each attempt, so `Again` is repeated. */
type Again =
  | { do: "timer"; name: string; ms: number }
  | { do: "cancel"; name: string }
  | { do: "race"; name: string; from: string[]; quiet: number };
type Loop = { do: "receive" } | { do: "select"; from: string[] };
/** A crash part way through leaves that share of what the step wrote on disk. */
type Coded = (Again | Loop) & { crash?: number };
type Outside =
  | { do: "send"; name: string }
  | { do: "pass"; ms: number }
  | { do: "wake"; name: string }
  | { do: "crash" };
type Step = Coded | Outside;

const ms = fc.constantFrom(0, 1, 10, 25);
const crash = fc.option(fc.double({ min: 0, max: 1, noNaN: true }), { nil: undefined, freq: 5 });
const from = fc.subarray([...EVENTS, ...TIMERS], { minLength: 1 });
const is = <K extends string>(kind: K) => fc.constant(kind);
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ do: is("send"), name: fc.constantFrom(...EVENTS) }) },
  { weight: 2, arbitrary: fc.record({ do: is("pass"), ms }) },
  { weight: 1, arbitrary: fc.record({ do: is("wake"), name: fc.constantFrom(...TIMERS) }) },
  { weight: 2, arbitrary: fc.record({ do: is("crash") }) },
  {
    weight: 3,
    arbitrary: fc.record({ do: is("timer"), name: fc.constantFrom(...TIMERS), ms, crash }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ do: is("cancel"), name: fc.constantFrom(...TIMERS), crash }),
  },
  { weight: 3, arbitrary: fc.record({ do: is("receive"), crash }) },
  { weight: 4, arbitrary: fc.record({ do: is("select"), from, crash }) },
  {
    weight: 1,
    arbitrary: fc.record({
      do: is("race"),
      name: fc.constantFrom("first", "second"),
      from,
      quiet: ms,
      crash,
    }),
  },
);

/** An event sent or a timer set, by the id or the name the code knows it by. */
type Item = {
  key: string;
  source: string;
  at: number;
  /** A timer's own time, whatever a wake made of it. */
  due?: string;
  rank: number;
  /** `asked`: the code asked for the next, but a crash cut that wait short: it may come again. */
  state: "waiting" | "asked" | "handled" | "withdrawn";
  handed: boolean;
};

const takeOf = (source: string): WaitTake =>
  EVENTS.includes(source) ? { name: source } : { name: "timer:due", from: source };
const keyOf = (event: { name: string; from: string; id: string }) =>
  event.name === "timer:due" ? event.from : event.id;

/** A run's real files and waits, beside what its code was handed. */
class Run implements Disposable {
  readonly #dirs = createTempRunDirs();
  readonly dir = this.#dirs.tempRunDir();
  readonly items = new Map<string, Item>();
  readonly #again: Again[] = [];
  readonly #answers = new Map<string, string>();
  #now = T0;
  #attempt = 0;
  #waits: RunWaits | undefined;
  /** The batch the code was handed last, handled once it asks for the next. */
  #holding: { keys: string[]; crashed: boolean } | undefined;
  /** A crash cut a wait short: what it took, unseen, comes before what is ready. */
  #unknown = false;
  #parkedAt: string[] = [];

  async step(step: Step): Promise<void> {
    if (step.do === "pass") this.#now += step.ms;
    else if (step.do === "crash") this.#die();
    else if (step.do === "send") await this.#send(step.name);
    else if (step.do === "wake") await this.#wake(step.name);
    else if (step.do !== "cancel" || this.#untaken(step.name)) await this.#code(step);
  }

  /** A timer taken before its cancel is still the code's to handle, so it comes again after a crash. */
  #untaken(timer: string): boolean {
    return !this.#unknown && this.items.get(timer)?.handed === false;
  }

  /** Time passes and the code receives until nothing is left: each of two races may park it first. */
  async drain(): Promise<void> {
    this.#die();
    for (let round = 0; round < 4; round += 1) {
      this.#now += 1_000;
      do await this.#code({ do: "receive" });
      while (this.#waits !== undefined);
    }
  }

  [Symbol.dispose](): void {
    this.#dirs.cleanup();
  }

  state() {
    return readWaits(this.dir, this.#now);
  }

  async #send(name: string): Promise<void> {
    const key = `e${this.items.size}`;
    await appendIn(this.dir, { id: key, name, from: "operator", at: iso(this.#now), data: {} });
    this.#add({ key, source: name, at: this.#now, rank: 1 });
  }

  async #wake(name: string): Promise<void> {
    const timer = this.items.get(name);
    if (timer?.state !== "waiting" || !this.#parkedAt.includes(name)) return;
    const at = iso(this.#now);
    const id = `w${this.#now}`;
    await appendIn(this.dir, {
      id,
      name: OPERATOR_WAKE,
      from: "operator",
      at,
      data: { timer: name },
    });
    timer.at = Math.min(timer.at, this.#now);
  }

  #add(item: Omit<Item, "state" | "handed">): void {
    this.items.set(item.key, { ...item, state: "waiting", handed: false });
  }

  #die(): void {
    this.#waits = undefined;
    if (this.#holding) this.#holding.crashed = true;
  }

  /** Runs one step of the code, on a new attempt when none is live, up to its crash or its park. */
  async #code({ crash, ...step }: Coded): Promise<void> {
    try {
      const waits = await this.#live();
      const file = runLinesFile(this.dir);
      const before = (await stat(file)).size;
      if (step.do !== "receive" && step.do !== "select") this.#again.push(step);
      if (crash === undefined) return await this.#do(waits, step);
      const known = new Set(this.items.keys());
      await this.#wait(waits, step).catch(ignorePark);
      await truncate(file, before + Math.floor(((await stat(file)).size - before) * crash));
      for (const key of this.items.keys()) if (!known.has(key)) this.items.delete(key);
      if (step.do === "receive" || step.do === "select") {
        this.#unknown = true;
        this.#settle("asked");
      }
      this.#die();
    } catch (error) {
      ignorePark(error);
      this.#die();
    }
  }

  async #live(): Promise<RunWaits> {
    if (this.#waits) return this.#waits;
    this.#parkedAt = [];
    this.#attempt += 1;
    const waits = new RunWaits({
      runDir: this.dir,
      lines: await claimRunLines(this.dir, this.#attempt, iso(this.#now)),
      now: () => this.#now,
      locked: (work) => work(),
      parking: {
        idle: () => true,
        timeout: async () => false,
        liveUntil: () => undefined,
        park: async () => undefined,
      },
    });
    await waits.open();
    for (const step of this.#again) await this.#do(waits, step);
    this.#waits = waits;
    return waits;
  }

  /** The step itself: the keys it took. */
  async #wait(waits: RunWaits, step: Again | Loop): Promise<string[]> {
    if (step.do === "receive") return (await waits.receive(undefined)).map(keyOf);
    if (step.do === "select") return [keyOf(await waits.select(step.from.map(takeOf), undefined))];
    if (step.do === "cancel") await waits.cancelTimer(step.name);
    if (step.do === "timer") {
      this.#set(waits, step.name, step.ms);
      await waits.flush();
    }
    if (step.do !== "race") return [];
    const quiet = `${step.name}@quiet`;
    this.#set(waits, quiet, step.quiet);
    const branches = [...step.from, quiet].map((source) => [source, takeOf(source)] as const);
    const { event } = await waits.race(step.name, branches, new Map([[quiet, quiet]]), undefined);
    return [keyOf(event)];
  }

  #set(waits: RunWaits, name: string, ms: number): void {
    const { timer } = waits.setTimer(name, this.#now + ms, `${ms}ms`);
    const known = this.items.get(name);
    if (known) expect(timer.due, "the first call names the time").toBe(known.due as string);
    else this.#add({ key: name, source: name, at: Date.parse(timer.due), due: timer.due, rank: 0 });
  }

  async #do(waits: RunWaits, step: Again | Loop): Promise<void> {
    if (step.do === "receive" || step.do === "select") return this.#ask(waits, step);
    if (step.do === "race") return this.#race(waits, step);
    await this.#wait(waits, step);
    const timer = this.items.get(step.name);
    if (step.do === "cancel" && timer?.state === "waiting") timer.state = "withdrawn";
  }

  async #race(waits: RunWaits, step: Again & { do: "race" }): Promise<void> {
    const quiet = `${step.name}@quiet`;
    const taken = this.#wait(waits, step);
    const ready = this.#ready([...step.from, quiet]);
    const [key] = await this.#orPark(taken, ready, [...step.from, quiet]);
    const answer = this.#answers.get(step.name);
    if (answer !== undefined) return expect(key).toBe(answer);
    if (!this.#unknown && !this.#asked(key as string)) expect(key).toBe(ready[0] as string);
    this.#answers.set(step.name, key as string);
    this.#hand(key as string).state = "handled";
    const own = this.items.get(quiet) as Item;
    if (own.state === "waiting") own.state = "withdrawn";
  }

  /** The loop's wait: what it held is handled, unless the attempt that held it died. */
  async #ask(waits: RunWaits, step: Loop): Promise<void> {
    const again = this.#holding?.crashed ? this.#holding.keys : [];
    this.#settle("handled");
    const from = step.do === "select" ? step.from : undefined;
    const ready = this.#ready(from);
    const keys = await this.#orPark(this.#wait(waits, step), ready, from);
    if (!this.#unknown) {
      const sure = keys.filter((key) => !this.#asked(key));
      if (step.do === "receive") expect(sure).toEqual(again.length > 0 ? again : ready);
      else for (const key of sure) expect([ready[0], ...again]).toContain(key);
    }
    this.#unknown = false;
    for (const key of keys) this.#hand(key).state = "waiting";
    this.#holding = { keys, crashed: false };
  }

  /** A wait parks only with nothing to take, until the next of its timers. */
  async #orPark(taken: Promise<string[]>, ready: string[], from?: string[]): Promise<string[]> {
    try {
      return await taken;
    } catch (error) {
      if (!(error instanceof RunParked)) throw error;
      if (!this.#unknown) expect(ready).toEqual([]);
      const next = [...this.items.values()]
        .filter(({ rank, state, at }) => rank === 0 && state === "waiting" && at > this.#now)
        .filter(({ source }) => !from || from.includes(source))
        .sort((a, b) => a.at - b.at)[0];
      expect(error.wait.until).toBe(next && iso(next.at));
      this.#parkedAt = from ?? TIMERS;
      throw error;
    }
  }

  #holds(key: string): boolean {
    return this.#holding?.keys.includes(key) ?? false;
  }

  /** What a wait naming `from` can take now, in the order it takes it. */
  #ready(from?: string[]): string[] {
    return [...this.items.values()]
      .filter(({ key, state, at }) => state === "waiting" && at <= this.#now && !this.#holds(key))
      .filter(({ source }) => !from || from.includes(source))
      .sort((a, b) => a.at - b.at || a.rank - b.rank)
      .map(({ key }) => key);
  }

  #asked(key: string): boolean {
    return this.items.get(key)?.state === "asked";
  }

  #hand(key: string): Item {
    const item = this.items.get(key) as Item;
    expect(["waiting", "asked"], key).toContain(item.state);
    item.handed = true;
    return item;
  }

  /** The code asks for the next: what it held is settled, unless the attempt that held it died. */
  #settle(state: "asked" | "handled"): void {
    if (this.#holding && !this.#holding.crashed)
      for (const key of this.#holding.keys) (this.items.get(key) as Item).state = state;
    this.#holding = undefined;
  }
}

function ignorePark(error: unknown): void {
  if (!(error instanceof RunParked)) throw error;
}

property(
  "whatever crashes and parks, a wait hands over each event once handled never again, and loses none",
  fc.array(step, { minLength: 1, maxLength: 25, size: "max" }),
  async (steps) => {
    using run = new Run();
    for (const step of steps) await run.step(step);
    await run.drain();
    const items = [...run.items.values()];
    expect(items.filter((each) => !each.handed && each.state !== "withdrawn")).toEqual([]);
    const state = await run.state();
    expect(state.unacknowledged).toEqual([]);
    const { view } = await readRunLines(run.dir);
    for (const [name, { taken }] of state.timers) expect(view.timers[name]?.taken).toBe(taken);
  },
  { runs: 200 },
);

const due = fc.integer({ min: 1, max: 6 });

property(
  "a parked run has work from the time it is parked until, and none before",
  fc.record({
    timers: fc.array(fc.record({ due, named: fc.boolean(), cancelled: fc.boolean() })),
    times: fc.array(due),
  }),
  ({ timers, times }) => {
    const head = { attempt: 1, at: iso(T0) };
    const lines = timers.flatMap(({ due, cancelled }, n): RunLine[] => {
      const timer = {
        kind: "timer",
        ...head,
        name: `t${n}`,
        due: iso(T0 + due),
        when: "",
      } as const;
      return cancelled ? [timer, { ...timer, cancelled }] : [timer];
    });
    const takes = [
      ...timers.flatMap(({ named }, n) => (named ? [takeOf(`t${n}`)] : [])),
      ...times.map((due, n) => ({ name: "at:due", from: `s${n}`, due: iso(T0 + due) })),
    ];
    const at = (now: number) => foldWaits({ lines, events: [], now, ids: DERIVED_IDS });
    const until = nextTimer(at(T0), takes) ?? Number.POSITIVE_INFINITY;
    for (let now = T0; now <= T0 + 7; now += 1)
      expect(hasWork(at(now), takes), iso(now)).toBe(now >= until);
  },
);
