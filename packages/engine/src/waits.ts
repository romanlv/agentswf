import { stat } from "node:fs/promises";
import type { RunLine, Saved, Taken, WaitingJson, WaitTake } from "@agentswf/contract/records";
import type {
  AgentExecution,
  JsonValue,
  TurnOutcome,
  WorkflowEvent,
} from "@agentswf/contract/workflow";
import { DERIVED_IDS, endIdOf } from "./event-ids";
import { inSize, readIn } from "./in-lines";
import { type RunLines, readRunLines, runLinesFile } from "./run-lines";
import {
  afterFailure,
  dueThreads,
  GIVE_UP_TEXT,
  type MessageStanding,
  pendingRetries,
  retryAtOnce,
  type UnansweredMessage,
} from "./run-policy/answers";
import {
  acksOf,
  branchOf,
  type DueTime,
  firstReceive,
  firstSelect,
  foldWaits,
  hasWork,
  nextTimer,
  pendingTimes,
  type RestoredTurn,
  readyFor,
  restoredTurns,
  type TimerState,
  timeEvent,
  type WaitEvent,
  type WaitState,
} from "./run-policy/waits";
import { SavedState } from "./saved-state";

type LineOf<K extends RunLine["kind"]> = Extract<RunLine, { kind: K }>;
export type AnsweredLine = LineOf<"answered">;

/** What `agent:ended` says of a turn: its id and meta, as `start()` was given them, and its outcome. */
export type TurnEnd = { turn: string; meta: JsonValue; outcome: TurnOutcome<JsonValue> };

/** What the waits see of a run at `now`: its `run.jsonl` and `in.jsonl`, folded. */
export async function readWaits(runDir: string, now: number): Promise<WaitState> {
  const [{ lines }, events] = await Promise.all([readRunLines(runDir), readIn(runDir)]);
  return foldWaits({ lines, events, now, ids: DERIVED_IDS });
}

/** Those of the messages whose id is one of `ids`. */
const among = (ids: readonly string[]) => (messages: UnansweredMessage[]) =>
  messages.filter(({ event }) => ids.includes(event.id));

/** What a `took` or `race` line names of `event`: its id, and which timer or time it was. */
function takenOf(event: WaitEvent): Taken {
  if (event.origin === "timer") return { id: event.id, timer: event.from };
  if (event.origin === "time") {
    const { id, from: branch, at: due, since } = event;
    return { id, branch, due, ...(since === undefined ? {} : { since }) };
  }
  return { id: event.id };
}

/** An event as a wait returns it. */
function eventOf(event: WaitEvent): WorkflowEvent<string, JsonValue> {
  return Object.freeze({
    id: event.id,
    name: event.name,
    data: event.data,
    from: event.from,
    ...(event.source === undefined ? {} : { source: event.source }),
    at: event.at,
  });
}

/**
 * Thrown from a wait that parked the run: nothing waits to be taken, no turn runs, and the
 * attempt's `parked` ending is written. The runner ends the attempt with it.
 */
export class RunParked extends Error {
  constructor(readonly wait: WaitingJson) {
    super(`parked${wait.label === undefined ? "" : `: ${wait.label}`}`);
    this.name = "RunParked";
  }
}

/** How a run parks at a wait: whether it may, and the ending it writes when it does. */
export type Parking = {
  /** Nothing of the run works but this wait, so only a new event can change what the code does. */
  idle(): boolean;
  /**
   * With the run idle and nothing to take: calls one agent's due `onTimeout` and resolves true once
   * it returns, or false with none due. The signal stops waiting on it.
   */
  timeout(signal?: AbortSignal): Promise<boolean>;
  /** The end of the earliest agent window still open: the run stays live to it, not parked. */
  liveUntil(): number | undefined;
  /** An operator asked this attempt to park: every agent's window ends now. */
  closeWindows?(): void;
  /** Writes the attempt's `parked` ending, holding the run's lock, so a waker sees it at once. */
  park(wait: WaitingJson): Promise<void>;
  /**
   * The wait stays live to `until` for an agent's window rather than parking, called on each pass
   * that does: a test's hook, which sends what it scripted after a turn.
   */
  live?(until: number): Promise<void>;
  /**
   * With the run about to park and a timer it waits for due at `until`: moves the clock there, and
   * resolves true, rather than parking. A test's virtual clock; false parks.
   */
  skip?(until: number): Promise<boolean>;
};

/**
 * `in.jsonl`'s and `run.jsonl`'s sizes together, which a waiting run polls: a sender's event, or a
 * turn's end this attempt wrote, changes them.
 */
async function sizeOf(runDir: string): Promise<number> {
  const [events, lines] = await Promise.all([
    inSize(runDir),
    stat(runLinesFile(runDir)).then(
      (stats) => stats.size,
      () => 0,
    ),
  ]);
  return events + lines;
}

/** How often a wait looks at its files when no nudge comes: a nudge that failed still arrives. */
const POLL_MS = 1_000;

/**
 * A live run's waits. What they take is the merge of `in.jsonl`'s events, the turns' ends and the
 * timers due; what they took, and the timers and turns the code began, are the attempt's own lines
 * in `run.jsonl`, written through its writer. Parking holds the run's lock, which every sender
 * appends to `in.jsonl` under; a nudge, or the poll when one is lost, makes a waiting `receive`
 * read again.
 */
export class RunWaits {
  #first = true;
  readonly #parked = Promise.withResolvers<never>();
  /** Set once the run parked: its ending is `parked` whatever the code does after. */
  parked: RunParked | undefined;
  /** Rejects with the park, for the runner to race the workflow's body against. */
  readonly whenParked: Promise<never> = this.#parked.promise;

  /** One resolver per wait idle now: a nudge wakes every one, parallel branches' included. */
  readonly #wakes = new Set<() => void>();
  /** This attempt's turns begun, and those whose end is written: only this attempt writes either. */
  readonly #begun = new Set<string>();
  readonly #ended = new Set<string>();
  /** What `wf.state` keeps. */
  readonly state: SavedState;

  constructor(
    private readonly options: {
      runDir: string;
      /** The attempt's writer on `run.jsonl`. */
      lines: RunLines;
      /** Runs `work` holding the run's lock. */
      locked<T>(work: () => Promise<T>): Promise<T>;
      /** Absent, the run never parks: it waits in its process. */
      parking?: Parking;
      now?: () => number;
      /** How often it looks with no nudge; absent, each second. */
      pollMs?: number;
    },
  ) {
    // A run nobody races, such as a test's, leaves no rejection unhandled.
    this.#parked.promise.catch(() => undefined);
    this.state = new SavedState({
      lines: options.lines,
      at: () => this.#at(),
      keep: (written) => this.#keep(written),
      changed: () => this.nudge(),
    });
  }

  #now(): number {
    return this.options.now?.() ?? Date.now();
  }

  get #pollMs(): number {
    return this.options.pollMs ?? POLL_MS;
  }

  #at(): string {
    return new Date(this.#now()).toISOString();
  }

  get #attempt(): number {
    return this.options.lines.attempt;
  }

  #state(): Promise<WaitState> {
    return readWaits(this.options.runDir, this.#now());
  }

  /** Appends one of this attempt's lines. */
  #append(line: RunLine): Promise<void> {
    return this.options.lines.append(line);
  }

  /**
   * Records a turn `start()` begins, before its agent is launched. A turn id this attempt began
   * already is refused: its end is kept once, so a second turn under it would never end.
   */
  async beginTurn(
    agent: string,
    turn: string,
    meta: JsonValue,
    execution: AgentExecution,
  ): Promise<void> {
    const key = JSON.stringify([agent, turn]);
    if (this.#begun.has(key))
      throw new Error(
        `agent ${agent} began turn ${turn} already in this attempt; an id names one turn`,
      );
    this.#begun.add(key);
    await this.#append({
      kind: "turn-started",
      attempt: this.#attempt,
      at: this.#at(),
      agent,
      turn,
      meta,
      execution,
    });
  }

  /** Writes a turn's end once; then this run's wait reads again. */
  async endTurn(agent: string, end: TurnEnd): Promise<void> {
    const id = endIdOf(agent, end.turn, this.#attempt);
    if (!this.#ended.has(id)) {
      this.#ended.add(id);
      await this.#append({
        kind: "turn-ended",
        attempt: this.#attempt,
        at: this.#at(),
        id,
        agent,
        turn: end.turn,
        began: this.#attempt,
        end,
      });
    }
    this.nudge();
  }

  /** A new event was appended: a waiting `receive` reads again. */
  nudge(): void {
    for (const wake of this.#wakes) wake();
  }

  /**
   * The run's timers as set, for `setTimer` and `cancelTimer` to answer at once; whether one fired
   * is the lines' to say.
   */
  readonly #timers = new Map<string, TimerState>();
  /** Timer and state lines not yet written: each wait, and `flush`, waits for them. */
  #writes: Promise<void> = Promise.resolve();

  /** Each agent's turn an earlier attempt started whose end no wait took, once `open` has read it. */
  restored: ReadonlyMap<string, RestoredTurn> = new Map();

  /** Reads what earlier attempts left: once, before the code runs. */
  async open(): Promise<void> {
    const state = await this.#state();
    for (const timer of state.timers.values()) this.#timers.set(timer.name, { ...timer });
    if (state.started) this.started = eventOf(state.started);
    this.restored = restoredTurns(state);
    this.#unanswered = state.unanswered;
    this.state.load(state.saved);
  }

  /** As the lines had it when this attempt last changed it or took one: `retryAt` answers at once. */
  #unanswered: readonly UnansweredMessage[] = [];

  /** The run answers `participant`'s messages from here on; its lines say so once. */
  async beginAnswering(participant: string): Promise<void> {
    await this.#serial(async () => {
      if ((await this.#state()).answering.has(participant)) return;
      await this.#append({
        kind: "answering",
        attempt: this.#attempt,
        at: this.#at(),
        participant,
      });
    });
  }

  /** `participant`'s messages a wait took and nothing has settled. */
  async unanswered(participant: string): Promise<UnansweredMessage[]> {
    return (await this.#state()).unanswered.filter((each) => each.participant === participant);
  }

  async standing(participant: string, id: string): Promise<MessageStanding> {
    return (await this.#state()).standing(participant, id);
  }

  retryAt(participant: string): Date | null {
    const due = pendingRetries(this.#unanswered).get(participant)?.due;
    return due === undefined ? null : new Date(due);
  }

  /** Settles those of `ids` nothing has settled yet; the line, or undefined with none left. */
  async settleMessages(
    participant: string,
    ids: readonly string[],
    by: AnsweredLine["by"],
    text: string | null,
  ): Promise<AnsweredLine | undefined> {
    return this.#changeAnswers(participant, among(ids), async (left) => {
      const line = this.#answered(participant, left, by, text);
      await this.#append(line);
      return line;
    });
  }

  /**
   * Records that the turn for `ids`, one thread's, failed, or that none ran: those tried too often
   * are settled as given up, in the line returned, and the rest get a retry. `left`, the thread's
   * messages the turn had no room for, wait for the same retry and use up no try: due sooner, they
   * would have the thread tried again at once.
   */
  async failMessages(
    participant: string,
    ids: readonly string[],
    failure: { reason: string; untried: boolean; left?: readonly string[] },
  ): Promise<{ givenUp?: AnsweredLine; retry?: string } | undefined> {
    const { reason, untried, left = [] } = failure;
    return this.#changeAnswers(participant, among([...ids, ...left]), async (unanswered) => {
      const tried = unanswered.filter(({ event }) => ids.includes(event.id));
      const waiting = unanswered.flatMap(({ event }) =>
        left.includes(event.id) ? [event.id] : [],
      );
      const { givenUp, again } = afterFailure(tried, {
        untried,
        now: this.#now(),
      });
      const hopeless = tried.filter(({ event }) => givenUp.includes(event.id));
      const line =
        hopeless.length > 0
          ? this.#answered(participant, hopeless, "awf", GIVE_UP_TEXT)
          : undefined;
      if (line) await this.#append(line);
      if (again) {
        const { events, retry } = again;
        await this.#failed(participant, events, { reason, retry, untried });
        if (waiting.length > 0)
          await this.#failed(participant, waiting, { reason, retry, untried: true });
      }
      return { ...(line ? { givenUp: line } : {}), ...(again ? { retry: again.retry } : {}) };
    });
  }

  /** Has the loop woken at once for what is still due, by a retry that uses up no try. */
  async retryAtOnce(participant: string, reason: string): Promise<void> {
    const now = this.#now();
    await this.#changeAnswers(
      participant,
      (unanswered) => dueThreads(unanswered, now).flat(),
      (due) =>
        this.#failed(
          participant,
          due.map(({ event }) => event.id),
          { reason, retry: retryAtOnce(due, now), untried: true },
        ),
    );
  }

  #failed(
    participant: string,
    events: string[],
    { reason, retry, untried }: { reason: string; retry: string; untried: boolean },
  ): Promise<void> {
    return this.#append({
      kind: "answer-failed",
      attempt: this.#attempt,
      at: this.#at(),
      participant,
      events,
      retry,
      reason,
      ...(untried ? { untried: true as const } : {}),
    });
  }

  #answered(
    participant: string,
    messages: readonly UnansweredMessage[],
    by: AnsweredLine["by"],
    text: string | null,
  ): AnsweredLine & RunLine {
    const events = messages.map(({ event }) => event.id);
    return {
      kind: "answered",
      attempt: this.#attempt,
      at: this.#at(),
      participant,
      events,
      by,
      text,
    };
  }

  /** Runs `write` on what `choose` picks of the unanswered, alone: each message is settled once. */
  async #changeAnswers<T>(
    participant: string,
    choose: (unanswered: UnansweredMessage[]) => UnansweredMessage[],
    write: (left: UnansweredMessage[]) => Promise<T>,
  ): Promise<T | undefined> {
    const done = await this.#serial(async () => {
      const left = choose(await this.unanswered(participant));
      if (left.length === 0) return undefined;
      const written = await write(left);
      this.#unanswered = (await this.#state()).unanswered;
      return written;
    });
    this.nudge();
    return done;
  }

  /** The event that created the run, once `open` has read it. */
  started: WorkflowEvent<string, JsonValue> | undefined;

  /**
   * Timer `name`: the one recorded, or one set now, due at `due`, epoch ms, from `when` as the code
   * gave it. `asked` is a `when` that differs from the recorded one, which is kept. Its line is
   * written before the next wait.
   */
  setTimer(name: string, due: number, when: string): { timer: TimerState; asked?: string } {
    const known = this.#timers.get(name);
    if (known) return known.when === when ? { timer: known } : { timer: known, asked: when };
    const timer: TimerState = {
      id: DERIVED_IDS.timer(name),
      name,
      due: new Date(due).toISOString(),
      when,
      cancelled: false,
      taken: false,
      fired: false,
    };
    this.#timers.set(name, timer);
    this.#queue({
      kind: "timer",
      attempt: this.#attempt,
      at: this.#at(),
      name,
      due: timer.due,
      when,
    });
    return { timer };
  }

  /** Cancels timer `name`: it won't fire, and if it is due and not taken, it is withdrawn. */
  async cancelTimer(name: string): Promise<void> {
    const timer = this.#timers.get(name);
    if (timer && !timer.cancelled) {
      timer.cancelled = true;
      this.#queue(this.#cancelled(timer));
    }
    await this.flush();
  }

  /** A timer's line again, cancelled. */
  #cancelled(timer: TimerState): RunLine {
    return {
      kind: "timer",
      attempt: this.#attempt,
      at: this.#at(),
      name: timer.name,
      due: timer.due,
      when: timer.when,
      cancelled: true,
    };
  }

  #queue(line: RunLine): void {
    this.#keep(this.#append(line));
  }

  /** How many timer and state lines are being written. */
  #writing = 0;

  #keep(written: Promise<void>): void {
    this.#writing++;
    const settled = () => {
      this.#writing--;
    };
    written.then(settled, settled);
    this.#writes = Promise.all([this.#writes, written]).then(() => undefined);
    // Its failure is the next wait's, which awaits it.
    this.#writes.catch(() => undefined);
  }

  /** Records what is in hand as handled, with every change to state; resolves once it is on disk. */
  async commitState(): Promise<void> {
    this.state.commit();
    await this.flush();
  }

  /** Waits for the timer and state lines not yet written; fails once one of them has. */
  async flush(): Promise<void> {
    await this.#writes;
  }

  /**
   * Acknowledges what the last call returned, then takes the events not yet acknowledged, waiting
   * for one when there is none. The attempt's first call returns a batch an earlier attempt took
   * and never acknowledged, alone, and writes nothing.
   */
  async receive(
    label: string | undefined,
    /** Rejects the wait: the run ended, or the scope it waits in was cancelled. */
    signal?: AbortSignal,
  ): Promise<WorkflowEvent<string, JsonValue>[]> {
    if (this.#first) {
      this.#first = false;
      const state = await this.#state();
      const held = firstReceive(state);
      if (held) return this.#inHand(this.#events(state, held));
    }
    return this.#wait({ ...(label === undefined ? {} : { label }), take: "all" }, signal);
  }

  /**
   * As `receive`, taking the oldest event `takes` names, alone: a select's next. After a crash, the
   * attempt's first call returns the one an earlier attempt took and never acknowledged.
   */
  async select(
    takes: readonly WaitTake[] | ((state: WaitState) => readonly WaitTake[]),
    label: string | undefined,
    signal?: AbortSignal,
  ): Promise<WorkflowEvent<string, JsonValue>> {
    const read = typeof takes === "function" ? takes : undefined;
    const opening = read || this.#first ? await this.#state() : undefined;
    const first = read ? read(opening!) : (takes as readonly WaitTake[]);
    let returns = false;
    if (this.#first) {
      this.#first = false;
      const held = firstSelect(opening!, first);
      if ("event" in held) {
        const event = eventOf(held.event);
        this.#inHand([event]);
        return event;
      }
      returns = held.returns;
    }
    const [event] = await this.#wait(
      {
        ...(label === undefined ? {} : { label }),
        take: "oldest",
        takes: [...first],
        ...(read ? { read } : {}),
        ...(returns ? { returns } : {}),
      },
      signal,
    );
    return event as WorkflowEvent<string, JsonValue>;
  }

  /**
   * Race `name`: what it took, recorded, or the first event its branches take, under the first
   * branch that takes it. Its own timers, by branch, are cancelled with the win when another branch
   * wins. It acknowledges nothing else, so a loop's batch stays held.
   */
  async race(
    name: string,
    branches: readonly (readonly [string, WaitTake])[],
    owned: ReadonlyMap<string, string>,
    label: string | undefined,
    signal?: AbortSignal,
  ): Promise<{ branch: string; event: WorkflowEvent<string, JsonValue> }> {
    await this.flush();
    const state = await this.#state();
    const won = state.races.get(name);
    const recorded = won && state.events.get(won.ids[0] as string);
    if (won && recorded) {
      // A crash between its win and its cancels left a loser to cancel now.
      for (const [branch, timer] of owned)
        if (branch !== won.branch && !state.timers.get(timer)?.cancelled)
          await this.cancelTimer(timer);
      return { branch: won.branch, event: eventOf(recorded) };
    }
    const [event] = await this.#wait(
      {
        ...(label === undefined ? {} : { label }),
        take: "oldest",
        takes: branches.map(([, take]) => take),
        race: { name, branches, owned },
      },
      signal,
    );
    const taken = event as WorkflowEvent<string, JsonValue>;
    return { branch: branchOf(branches, taken) as string, event: taken };
  }

  async #wait(
    spec: {
      label?: string;
      take: "all" | "oldest";
      takes?: WaitTake[];
      /** Reads the takes again at each pass: a select's times, read from state or a timetable. */
      read?: (state: WaitState) => readonly WaitTake[];
      returns?: boolean;
      race?: {
        name: string;
        branches: readonly (readonly [string, WaitTake])[];
        owned: ReadonlyMap<string, string>;
      };
    },
    signal: AbortSignal | undefined,
  ): Promise<WorkflowEvent<string, JsonValue>[]> {
    const { label, take, read, returns, race } = spec;
    let { takes } = spec;
    const { runDir } = this.options;
    await this.flush();
    // Outside a race, the wait acknowledges the held batch, unless it hands it back.
    const loop = race === undefined;
    /** The wait's line: the first carries what it acknowledges, or `returns`; one rewritten neither. */
    const waitLine = (first: { acks?: string[]; state?: Saved } | undefined): RunLine => ({
      kind: "wait",
      attempt: this.#attempt,
      at: this.#at(),
      ...(label === undefined ? {} : { label }),
      ...(takes === undefined ? {} : { takes }),
      ...(race === undefined ? {} : { race: race.name }),
      ...(first?.acks ? { acks: first.acks } : {}),
      ...(first?.state ? { state: first.state } : {}),
      ...(first && returns ? { returns: true as const } : {}),
    });
    // What it acknowledges is read and written in one step, ordered with every took this attempt
    // writes: a wait beside it, in a parallel branch, can't hold a batch in between.
    await this.#serial(async () => {
      const acks = loop && !returns ? acksOf(await this.#state()) : undefined;
      const first = acks ? { acks } : {};
      if (loop)
        await this.state.handle((state) => waitLine({ ...first, ...(state ? { state } : {}) }));
      else await this.#append(waitLine(first));
    });
    /**
     * Takes what is ready now, read again on the chain every take is written on: a wait beside it,
     * in a parallel branch, can't have taken the same event in between. Undefined with none.
     */
    const took = (): Promise<WaitEvent[] | undefined> =>
      this.#serial(async () => {
        const state = await this.#state();
        const ready = readyFor(state, takes);
        if (ready.length === 0) return undefined;
        const ids = take === "oldest" ? ready.slice(0, 1) : ready;
        const events = ids.map((id) => state.events.get(id) as WaitEvent);
        await this.#took(events, race);
        return events;
      });
    const returned = (taken: readonly WaitEvent[]) => {
      const events = taken.map(eventOf);
      return loop ? this.#inHand(events) : events;
    };
    for (;;) {
      signal?.throwIfAborted();
      // Armed before reading, so a nudge between the read and the wait is not lost.
      let wake: () => void = () => undefined;
      const woken = new Promise<void>((resolve) => {
        wake = resolve;
      });
      this.#wakes.add(wake);
      try {
        // Before the read too: what is appended after the read changes it, nudged or not.
        let size = await sizeOf(runDir);
        let state = await this.#state();
        const { changes } = this.state;
        if (read) {
          // A time moved while it waited, by an agent's onTimeout or a parallel branch: a parked
          // run's `until`, and its wake, read the last wait line.
          const fresh = [...read(state)];
          if (JSON.stringify(fresh) !== JSON.stringify(takes)) {
            takes = fresh;
            await this.#append(waitLine(undefined));
            // Its own line is no news: sized again, and read again after.
            size = await sizeOf(runDir);
            state = await this.#state();
          }
        }
        if (state.parks.has(this.#attempt)) this.options.parking?.closeWindows?.();
        if (readyFor(state, takes).length > 0) {
          const events = await took();
          if (events) return returned(events);
          continue;
        }
        const time = pendingTimes(state, takes)[0];
        if (time && Date.parse(time.due) <= this.#now()) {
          const taken = await this.#takeTime(time, takes, read);
          if (taken) return returned([taken]);
          continue;
        }
        const next = nextTimer(state, takes);
        if (next !== undefined && next <= this.#now()) continue;
        const { parking } = this.options;
        const idle = parking?.idle() ?? false;
        // Before the handlers, on the same clock: a window that passes between the two is due by the
        // time `timeout` looks, never parked past.
        const live = parking && idle ? parking.liveUntil() : undefined;
        // Read again after a handler: what arrived meanwhile is taken first.
        if (parking && idle && (await parking.timeout(signal))) continue;
        if (parking && live !== undefined) await parking.live?.(live);
        else if (parking && idle) {
          if (next !== undefined && (await parking.skip?.(next))) continue;
          const wait: WaitingJson = {
            ...(label === undefined ? {} : { label }),
            ...(next === undefined ? {} : { until: new Date(next).toISOString() }),
          };
          // Checked once more under the lock, which every sender appends under: an event sent now is
          // either seen here, or sent after `parked` is written and continues the run.
          const parked = await this.options.locked(async () => {
            const now = this.#now();
            if (hasWork(await readWaits(runDir, now), takes)) return false;
            await this.flush();
            // Code beside this wait may have begun a stage or a turn since it was found idle, or
            // changed the state: that is on disk, and its time waited for, before another process
            // takes the run. Nothing is awaited from here to the ending.
            if (!parking.idle() || this.#writing > 0) return false;
            const changed = this.state.changes !== changes;
            if (changed && read && JSON.stringify([...read(state)]) !== JSON.stringify(takes))
              return false;
            this.state.end();
            await parking.park(wait);
            return true;
          });
          if (parked) {
            this.parked = new RunParked(wait);
            this.#parked.reject(this.parked);
            throw this.parked;
          }
          continue;
        }
        // Only a nudge, the size poll or the next timer wakes it, or, with a turn running, its end,
        // which may let the run park: looked at each poll. In a window, its end.
        const longest =
          parking && !idle
            ? this.#pollMs
            : live !== undefined
              ? live - this.#now()
              : Number.POSITIVE_INFINITY;
        await this.#idle(
          woken,
          size,
          Math.min(longest, next === undefined ? longest : next - this.#now()),
          signal,
        );
      } finally {
        this.#wakes.delete(wake);
      }
    }
  }

  /** The wait lines and takes this attempt writes, one at a time. */
  #serialized: Promise<void> = Promise.resolve();

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const done = this.#serialized.then(work);
    this.#serialized = done.then(
      () => undefined,
      () => undefined,
    );
    return done;
  }

  /** Writes what a wait took: a `took`, or a race's win and its cancels. */
  async #took(
    events: readonly WaitEvent[],
    race:
      | {
          name: string;
          branches: readonly (readonly [string, WaitTake])[];
          owned: ReadonlyMap<string, string>;
        }
      | undefined,
  ): Promise<void> {
    const entries = events.map(takenOf);
    const at = this.#at();
    if (!race) {
      await this.#append({
        kind: "took",
        attempt: this.#attempt,
        at,
        took: entries,
      });
      if (this.#unanswered.some(({ retry }) => retry && !retry.taken))
        this.#unanswered = (await this.#state()).unanswered;
      return;
    }
    const branch = branchOf(race.branches, events[0] as WaitEvent) as string;
    await this.#append({
      kind: "race",
      attempt: this.#attempt,
      at,
      name: race.name,
      branch,
      took: entries,
    });
    // A crash before these leaves them to the rerun, which answers from the win and cancels them.
    for (const [owner, timer] of race.owned) {
      const known = this.#timers.get(timer);
      if (owner === branch || !known || known.cancelled) continue;
      known.cancelled = true;
      await this.#append(this.#cancelled(known));
    }
  }

  /**
   * A select's time read from state, due with no event ready: taken, its `took` naming its branch and
   * time. Undefined when it moved meanwhile, or an event came, which goes first.
   */
  async #takeTime(
    time: DueTime,
    takes: readonly WaitTake[] | undefined,
    read: ((state: WaitState) => readonly WaitTake[]) | undefined,
  ): Promise<WaitEvent | undefined> {
    // Read again on the takes' chain: a wait beside it may have taken it, or an event come.
    return this.#serial(async () => {
      const again = await readWaits(this.options.runDir, this.#now());
      // Code beside the wait may have moved it while the lines were read.
      if (read && !read(again).some((take) => take.from === time.branch && take.due === time.due))
        return undefined;
      const id = DERIVED_IDS.at(time.branch, time.due);
      if (again.events.has(id) || readyFor(again, takes).length > 0) return undefined;
      const event = timeEvent(id, time);
      await this.#took([event], undefined);
      return event;
    });
  }

  async #idle(
    woken: Promise<void>,
    size: number,
    ms: number,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let poll: ReturnType<typeof setInterval> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      await Promise.race([
        woken,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, Math.max(0, Math.min(ms, 2 ** 31 - 1)));
        }),
        new Promise<void>((resolve) => {
          poll = setInterval(() => {
            void sizeOf(this.options.runDir).then((now) => {
              if (now !== size) resolve();
            });
          }, this.#pollMs);
        }),
        new Promise<void>((_, reject) => {
          if (!signal) return;
          onAbort = () => reject(signal.reason);
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
        }),
      ]);
    } finally {
      clearTimeout(timer);
      clearInterval(poll);
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
  }

  /** `events`, which the loop's code now handles. */
  #inHand(events: WorkflowEvent<string, JsonValue>[]): WorkflowEvent<string, JsonValue>[] {
    this.state.take(events.map(({ id }) => id));
    return events;
  }

  #events(state: WaitState, ids: readonly string[]): WorkflowEvent<string, JsonValue>[] {
    return ids.flatMap((id) => {
      const event = state.events.get(id);
      return event ? [eventOf(event)] : [];
    });
  }
}
