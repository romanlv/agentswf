import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type {
  AgentRunStructuredSpec,
  AgentRunTextSpec,
  AnswerOutcome,
  OutputSchema,
  ParticipantReply,
  TurnOutcome,
} from "@agentswf/contract/workflow";
import { messageOf } from "./errors";
import { dueThreads, type UnansweredMessage } from "./run-policy/answers";
import { isCut, messagesText } from "./run-policy/message-text";
import type { AnsweredLine, RunWaits } from "./waits";

type Answer = { answer: string | null };

export const ANSWER_SCHEMA: OutputSchema<Answer> = {
  type: "object",
  properties: {
    answer: {
      anyOf: [{ type: "string" }, { type: "null" }],
      description:
        "What to say back, posted where they wrote: just the answer. Null when nothing they wrote needs one.",
    },
  },
  required: ["answer"],
  additionalProperties: false,
};

/** The agent that answers, as this asks of it. */
export type AnsweringAgent = {
  readonly key: string;
  /** Why it is closed, once it is. */
  closedReason(): string | undefined;
  /** Something of its own runs or is queued, which a new turn would wait for. */
  busy(): boolean;
  /** It has a turn `start()` began whose end no wait has taken. */
  hasStartedTurn(): boolean;
  /** Resolves once nothing of its own runs or is queued. */
  idle(): Promise<void>;
  /** It runs outside any sandbox, so it can read the run's folder. */
  readonly readsRunFolder: boolean;
  run(spec: AgentRunStructuredSpec<Answer>): Promise<TurnOutcome<Answer>>;
};

/** A participant whose messages the run answers: `ParticipantRef`'s `answerWith` and `answer`. */
export class ParticipantAnswers {
  #running = false;
  /** Called again while running: a message may have been taken since it last looked. */
  #calledAgain = false;
  #awaitingIdle = false;

  constructor(
    private readonly options: {
      participant: string;
      waits: RunWaits;
      /** Where a cut message's whole text is written. */
      textDir: string;
      now(): number;
      /** The run is ending: a turn cut short now is no failure, and the next attempt runs it again. */
      ending(): boolean;
      /** Shows an answer to the participant's host. It never throws: the answer is settled. */
      copy(line: AnsweredLine): Promise<void>;
      warn(message: string): void;
      /** Does `work` beside the loop: the run doesn't park until it is done. */
      beside(work: Promise<void>): void;
    },
  ) {}

  async answerWith(
    agent: AnsweringAgent,
    turn: (messages: string) => AgentRunTextSpec,
  ): Promise<AnswerOutcome> {
    if (this.#running) {
      this.#calledAgain = true;
      return "busy";
    }
    this.#running = true;
    let outcome: AnswerOutcome = "none";
    try {
      for (;;) {
        this.#calledAgain = false;
        const closed = agent.closedReason();
        if (closed !== undefined) {
          if (!this.options.ending())
            await this.#postponeAll(`agent ${agent.key} is closed: ${closed}`);
          return "failed";
        }
        const thread = await this.#dueThread();
        if (!thread) {
          if (this.#calledAgain || agent.closedReason() !== undefined) continue;
          return outcome;
        }
        const { text, count } = await this.#textOf(thread, agent.readsRunFolder);
        if (agent.closedReason() !== undefined) continue;
        if (agent.busy() || agent.hasStartedTurn()) {
          // A started turn's end is an event, which wakes the loop itself.
          if (!agent.hasStartedTurn()) this.#retryOnceIdle(agent);
          return outcome === "failed" ? "failed" : "busy";
        }
        const answered = await this.#runTurn(
          agent,
          { shown: idsOf(thread.slice(0, count)), left: idsOf(thread.slice(count)) },
          specOf(turn(text)),
        );
        if (!answered) outcome = "failed";
        else if (outcome === "none") outcome = "answered";
        if (this.options.ending()) return outcome;
      }
    } finally {
      this.#running = false;
    }
  }

  async answer(message: { id: string }, text: string): Promise<boolean> {
    const { participant, waits } = this.options;
    const id = (message as { id?: unknown } | null)?.id;
    const standing = typeof id === "string" ? await waits.standing(participant, id) : "unknown";
    if (typeof id !== "string" || standing === "unknown")
      throw new Error(
        `answer takes a message a wait of this run took from ${participant}, as { id }; ${JSON.stringify(id)} is none`,
      );
    if (standing === "handled-before")
      throw new Error(
        `${JSON.stringify(id)} was taken and acknowledged before the run connected ${participant} with answers, so it is not one it answers; connect before the wait that takes it, or write with post`,
      );
    const settled = await waits.settleMessages(participant, [id], "workflow", text);
    if (settled) await this.options.copy(settled);
    return settled !== undefined;
  }

  /** Work other than a started turn ends with no event, so a retry wakes the loop for what is due. */
  #retryOnceIdle(agent: AnsweringAgent): void {
    if (this.#awaitingIdle) return;
    this.#awaitingIdle = true;
    const { participant, waits, ending, warn, beside } = this.options;
    const retry = async () => {
      await agent.idle();
      this.#awaitingIdle = false;
      if (!ending()) await waits.retryAtOnce(participant, `agent ${agent.key} was busy`);
    };
    beside(
      retry().catch((error: unknown) =>
        warn(`awf: ${participant}'s messages were not made due again: ${messageOf(error)}`),
      ),
    );
  }

  async #dueThread(): Promise<UnansweredMessage[] | undefined> {
    const { participant, waits, now } = this.options;
    return dueThreads(await waits.unanswered(participant), now())[0];
  }

  /** One turn for the messages `shown`, and what it came to, recorded; whether it settled them. */
  async #runTurn(
    agent: AnsweringAgent,
    { shown, left }: { shown: string[]; left: string[] },
    spec: AgentRunTextSpec,
  ): Promise<boolean> {
    const { participant, waits } = this.options;
    const outcome = await agent.run({ ...spec, schema: ANSWER_SCHEMA }).catch((error: unknown) => {
      // A spec the agent refuses is the workflow's mistake, and no retry would mend it.
      if (this.options.ending() || agent.closedReason() === undefined) throw error;
      return { answered: false as const, kind: "cancelled" as const, reason: messageOf(error) };
    });
    if (outcome.answered) {
      const answer = outcome.value.answer?.trim() ? outcome.value.answer : null;
      const settled = await waits.settleMessages(participant, shown, "agent", answer);
      if (settled) await this.options.copy(settled);
      return true;
    }
    if (this.options.ending()) return false;
    const untried = outcome.kind === "cancelled";
    await this.#fail(shown, { reason: outcome.reason, untried, left });
    return false;
  }

  /** The agent can take no turn: every thread due waits for its retry, and uses up no try. */
  async #postponeAll(reason: string): Promise<void> {
    for (let thread = await this.#dueThread(); thread; thread = await this.#dueThread())
      await this.#fail(idsOf(thread), { reason, untried: true });
  }

  async #fail(ids: readonly string[], failure: Parameters<RunWaits["failMessages"]>[2]) {
    const { participant, waits, warn } = this.options;
    const failed = await waits.failMessages(participant, ids, failure);
    if (!failed) return;
    if (failed.givenUp) await this.options.copy(failed.givenUp);
    const next =
      failed.retry === undefined ? "given up after 5 tries" : `tried again at ${failed.retry}`;
    warn(`awf: messages from ${participant} were not answered (${failure.reason}); ${next}`);
  }

  async #textOf(
    thread: readonly UnansweredMessage[],
    readsRunFolder: boolean,
  ): Promise<{ text: string; count: number }> {
    const shown = thread.map(async ({ event }) => {
      const data = event.data as ParticipantReply;
      if (!isCut(data.text) || !readsRunFolder) return { data, at: event.at };
      const wholeText = join(this.options.textDir, `${event.id}.txt`);
      await mkdir(this.options.textDir, { recursive: true });
      await Bun.write(wholeText, data.text);
      return { data, at: event.at, wholeText };
    });
    return messagesText(await Promise.all(shown));
  }
}

const idsOf = (messages: readonly UnansweredMessage[]) => messages.map(({ event }) => event.id);

function specOf(given: unknown): AgentRunTextSpec {
  if (typeof given !== "object" || given === null || given instanceof Promise)
    throw new Error("answerWith's turn returns the turn's spec, { prompt }, and not a promise");
  if ((given as { schema?: unknown }).schema !== undefined)
    throw new Error(
      "answerWith's turn takes no schema: awf gives it the answer's; what else the agent is asked to do goes through its tools",
    );
  return given as AgentRunTextSpec;
}
