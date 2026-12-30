import type { WaitTake } from "@agentswf/contract/records";
import { awfEventOf, type Timer, type WaitOptions } from "@agentswf/contract/workflow";
import { isStartedTurn } from "./logical-agent";
import { signalOf, source, takeOf } from "./sources";
import { type TimedSource, timedOf } from "./timed-sources";
import type { RunWaits } from "./waits";

/** A sleep's time, checked where it is given. */
export function checkedWhen(when: unknown): string | Date {
  if (when instanceof Date || typeof when === "string") return when;
  if (timedOf(when)?.kind === "at")
    throw new Error(
      "sleep is for a duration or a Date; wf.at() is a select's branch, read at each of its waits",
    );
  throw new Error('sleep is for a duration, "2h", or until a Date');
}

/** Receive's options as given, checked: what a typed caller can't get wrong, a plain one can. */
export function receiveLabel(options: unknown): string | undefined {
  if (options === undefined) return undefined;
  if (typeof options !== "object" || options === null) throw new Error("receive takes { label? }");
  // `take: "all"` was the default, so only "oldest" asked for what receive no longer does.
  const { take } = options as { take?: unknown };
  if (take !== undefined && take !== "all")
    throw new Error(
      "receive takes every event not yet acknowledged; wf.select takes one at a time",
    );
  if ("until" in options)
    throw new Error("receive has no until: a timer, wf.timer(name, when), wakes it");
  return labelOf((options as WaitOptions).label);
}

/** A wait's label, a function's asked now. */
export function labelOf(label: unknown): string | undefined {
  const given = typeof label === "function" ? label() : label;
  if (given !== undefined && typeof given !== "string")
    throw new Error("a wait's label is a string, or a function that returns one");
  return given;
}

/** A wait's branches, by name, checked: a race may give a duration where a select may not. */
export function branchesOf(
  what: string,
  branches: unknown,
  durations: boolean,
): [string, unknown][] {
  if (typeof branches !== "object" || branches === null || Array.isArray(branches))
    throw new Error(`${what} takes its branches as an object, { name: source }`);
  const entries = Object.entries(branches);
  if (entries.length === 0) throw new Error(`${what} has no branches: it would never return`);
  if ("key" in branches) throw new Error(`${what}: no branch is named key, which the answer uses`);
  for (const [branch, source] of entries)
    if (typeof source === "string" && !durations)
      throw new Error(`${what}'s ${branch} is a duration: a timer in a loop is wf.timer()'s`);
  return entries;
}

/** What a race's timer is given in place of each timed source. */
const TIMER_WHEN: Record<TimedSource["kind"], string> = { at: "date", every: '"30m"' };

/** What `source` takes, as a branch gives it. */
export function sourceTake(what: string, branch: string, source: unknown): WaitTake {
  const take = takeOf(source);
  if (take) return take;
  const timed = timedOf(source);
  if (timed)
    throw new Error(
      `${what}'s ${branch} is wf.${timed.kind}(), a select's: a race answers once, so it takes a timer, wf.timer(name, ${TIMER_WHEN[timed.kind]})`,
    );
  if (isStartedTurn(source))
    throw new Error(
      `${what}'s ${branch} is a started turn: name its agent, { ${branch}: agent }, which has at most one`,
    );
  throw new Error(`${what}'s ${branch} is not a source: a timer, a signal, or an agent`);
}

/** The sources only a run of a workflow with events hears. */
export const HEARD_WITH_EVENTS: ReadonlySet<string> = new Set(["agent:ended", "participant:reply"]);

/** One of the workflow's own events, by name, as a source. */
export function signalSource(name: string, declared: ReadonlySet<string>): unknown {
  if (typeof name !== "string")
    throw new Error(
      `a signal is one of the workflow's declared events, by name; not ${String(name)}`,
    );
  if (!declared.has(name))
    throw new Error(
      declared.size === 0
        ? `signal ${name}: the workflow declares no events`
        : `signal ${name}: the workflow declares no such event; its events are ${[...declared].join(", ")}`,
    );
  const awf = awfEventOf(name);
  if (awf?.kind === "ended")
    throw new Error(
      `signal ${name}: an agent's end is waited on by naming the agent, { done: ${awf.key} }, not a signal`,
    );
  // `in.jsonl` keeps a reply under its record name, from the participant's key.
  const take = awf ? { name: "participant:reply", from: awf.key } : { name };
  return signalOf({ name }, take);
}

/** Timer `name`'s source. */
export function timerSource(waits: RunWaits, name: string, due: string): Timer {
  return source(
    { name, due, cancel: () => waits.cancelTimer(name) },
    { name: "timer:due", from: name },
  ) as unknown as Timer;
}
