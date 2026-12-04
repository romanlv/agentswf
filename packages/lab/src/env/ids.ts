// The engine's rules for the ids a sender names, copied: this side of the lab imports no
// `@agentswf` package. `ids.test.ts` pins each to the engine's own.

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/;
const EVENT_ID = /^[a-z0-9][a-z0-9._@-]{0,127}$/;

/** Whether `awf emit --id` takes `id` as a run's id. */
export function isRunId(id: unknown): id is string {
  return typeof id === "string" && RUN_ID.test(id);
}

/** Whether `awf emit --event-id` takes `id` as an event's id: `awf.` ids are awf's own. */
export function isEventId(id: unknown): id is string {
  return typeof id === "string" && EVENT_ID.test(id) && !id.startsWith("awf.");
}
