import { join } from "node:path";
import type { FactsProblem } from "../env/facts";
import type { TrialRecord } from "../format/records";
import type { Fact } from "../format/settings";
import type { Gathered } from "../format/trial-file";
import { runHelper } from "./code-graders";
import type { DatasetInfo } from "./dataset";
import { GRADING_FILE } from "./eval-files";

// `grading.ts`'s `facts`, run on a trial record outside the trial, in the checkout that ran the
// command. Facts are never kept with the trial: each grading reads them off its record again, so
// a `facts` fixed later grades old trials by the fix.

export type FactsRead = { facts: Record<string, Fact> } | { problem: FactsProblem };

/** Reads the facts of each record, in order; one helper process for them all. */
export type FactsReader = (records: readonly Gathered[], work: string) => Promise<FactsRead[]>;

/** The trial record as `facts` reads it: its own parts of the stored trial, and nothing else. */
export function recordOf(trial: TrialRecord): Gathered {
  return {
    ...(trial.result !== undefined ? { result: trial.result } : {}),
    stages: trial.stages ?? {},
    stubbedStages: trial.stubbedStages ?? {},
    ...(trial.stoppedAfter !== undefined ? { stoppedAfter: trial.stoppedAfter } : {}),
    calls: trial.calls ?? {},
    requests: trial.requests ?? [],
    ...(trial.values !== undefined ? { values: trial.values } : {}),
    files: trial.files,
  };
}

/** A dataset's `facts`: none in its `grading.ts` gives every record no facts, and runs nothing. */
export function factsReader(
  dataset: DatasetInfo,
  root: string,
  env: Record<string, string>,
  timeoutMs: number,
): FactsReader {
  const file = join(dataset.evalDir, GRADING_FILE);
  return async (records, work) => {
    if (records.length === 0) return [];
    if (!dataset.grading.facts) return records.map(() => ({ facts: {} }));
    let answer: { facts?: FactsRead[]; error?: string };
    try {
      answer = (await runHelper(
        { mode: "facts", file, records },
        { root, work, env, timeoutMs, name: "facts" },
      )) as typeof answer;
    } catch (error) {
      answer = { error: (error as Error).message };
    }
    if (answer.error !== undefined || !answer.facts) {
      const reason = `${GRADING_FILE}'s facts didn't run: ${answer.error ?? "no answer"}`;
      return records.map(() => ({ problem: { code: "facts-missing" as const, reason } }));
    }
    return answer.facts;
  };
}
