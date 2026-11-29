import type { LogEventJson, LogsJson, TurnRecord } from "@agentswf/contract/records";
import { runFactName, TURN_OUTCOMES } from "../format/settings";

/** A turn or compaction of a trial's run, as `awf logs --json` printed it once it settled. */
export type RunTurn = Pick<
  TurnRecord,
  "kind" | "attempt" | "agent" | "outcome" | "stage" | "label" | "deliveredAt" | "settledAt"
> & {
  /** A message to the agent started it, not the workflow: the line's `cause`. */
  caused?: true;
};

/**
 * The turns and compactions in `awf logs --json`'s page, in the order the page holds them;
 * undefined when the text is no page. An event of a kind or shape this lab doesn't know is
 * skipped, as every reader of the run's logs skips one.
 */
export function turnsOf(text: string): RunTurn[] | undefined {
  const events = eventsOf(text);
  if (!events) return undefined;
  return events.flatMap((event: LogEventJson) => {
    if (!event || typeof event !== "object") return [];
    if (event.kind !== "turn" && event.kind !== "compact") return [];
    const line = event as Partial<RunTurn>;
    if (typeof line.agent !== "string" || typeof line.outcome !== "string") return [];
    if (typeof line.attempt !== "number") return [];
    return [
      {
        kind: event.kind,
        attempt: line.attempt,
        agent: line.agent,
        outcome: line.outcome,
        ...(typeof line.stage === "string" ? { stage: line.stage } : {}),
        ...(typeof line.label === "string" ? { label: line.label } : {}),
        ...(typeof line.deliveredAt === "string" ? { deliveredAt: line.deliveredAt } : {}),
        ...(typeof line.settledAt === "string" ? { settledAt: line.settledAt } : {}),
        ...((line as { cause?: unknown }).cause ? { caused: true as const } : {}),
      },
    ];
  });
}

/** The agents the run opened, by name, the calling session's left out; undefined for no page. */
export function agentsOpenedOf(text: string): string[] | undefined {
  const events = eventsOf(text);
  if (!events) return undefined;
  const names = events.flatMap((event) => {
    if (!event || typeof event !== "object" || event.kind !== "agent-opened") return [];
    const line = event as { agent?: unknown; caller?: unknown };
    return typeof line.agent === "string" && !line.caller ? [line.agent] : [];
  });
  return [...new Set(names)];
}

function eventsOf(text: string): LogEventJson[] | undefined {
  let page: Partial<LogsJson>;
  try {
    page = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!page || typeof page !== "object" || !Array.isArray(page.events)) return undefined;
  return page.events;
}

/**
 * The run facts: what the run's own record says of its path, beside `grading.ts`'s facts and under
 * reserved `_` names. Turns only; compactions are left out, and a nudge is part of its turn.
 * `_turns` and each outcome's count every turn; an agent's, the turns the workflow started (not a
 * message's), by its name over every call path and attempt, 0 for an agent opened that took none.
 */
export function runFactsOf(
  turns: readonly RunTurn[],
  opened: readonly string[],
): Record<string, number> {
  const facts: Record<string, number> = { _turns: 0 };
  for (const outcome of TURN_OUTCOMES) facts[runFactName.outcome(outcome)] = 0;
  for (const agent of opened) facts[runFactName.agent(agent)] = 0;
  const add = (name: string) => {
    facts[name] = (facts[name] ?? 0) + 1;
  };
  for (const turn of turns) {
    if (turn.kind !== "turn") continue;
    add("_turns");
    add(runFactName.outcome(turn.outcome));
    if (!turn.caused) add(runFactName.agent(turn.agent));
  }
  return facts;
}
