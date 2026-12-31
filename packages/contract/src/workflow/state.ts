/** `T` as it is read: nothing in it can be changed in place. */
export type DeepReadonly<T> = T extends object
  ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
  : T;

/** What an event workflow remembers between events, saved by the engine: `wf.state()`'s handle. */
export interface State<T> {
  /** As last set. Read it again after a `set`: the value read before isn't changed. */
  readonly value: DeepReadonly<T>;
  /**
   * Changes the value, whole or, when `change` throws, not at all. It is saved at once with no event
   * in hand, and with one, when the loop asks for the next or `wf.commitState()` is called. Not in a
   * stage or a tool's handler: return the value from it, and set it after.
   */
  set(change: (draft: T) => void): void;
}
