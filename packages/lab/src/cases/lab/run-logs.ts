import type { LogEventJson, LogsJson, TurnRecord } from "@agentswf/contract/records";

/** A turn or compaction of a trial's run, as `awf logs --json` printed it once it settled. */
export type RunTurn = Pick<
  TurnRecord,
  "kind" | "attempt" | "agent" | "outcome" | "stage" | "label" | "deliveredAt" | "settledAt"
>;

/**
 * The turns and compactions in `awf logs --json`'s page, in the order the page holds them;
 * undefined when the text is no page. An event of a kind or shape this lab doesn't know is
 * skipped, as every reader of the run's logs skips one.
 */
export function turnsOf(text: string): RunTurn[] | undefined {
  let page: Partial<LogsJson>;
  try {
    page = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!page || typeof page !== "object" || !Array.isArray(page.events)) return undefined;
  return page.events.flatMap((event: LogEventJson) => {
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
      },
    ];
  });
}

/** How a turn can end; each has a count among the run facts, 0 included. */
const OUTCOMES = ["answered", "unanswered", "blocked", "timed-out", "failed", "cancelled"];

const factName = (outcome: string) => outcome.replaceAll("-", "_");

/**
 * The run facts: what the run's own record says of its path, beside `observe`'s facts and under
 * reserved `_` names. Turns only; compactions are left out. A turn's time is from its delivery to
 * its settling.
 */
export function runFactsOf(turns: readonly RunTurn[], ms: number): Record<string, number> {
  const facts: Record<string, number> = { _ms: ms, _turns: 0 };
  for (const outcome of OUTCOMES) facts[`_turns_${factName(outcome)}`] = 0;
  const add = (name: string, n: number) => {
    facts[name] = (facts[name] ?? 0) + n;
  };
  for (const turn of turns) {
    if (turn.kind !== "turn") continue;
    add("_turns", 1);
    add(`_turns_${factName(turn.outcome)}`, 1);
    add(`_turns_by_${turn.agent}`, 1);
    const took =
      turn.deliveredAt && turn.settledAt
        ? Date.parse(turn.settledAt) - Date.parse(turn.deliveredAt)
        : 0;
    add(`_ms_by_${turn.agent}`, Number.isFinite(took) && took > 0 ? took : 0);
  }
  return facts;
}
