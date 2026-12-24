import type { RunLine } from "@agentswf/contract/records";
import type { DerivedIds, WaitEvent } from "./waits";

type FailedLine = Extract<RunLine, { kind: "answer-failed" }>;

/** When a message's turn is tried again: taken by the loop once, as a `timer:due` or a time read. */
export type Retry = {
  /** The id its `timer:due` is taken under. */
  id: string;
  /** An ISO time: as recorded, or when an operator's wake made it due before that. */
  due: string;
  /** As recorded, when an operator's wake made it due earlier. */
  recorded: string;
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

/** What the lines say of the messages a run answers, folded beside its waits. */
export class AnswerFold {
  /** By participant answered, the messages its run had acknowledged before it began to. */
  readonly #handledBefore = new Map<string, ReadonlySet<string>>();
  readonly #taken = new Set<string>();
  readonly #settled = new Set<string>();
  readonly #tries = new Map<string, number>();
  readonly #retries = new Map<string, Retry>();
  readonly #retriesById = new Map<string, Retry>();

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
    const known = this.#retriesById.get(id);
    const retry = known ?? {
      id,
      due: this.#wokenAt(line) ?? line.retry,
      recorded: line.retry,
      taken: false,
    };
    this.#retriesById.set(id, retry);
    for (const event of line.events) {
      if (!line.untried) this.#tries.set(event, (this.#tries.get(event) ?? 0) + 1);
      this.#retries.set(event, retry);
    }
  }

  /** The first wake of this retry: one before the failure woke an earlier retry. */
  #wokenAt(line: FailedLine): string | undefined {
    const name = retryTimerName(line.participant);
    return this.given.wakes
      .filter(
        ({ timer, at }) =>
          timer === name &&
          Date.parse(at) >= Date.parse(line.at) &&
          Date.parse(at) < Date.parse(line.retry),
      )
      .map(({ at }) => at)
      .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  }

  retryDue(id: string): string | undefined {
    return this.#retriesById.get(id)?.due;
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
