import type { RunLine } from "@agentswf/contract/records";
import type { ParticipantReply } from "@agentswf/contract/workflow";
import type { DerivedIds, WaitEvent } from "./waits";

type FailedLine = Extract<RunLine, { kind: "answer-failed" }>;

/** When a message's turn is tried again: taken by the loop once, as a `timer:due` or a time read. */
export type Retry = {
  /** The id its `timer:due` is taken under. */
  id: string;
  /** An ISO time: as set, or when an operator's wake made it due before that. */
  due: string;
  /** As recorded, or the first millisecond after it that no other retry has. */
  set: string;
  taken: boolean;
};

/** A message a wait took that nothing has settled. */
export type UnansweredMessage = {
  participant: string;
  event: WaitEvent;
  /** The turns that failed to answer it. */
  tries: number;
  /** Set by its last failure; absent for one no turn has failed. */
  retry?: Retry;
};

/** The timer a `receive` takes a retry of `participant`'s messages from. */
export function retryTimerName(participant: string): string {
  return `${participant}:retry`;
}

export type MessageStanding = "taken" | "handled-before" | "unknown";

/** What the lines say of the messages a run answers, folded beside its waits. */
export class AnswerFold {
  /** By participant answered, the messages its run had acknowledged before it began to. */
  readonly #handledBefore = new Map<string, ReadonlySet<string>>();
  readonly #taken = new Set<string>();
  readonly #settled = new Set<string>();
  readonly #tries = new Map<string, number>();
  readonly #retries = new Map<string, Retry>();
  readonly #retriesById = new Map<string, Retry>();
  /** The time each retry was set for, epoch ms. */
  readonly #retryTimes = new Set<number>();

  constructor(
    private readonly given: {
      events: ReadonlyMap<string, WaitEvent>;
      ids: DerivedIds;
      /** The operator's wakes, each of a timer by its name. */
      wakes: readonly { timer: unknown; at: string }[];
    },
  ) {}

  get answering(): ReadonlySet<string> {
    return new Set(this.#handledBefore.keys());
  }

  begin(participant: string, acknowledged: ReadonlySet<string>): void {
    if (!this.#handledBefore.has(participant))
      this.#handledBefore.set(participant, new Set(acknowledged));
  }

  take(ids: readonly string[]): void {
    for (const id of ids) {
      this.#taken.add(id);
      const retry = this.#retriesById.get(id);
      if (retry) retry.taken = true;
    }
  }

  /** A select read `due` from `retryAt` and returned it: the loop has been woken for that retry. */
  takeTime(due: string): void {
    for (const retry of this.#retriesById.values()) if (retry.due === due) retry.taken = true;
  }

  /** Taken, then left by the next attempt's first wait for a later one to take. */
  giveBack(ids: readonly string[]): void {
    for (const id of ids) this.#taken.delete(id);
  }

  settle(ids: readonly string[]): void {
    for (const id of ids) this.#settled.add(id);
  }

  fail(line: FailedLine): void {
    const id = this.given.ids.retry(line.participant, line.attempt, line.retry);
    let retry = this.#retriesById.get(id);
    if (!retry) {
      const set = this.#ownTime(line.retry);
      retry = { id, due: this.#wokenAt(line, set) ?? set, set, taken: false };
      this.#retriesById.set(id, retry);
    }
    for (const event of line.events) {
      if (!line.untried) this.#tries.set(event, (this.#tries.get(event) ?? 0) + 1);
      this.#retries.set(event, retry);
    }
  }

  /** A select's `took` names only its branch and the time, so no two retries share a time. */
  #ownTime(recorded: string): string {
    let time = Date.parse(recorded);
    while (this.#retryTimes.has(time)) time += 1;
    this.#retryTimes.add(time);
    return new Date(time).toISOString();
  }

  /** The first wake of this retry: one before the failure woke an earlier retry. */
  #wokenAt(line: FailedLine, set: string): string | undefined {
    const name = retryTimerName(line.participant);
    return this.given.wakes
      .filter(
        ({ timer, at }) =>
          timer === name &&
          Date.parse(at) >= Date.parse(line.at) &&
          Date.parse(at) < Date.parse(set),
      )
      .map(({ at }) => at)
      .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  }

  retryDue(id: string): string | undefined {
    return this.#retriesById.get(id)?.due;
  }

  /**
   * What `participant`'s message `id` is to the run that answers: `taken` by a wait, settled since
   * or not; `handled-before` it began to answer; or `unknown`, none a wait took.
   */
  standing(participant: string, id: string): MessageStanding {
    const event = this.given.events.get(id);
    if (!this.#taken.has(id) || event?.name !== "participant:reply" || event.from !== participant)
      return "unknown";
    return this.#handledBefore.get(participant)?.has(id) ? "handled-before" : "taken";
  }

  unanswered(): UnansweredMessage[] {
    return [...this.#taken].flatMap((id) => {
      const event = this.given.events.get(id);
      if (event?.name !== "participant:reply" || this.#settled.has(id)) return [];
      const handledBefore = this.#handledBefore.get(event.from);
      if (!handledBefore || handledBefore.has(id)) return [];
      const retry = this.#retries.get(id);
      return [
        {
          participant: event.from,
          event,
          tries: this.#tries.get(id) ?? 0,
          ...(retry ? { retry } : {}),
        },
      ];
    });
  }
}

/** Each participant's earliest retry the loop hasn't been woken for. */
export function pendingRetries(unanswered: readonly UnansweredMessage[]): Map<string, Retry> {
  const earliest = new Map<string, Retry>();
  for (const { participant, retry } of unanswered) {
    if (!retry || retry.taken) continue;
    const known = earliest.get(participant);
    if (!known || Date.parse(retry.due) < Date.parse(known.due)) earliest.set(participant, retry);
  }
  return earliest;
}

/**
 * By participant, the messages a crash left that nothing would wake the loop for: neither in the
 * held batch, which is handed over again, nor with a retry still to be taken.
 */
export function strandedMessages(state: {
  unanswered: readonly UnansweredMessage[];
  held?: readonly string[];
}): Map<string, string[]> {
  const held = new Set(state.held);
  const stranded = new Map<string, string[]>();
  for (const { participant, event, retry } of state.unanswered) {
    if (held.has(event.id) || (retry && !retry.taken)) continue;
    stranded.set(participant, [...(stranded.get(participant) ?? []), event.id]);
  }
  return stranded;
}

/** After each failed turn, how long until the next: after the last, a message is given up. */
const RETRY_MINUTES = [1, 10, 60, 240] as const;

/** What a message given up on is answered with. */
export const GIVE_UP_TEXT = "This couldn't be answered. Please write it again to retry.";

/**
 * What a failure of one thread's turn comes to at `now`: the messages given up, and the rest tried
 * again, as soon as the one tried least is due. `untried`, no turn ran: no try is used up, and the
 * last wait is repeated.
 */
export function afterFailure(
  messages: readonly UnansweredMessage[],
  given: { untried: boolean; now: number },
): { givenUp: string[]; again?: { events: string[]; retry: string } } {
  const tried = messages.map(({ event, tries }) => ({
    id: event.id,
    tries: given.untried ? tries : tries + 1,
  }));
  const again = tried.filter(({ tries }) => tries <= RETRY_MINUTES.length);
  const givenUp = tried.filter((each) => !again.includes(each)).map(({ id }) => id);
  if (again.length === 0) return { givenUp };
  const fewest = Math.max(1, Math.min(...again.map(({ tries }) => tries)));
  const wait = (RETRY_MINUTES[fewest - 1] as number) * 60_000;
  return {
    givenUp,
    again: { events: again.map(({ id }) => id), retry: new Date(given.now + wait).toISOString() },
  };
}

/**
 * The threads due at `now`, the one that has waited longest first, each with all its messages in the
 * order sent. A thread is due with a message no turn has failed yet, or a retry that has come.
 */
export function dueThreads(
  unanswered: readonly UnansweredMessage[],
  now: number,
): UnansweredMessage[][] {
  const sent = ({ event }: UnansweredMessage) => Date.parse(event.at);
  const threads = new Map<string, UnansweredMessage[]>();
  for (const message of [...unanswered].sort((a, b) => sent(a) - sent(b))) {
    const thread = (message.event.data as ParticipantReply).thread ?? "";
    threads.set(thread, [...(threads.get(thread) ?? []), message]);
  }
  return [...threads.values()].filter((messages) =>
    messages.some(({ retry }) => !retry || Date.parse(retry.due) <= now),
  );
}

/**
 * When to retry messages due at `now` so that the loop is woken for them: at once, but later than
 * any retry that has come, as it isn't woken twice for the same time.
 */
export function retryAtOnce(due: readonly UnansweredMessage[], now: number): string {
  const past = due.flatMap(({ retry }) => (retry ? [Date.parse(retry.due)] : []));
  return new Date(
    Math.max(now, ...past.filter((at) => at <= now).map((at) => at + 1)),
  ).toISOString();
}
