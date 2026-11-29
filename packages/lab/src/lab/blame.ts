import type { Errored } from "../format/records";
import type { Fact } from "../format/settings";
import type { EnvValue } from "../format/trial-env";
import { type Phase, type Refused, type TrialLine, TrialLineSchema } from "../format/trial-file";
import { checkSchema } from "../shared/validate";
import type { RunTurn } from "./run-logs";

/** The trial file's lines, each checked; a line that isn't one is the lab's to report. */
export function readTrialLines(text: string): { lines: TrialLine[]; bad: number } {
  const lines: TrialLine[] = [];
  let bad = 0;
  for (const raw of text.split("\n")) {
    if (raw.trim() === "") continue;
    try {
      const checked = checkSchema(TrialLineSchema, JSON.parse(raw));
      if (checked.ok) lines.push(checked.value);
      else bad++;
    } catch {
      bad++;
    }
  }
  return { lines, bad };
}

/** What `awf run` gave back, as far as blame needs it. */
export type RunEnding = {
  /** Absent: awf printed no record. */
  outcome?: string;
  reason?: string;
  value?: unknown;
  stderr: string;
  /** The run was refused at its first agent for a missing login, with no agent opened. */
  loginRefused: boolean;
};

export type Blamed = {
  errored?: Errored;
  workflowError?: string;
  /** Where `workflowError` came from: the body failed, it timed out, or `observe` said `error`. */
  erred?: "body" | "timeout" | "facts";
  stopped?: string;
  workflow?: { name: string; version?: string };
  result?: unknown;
  facts?: Record<string, Fact>;
  stages?: Record<string, unknown>;
  given?: string[];
  until?: string;
  neverReached?: string[];
  unused: string[];
  refused: Refused[];
};

const tail = (text: string) => text.trim().split("\n").slice(-5).join(" ").trim();

/**
 * Whose doing a trial's ending was, from the trial file and the run's record. An error or a
 * timeout is the workflow's only inside the body; anything before the trial file's first line,
 * a refused call, and `setup`, `observe` or teardown are the dataset's, and the dataset's error
 * wins over the workflow's whatever their order. A cancelled run is the lab's: no one's code
 * decided its ending.
 */
export function blame(allLines: readonly TrialLine[], ending: RunEnding): Blamed {
  const cut = allLines.findIndex((line) => "timedOut" in line);
  const lines = cut === -1 ? allLines : allLines.slice(0, cut + 1);
  let phase: Phase | undefined;
  const refused: Refused[] = [];
  let unused: string[] = [];
  let workflow: Blamed["workflow"];
  let datasetError: Extract<TrialLine, { error: unknown }>["error"] | undefined;
  let workflowError: Extract<TrialLine, { error: unknown }>["error"] | undefined;
  let cancelled: Phase | undefined;
  let timedOut: Phase | undefined;
  let stopped: string | undefined;
  let end: Extract<TrialLine, { end: unknown }>["end"] | undefined;
  for (const line of lines) {
    if ("phase" in line) phase = line.phase === "teardown" ? (phase ?? line.phase) : line.phase;
    else if ("refused" in line) refused.push(line.refused);
    else if ("unused" in line) unused = line.unused;
    else if ("workflow" in line) workflow = line.workflow;
    else if ("error" in line) {
      if (line.error.by === "dataset") datasetError ??= line.error;
      else workflowError ??= line.error;
    } else if ("cancelled" in line) cancelled ??= line.cancelled;
    else if ("timedOut" in line) timedOut = line.timedOut;
    else if ("stopped" in line) stopped = line.stopped.reason;
    else if ("end" in line) end = line.end;
  }
  const value =
    ending.outcome === "completed" ? (ending.value as Partial<EnvValue> | undefined) : undefined;
  const base: Blamed = {
    unused: value?.unused ?? unused,
    refused: refused.length > 0 ? refused : (value?.refused ?? []),
    ...((value?.workflow ?? workflow) ? { workflow: value?.workflow ?? workflow } : {}),
  };
  const dataset = (at: Phase | "after", code: Errored["code"], reason: string): Blamed => ({
    ...base,
    errored: { by: "dataset", phase: at, ...(code ? { code } : {}), reason },
  });

  if (cancelled !== undefined || ending.outcome === "cancelled") {
    return {
      ...base,
      errored: {
        by: "lab",
        phase: cancelled ?? phase ?? "body",
        reason: `the run was cancelled${ending.reason ? `: ${ending.reason}` : ""}`,
      },
    };
  }
  if (ending.loginRefused) {
    return {
      ...base,
      errored: {
        by: "provider",
        phase: phase ?? "body",
        code: "login",
        reason: ending.reason ?? "",
      },
    };
  }
  if (base.refused.length > 0) {
    const first = base.refused[0]!;
    return dataset(first.phase, "refused", first.message);
  }
  if (datasetError) return dataset(datasetError.phase, datasetError.code, datasetError.reason);
  if (timedOut) {
    return timedOut === "body"
      ? { ...base, workflowError: "timed out in body", erred: "timeout" }
      : dataset(timedOut, "timed-out", `timed out in ${timedOut}`);
  }
  if (workflowError) return { ...base, workflowError: workflowError.reason, erred: "body" };
  if (lines.length === 0 && ending.outcome !== "completed") {
    // Died before defineTrial wrote anything: trial.ts or what it imports statically, the fix is there.
    const said = tail(ending.stderr) || ending.reason || "awf run printed nothing";
    return dataset("setup", "threw", said);
  }

  const facts = value?.facts ?? end?.facts;
  if (facts) {
    const graded: Blamed = {
      ...base,
      ...(value && "result" in value ? { result: value.result } : {}),
      facts,
      stages: value?.stages ?? end?.stages ?? {},
      given: value?.given ?? end?.given ?? [],
      ...(end?.until ? { until: end.until } : {}),
      ...(end?.neverReached?.length ? { neverReached: end.neverReached } : {}),
    };
    if (stopped && !end?.until) return { ...graded, stopped };
    const flat = Object.entries(facts).find(([, fact]) => !isFlat(fact));
    if (flat) {
      return dataset(
        "observe",
        "fact-type",
        `fact ${flat[0]} is not a string, number, boolean or null`,
      );
    }
    const said = facts.error;
    if (typeof said === "string" && said !== "")
      return { ...graded, workflowError: said, erred: "facts" };
    return graded;
  }
  if (stopped) return { ...base, stopped };
  if (ending.outcome === "completed") {
    return dataset("observe", "facts-missing", "the run completed with no facts");
  }
  const reason = ending.reason ?? (tail(ending.stderr) || `awf run printed no record`);
  if (phase === "body") {
    return {
      ...base,
      workflowError: reason,
      erred: ending.outcome === "timed-out" ? "timeout" : "body",
    };
  }
  const code = ending.outcome === "timed-out" ? "timed-out" : "threw";
  return dataset(phase ?? "setup", code, reason);
}

/**
 * The turn outcomes that are the harness's: it stopped the agent, or failed under it. A turn that
 * timed out ran to the workflow's deadline, and one unanswered answered the workflow's prompt
 * otherwise: both stay the workflow's.
 */
const HARNESS_STOPS: ReadonlySet<string> = new Set(["blocked", "failed"]);

/**
 * A harness's words for a login it lacks or had refused, as a failed turn's reason gives them
 * (`… needs a login …`) and awf's own check at the first agent (`… authentication is required …`).
 * The turn line holds no reason: only a workflow that passes the turn's reason on shows one.
 */
const LOGIN_LOST = /needs a login|authentication is required/;

/**
 * A workflow's ending that a harness's stop explains: the workflow's body failed, or it stopped
 * itself, right after the run's last settled turn ended blocked or failed. Not the body's timeout,
 * the workflow's own deadline, nor an `error` fact `observe` returned. A login lost on the way is
 * the provider's, when the ending's reason says so.
 */
export function harnessStop(
  blamed: Pick<Blamed, "workflowError" | "erred" | "stopped">,
  turns: readonly RunTurn[],
): Errored | undefined {
  const ending =
    blamed.erred === "body" && blamed.workflowError !== undefined
      ? `the run: ${blamed.workflowError}`
      : blamed.stopped !== undefined
        ? `the workflow stopped: ${blamed.stopped}`
        : undefined;
  if (ending === undefined) return undefined;
  const turn = turns.findLast((t) => t.kind === "turn");
  if (!turn || !HARNESS_STOPS.has(turn.outcome)) return undefined;
  const where = turn.stage ? `in stage ${turn.stage}` : "between stages";
  const reason = `${turn.agent}'s turn ${where} ended ${turn.outcome}; ${ending}`;
  if (turn.outcome === "failed" && LOGIN_LOST.test(ending)) {
    return { by: "provider", phase: "body", code: "login", reason };
  }
  return { by: "harness", phase: "body", reason };
}

function isFlat(value: unknown): value is Fact {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}
