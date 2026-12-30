import { expect } from "bun:test";
import * as fc from "fast-check";
import {
  type Delivery,
  Messaging,
  type MessagingEventBody,
} from "../../packages/engine/src/messaging/messaging";
import type { Scope } from "../../packages/engine/src/messaging/routes";
import { property } from "./property";

const AGENTS = ["planner", "builder", "tester"];
/** A participant outside the run. */
const LEAD = "lead";

/** `pick`: which of the pairs that may write, or that owe an answer. */
type Message = { pick: number; awaitReply: boolean; timeoutMs?: number };
type Step =
  | { do: "allow"; from: string; to: string; both: boolean; inStage: boolean; maxMessages: number }
  | ({ do: "send" } & Message)
  | ({ do: "reply" } & Message)
  | { do: "end turn"; agent: string }
  | { do: "give result"; agent: string }
  | { do: "stop"; agent: string }
  | { do: "end stage"; throws: boolean }
  | { do: "pass"; ms: number }
  | { do: "release" };

const is = <K extends string>(kind: K) => fc.constant(kind);
const agent = fc.constantFrom(...AGENTS);
const someone = fc.constantFrom(...AGENTS, LEAD);
const message = {
  pick: fc.nat(20),
  awaitReply: fc.boolean(),
  timeoutMs: fc.option(fc.constantFrom(10, 100), { nil: undefined, freq: 3 }),
};
const allow: fc.Arbitrary<Step> = fc.record({
  do: is("allow"),
  from: someone,
  to: someone,
  both: fc.boolean(),
  inStage: fc.boolean(),
  maxMessages: fc.integer({ min: 1, max: 8 }),
});
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 2, arbitrary: allow },
  { weight: 12, arbitrary: fc.record({ do: is("send"), ...message }) },
  { weight: 10, arbitrary: fc.record({ do: is("reply"), ...message }) },
  { weight: 12, arbitrary: fc.record({ do: is("end turn"), agent }) },
  { weight: 1, arbitrary: fc.record({ do: is("give result"), agent }) },
  { weight: 1, arbitrary: fc.record({ do: is("stop"), agent }) },
  { weight: 1, arbitrary: fc.record({ do: is("end stage"), throws: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ do: is("pass"), ms: fc.constantFrom(10, 100) }) },
  { weight: 1, arbitrary: fc.record({ do: is("release") }) },
);

type Sent = MessagingEventBody & { kind: "message-sent" };
type RouteUse = { pairs: string[]; max: number; open: boolean; messages: Sent[] };

/** The runner as messaging sees it: one operation at a time on an agent, and the record it writes. */
class Attempt {
  readonly messaging: Messaging;
  readonly events: MessagingEventBody[] = [];
  readonly #routes: RouteUse[] = [];
  readonly #routeOf = new Map<number, RouteUse>();
  readonly #stopped = new Set<string>();
  /** By operation: the questions it asked, and the answers and failures it was handed. */
  readonly #asked = new Map<string, { questions: number; told: number }>();
  readonly #timers = new Set<{ at: number; action: () => void }>();
  #stage: Scope;
  #now = 0;
  #operations = 0;

  constructor() {
    this.messaging = new Messaging({
      agent: (key) =>
        AGENTS.includes(key)
          ? {
              state: this.#stopped.has(key)
                ? "stopped"
                : this.messaging.current(key)
                  ? "working"
                  : "idle",
            }
          : undefined,
      canAwait: () => true,
      launcher: () => "wfa",
      changed: () => undefined,
      schedule: (at, action) => {
        const timer = { at, action };
        this.#timers.add(timer);
        return () => void this.#timers.delete(timer);
      },
      now: () => this.#now,
      question: (n) => `1.${n}`,
      record: async (event) => this.#record(event),
    });
    this.messaging.connect(LEAD);
    this.#stage = this.messaging.scope("stage");
  }

  async step(step: Step): Promise<void> {
    const { messaging } = this;
    if (step.do === "allow") this.#allow(step);
    else if (step.do === "send" || step.do === "reply") await this.#send(step.do, step);
    else if (step.do === "end turn") this.#endTurn(step.agent);
    else if (step.do === "give result") {
      const id = messaging.current(step.agent)?.id;
      if (id && !messaging.checkFinish(step.agent, id, "result")) messaging.ended(id, "result");
    } else if (step.do === "stop") this.#stop(step.agent);
    else if (step.do === "end stage") await this.#endStage(step.throws);
    else if (step.do === "release") messaging.release(LEAD);
    else {
      this.#now += step.ms;
      for (const timer of [...this.#timers])
        if (timer.at <= this.#now && this.#timers.delete(timer)) timer.action();
    }
    this.#wake();
    for (const route of this.#routes)
      expect(this.#used(route), "more than the route's limit").toBeLessThanOrEqual(route.max);
  }

  /** Every agent only ends its turns, and the lead answers, until nothing is in flight. */
  async settle(): Promise<void> {
    for (let round = 0; round < 30; round += 1) {
      await this.#leadAnswers();
      for (const key of AGENTS) this.#endTurn(key);
      this.#wake();
    }
    expect(AGENTS.filter((key) => this.messaging.current(key))).toEqual([]);
    expect(AGENTS.filter((key) => this.messaging.held(key) > 0)).toEqual([]);
    expect(this.messaging.busy(this.messaging.attempt)).toBe(false);
  }

  async #leadAnswers(): Promise<void> {
    for (const { asker, message } of this.messaging.openQuestions())
      await this.messaging.holderReply({ agent: asker, to: message, text: "Yes.", via: "test" });
  }

  #allow({ from, to, both, inStage, maxMessages }: Step & { do: "allow" }): void {
    try {
      this.messaging.grant(both ? { between: [from, to] } : { from, to }, {
        purpose: "Agree.",
        maxMessages,
        scope: inStage ? this.#stage : this.messaging.attempt,
      });
    } catch (error) {
      expect(String(error)).toMatch(/itself|outside the run|released|stopped|open route/);
    }
  }

  async #send(command: "send" | "reply", { pick, awaitReply, timeoutMs }: Message) {
    const pairs = command === "send" ? this.#mayWrite() : this.#owing();
    const [from, to] = pairs[pick % pairs.length] ?? [];
    if (!from || !to) return;
    if (from === LEAD) {
      const request = { agent: to, text: "Hm.", via: "test" as const };
      if (command === "reply") await this.messaging.holderReply(request);
      else await this.messaging.holderSend(request);
      return;
    }
    // A workflow's own run, unless a message opened one.
    this.#open(from, "workflow", this.messaging.attempt);
    const route = this.#routes.find(({ open, pairs }) => open && pairs.includes(`${from} ${to}`));
    const used = route && this.#used(route);
    const operation = this.messaging.current(from)?.id;
    const admission = await this.messaging[command](from, {
      peer: to,
      text: "Hm.",
      ...(awaitReply ? { awaitReply } : {}),
      ...(awaitReply && timeoutMs ? { timeoutMs } : {}),
    });
    if (admission.kind === "sent" && awaitReply)
      (this.#asked.get(operation as string) as { questions: number }).questions += 1;
    if (admission.kind === "refused" && admission.code === "limit") {
      if (command === "reply") expect(awaitReply, "a plain reply has its room").toBe(true);
      else expect((used as number) + (awaitReply ? 2 : 1)).toBeGreaterThan(route?.max as number);
    }
  }

  #mayWrite(): string[][] {
    return this.#routes.flatMap(({ open, pairs }) => (open ? pairs.map((p) => p.split(" ")) : []));
  }

  #owing(): string[][] {
    return [
      ...AGENTS.flatMap((key) => this.messaging.peers(key).owes.map((asker) => [key, asker])),
      ...this.messaging.openQuestions().map(({ asker }) => [LEAD, asker]),
    ];
  }

  #open(key: string, kind: "workflow" | "message", scope: Scope): void {
    if (this.messaging.current(key) || this.#stopped.has(key)) return;
    const id = `op-${++this.#operations}`;
    this.#asked.set(id, { questions: 0, told: 0 });
    this.messaging.opened({ id, agent: key, kind, scope });
    this.#shown(id, this.messaging.take(id, kind === "message" ? "opens" : "joins"));
  }

  /** A message held for an idle agent opens an operation. */
  #wake(): void {
    for (const key of AGENTS) {
      const opening = this.messaging.current(key) ? undefined : this.messaging.opening(key);
      if (opening) this.#open(key, "message", opening.scope);
    }
  }

  #endTurn(key: string): void {
    const id = this.messaging.current(key)?.id;
    if (!id) return;
    const end = this.messaging.turnEnded(id);
    if (end.kind === "continue") {
      const delivery = this.messaging.take(id, "continues");
      expect(delivery).toBeDefined();
      this.#shown(id, delivery);
    }
    if (end.kind !== "check-in" && end.kind !== "settle") return;
    const { questions, told } = this.#asked.get(id) as { questions: number; told: number };
    expect(told, "each question comes to an answer or a failure").toBe(questions);
    this.messaging.ended(id, end.kind === "settle" ? "settled" : "result");
  }

  #shown(id: string, delivery: Delivery | undefined): void {
    const asked = this.#asked.get(id) as { told: number };
    for (const each of delivery?.messages ?? [])
      if (each.kind === "no-reply" || (each.kind === "message" && each.answers)) asked.told += 1;
    const numbers = delivery?.numbers ?? [];
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
  }

  #stop(key: string): void {
    if (this.#stopped.has(key)) return;
    const id = this.messaging.current(key)?.id;
    this.#stopped.add(key);
    this.messaging.agentStopped(key, "stopped");
    if (id) this.messaging.ended(id, "cancelled");
  }

  async #endStage(throws: boolean): Promise<void> {
    const stage = this.#stage;
    if (!throws) {
      this.messaging.finishing(stage);
      this.#wake();
      await this.settle();
    } else
      for (const key of AGENTS) if (this.messaging.current(key)?.scope === stage) this.#stop(key);
    this.messaging.closeScope(stage);
    for (const { message, awaitsReply } of this.sent())
      if (awaitsReply && !this.#routeOf.get(message)?.open)
        expect(this.#ends("request-ended", message), "a question outlives its route").toHaveLength(
          1,
        );
    this.#stage = this.messaging.scope("stage");
  }

  #record(event: MessagingEventBody): void {
    this.events.push(event);
    if (event.kind === "route-opened") {
      const [a, b] = event.between ?? [event.from, event.to];
      const pairs = event.between ? [`${a} ${b}`, `${b} ${a}`] : [`${a} ${b}`];
      this.#routes.push({ pairs, max: event.maxMessages, open: true, messages: [] });
    }
    if (event.kind === "route-closed") {
      const [a, b] = event.between ?? [event.from, event.to];
      for (const route of this.#routes) if (route.pairs[0] === `${a} ${b}`) route.open = false;
    }
    if (event.kind === "message-sent") {
      const route =
        event.replyTo === undefined
          ? this.#routes.find((r) => r.open && r.pairs.includes(`${event.from} ${event.to}`))
          : this.#routeOf.get(event.replyTo);
      route?.messages.push(event);
      this.#routeOf.set(event.message, route as RouteUse);
    }
    if (event.kind === "message-undelivered" && event.reason === "route-closed")
      expect(
        this.#sent(event.message).replyTo === undefined || this.#stopped.has(event.to),
        "an answer outlives its route",
      ).toBe(true);
  }

  /** What counts against a route: each message, less a question never shown, and room for each answer owed. */
  #used(route: RouteUse): number {
    return route.messages
      .map(({ message, awaitsReply, replyTo }) => {
        const unseen = this.#ends("message-undelivered", message).length > 0;
        const owed = awaitsReply && this.#ends("request-ended", message).length === 0;
        return (awaitsReply && unseen && replyTo === undefined ? 0 : 1) + (owed && !unseen ? 1 : 0);
      })
      .reduce((sum, each) => sum + each, 0);
  }

  #sent(n: number): Sent {
    return this.sent().find(({ message }) => message === n) as Sent;
  }

  sent(): Sent[] {
    return this.events.filter((event): event is Sent => event.kind === "message-sent");
  }

  #ends(kind: "message-undelivered" | "request-ended", n: number): MessagingEventBody[] {
    return this.events.filter((event) => event.kind === kind && event.message === n);
  }
}

property(
  "every message is shown once or undelivered, every question ends once, and nothing waits for ever",
  fc.tuple(
    fc.array(allow, { minLength: 2, maxLength: 5 }),
    fc.array(step, { minLength: 5, maxLength: 40, size: "max" }),
  ),
  async (steps) => {
    const attempt = new Attempt();
    for (const each of steps.flat()) await attempt.step(each);
    await attempt.settle();
    attempt.messaging.close();
    for (const { message, to, awaitsReply } of attempt.sent()) {
      const fates = attempt.events.filter(
        (event) =>
          (event.kind === "message-delivery" || event.kind === "message-undelivered") &&
          event.message === message,
      );
      expect(fates).toHaveLength(to === LEAD ? 0 : 1);
      const ends = attempt.events.flatMap((event) =>
        event.kind === "request-ended" && event.message === message ? [event.end] : [],
      );
      expect(ends).toHaveLength(awaitsReply ? 1 : 0);
      const replies = attempt.sent().filter(({ replyTo }) => replyTo === message);
      expect(replies).toHaveLength(ends[0] === "replied" ? 1 : 0);
    }
  },
  { runs: 2_000 },
);
