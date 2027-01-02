import type { RunLine, Saved } from "@agentswf/contract/records";
import {
  isJsonValue,
  type JsonObject,
  type JsonValue,
  nameProblem,
  type State,
} from "@agentswf/contract/workflow";
import type { RunLines } from "./run-lines";

const JSON_ONLY =
  "JSON: objects, arrays, strings, finite numbers, booleans and null, and a Date as its ISO string";

/** `value` as the record will give it back, which nothing can change in place. */
function frozenCopy(value: JsonValue): JsonValue {
  return JSON.parse(JSON.stringify(value), (_key, each) => Object.freeze(each)) as JsonValue;
}

const isFields = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * An attempt's state, by name, and when each change is written. Events are in hand from the wait
 * that returned them to the line that records them handled; a change made between is written in that
 * line, so a crash leaves both or neither.
 */
export class SavedState {
  readonly #values = new Map<string, JsonObject>();
  readonly #opened = new Set<string>();
  /** The names changed with an event in hand. */
  readonly #unsaved = new Set<string>();
  #inHand: readonly string[] | undefined;
  /** The last line that recorded events handled. If its write fails, no later change is written. */
  #handled: Promise<void> | undefined;
  #ended = false;
  /** How many times a value was set: a wait that read one tells whether it moved since. */
  changes = 0;

  constructor(
    private readonly options: {
      lines: RunLines;
      at(): string;
      /** Awaits `written`, and fails on it, at the next flush. */
      keep(written: Promise<void>): void;
      /** A change was saved: a wait whose time reads it looks again. */
      changed(): void;
    },
  ) {}

  /** What earlier attempts saved. */
  load(saved: ReadonlyMap<string, JsonValue>): void {
    for (const [name, value] of saved) this.#values.set(name, frozenCopy(value) as JsonObject);
  }

  /** A wait returned these events: they are in hand. */
  take(ids: readonly string[]): void {
    this.#inHand = ids;
  }

  /**
   * Appends the line `lineOf` makes, which records what is in hand as handled, with the changes made
   * meanwhile. In hand no more from this call on: a change after it has a line of its own, behind this
   * one.
   */
  handle(lineOf: (state: Saved | undefined) => RunLine): Promise<void> {
    const state = [...this.#unsaved].map((name) => ({ name, value: this.#valueOf(name) }));
    this.#unsaved.clear();
    this.#inHand = undefined;
    const line = lineOf(state.length > 0 ? state : undefined);
    const kept = this.#values.size > 0;
    const written = this.options.lines.append(line, kept ? this.#handled : undefined);
    this.#handled = written;
    // Unwritten, what is in memory is ahead of the record for good: every later wait fails too.
    if (kept) this.options.keep(written);
    return written;
  }

  /** The body ended or parked: what it left running changes nothing. */
  end(): void {
    this.#ended = true;
  }

  /** State `name`; `allowed` throws where the code may not `set` it. */
  open<T extends object>(name: string, initial: T, allowed: (what: string) => void): State<T> {
    this.#assertOpen(`state ${name}`);
    if (typeof name !== "string") throw new Error("a state's name is a string");
    const problem = nameProblem(name);
    if (problem) throw new Error(`state ${name}: its name is ${problem}`);
    if (this.#opened.has(name))
      throw new Error(`state ${name} is open in this attempt already; pass its handle on`);
    if (!isFields(initial) || !isJsonValue(initial))
      throw new Error(`state ${name}'s first value is an object that holds only ${JSON_ONLY}`);
    const first = frozenCopy(initial) as JsonObject;
    const saved = this.#values.get(name);
    this.#opened.add(name);
    if (!saved || Object.keys(first).some((field) => !Object.hasOwn(saved, field))) {
      this.#values.set(name, Object.freeze({ ...first, ...saved }));
      this.#write([name]);
    }
    let changing = false;
    const change = (apply: (draft: T) => void) => {
      const what = `state ${name}'s set`;
      this.#assertOpen(what);
      allowed(what);
      if (changing) throw new Error(`${what} is called inside its own change`);
      const draft = structuredClone(this.#valueOf(name)) as JsonObject;
      changing = true;
      let returned: unknown;
      try {
        returned = apply(draft as T);
      } finally {
        changing = false;
      }
      if (typeof (returned as PromiseLike<unknown> | undefined)?.then === "function") {
        Promise.resolve(returned).catch(() => undefined);
        throw new Error(`state ${name}'s change is async; await first, then set what came of it`);
      }
      if (!isJsonValue(draft))
        throw new Error(`state ${name} can hold only ${JSON_ONLY}; nothing was changed`);
      const gone = Object.keys(first).find((field) => !Object.hasOwn(draft, field));
      if (gone !== undefined)
        throw new Error(
          `state ${name}'s change removes ${gone}, which its first value has and would bring back; set it to null`,
        );
      this.#values.set(name, frozenCopy(draft) as JsonObject);
      this.changes++;
      if (this.#inHand) this.#unsaved.add(name);
      else this.#write([name]);
    };
    const read = () => this.#valueOf(name) as State<T>["value"];
    return Object.freeze({
      get value() {
        return read();
      },
      set: change,
    });
  }

  /** Records what is in hand as handled, with every change, in a line of its own. */
  commit(): void {
    this.#assertOpen("commitState()");
    const acks = this.#inHand;
    if (!acks) return;
    this.options.keep(this.handle((state = []) => ({ ...this.#line(state), acks: [...acks] })));
  }

  #assertOpen(what: string): void {
    if (this.#ended) throw new Error(`${what}: the attempt has ended, so nothing would be saved`);
  }

  #valueOf(name: string): JsonObject {
    return this.#values.get(name) as JsonObject;
  }

  #line(state: Saved): RunLine & { kind: "state" } {
    return { kind: "state", attempt: this.options.lines.attempt, at: this.options.at(), state };
  }

  /** Saves `names` now, in a line of their own, unless the events before it were left unhandled. */
  #write(names: readonly string[]): void {
    const state = names.map((name) => ({ name, value: this.#valueOf(name) }));
    const written = this.options.lines.append(this.#line(state), this.#handled);
    this.options.keep(written);
    written.then(
      () => this.options.changed(),
      () => undefined,
    );
  }
}
