import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { LABEL_KIND, type LabelRecord, LabelRecordSchema } from "../format/records";
import { checkSchema, describeProblems } from "../shared/validate";
import { versionKey } from "../shared/version";
import { newestEntries, trialOutcome, votersOf } from "./outcome";
import { Refusal } from "./refusal";
import type { StoredTrial } from "./store";

// Your marks: `{store}/labels/{dataset}.jsonl`, one line per label, newest last. They are on the
// trial, found by its trial id, not on each criterion; a note says why.

const LABEL_FAMILY = LABEL_KIND.slice(0, LABEL_KIND.indexOf("/") + 1);

export const labelsFileOf = (store: string, dataset: string) =>
  join(store, "labels", `${dataset}.jsonl`);

export function appendLabel(store: string, dataset: string, label: LabelRecord): void {
  const file = labelsFileOf(store, dataset);
  const checked = checkSchema(LabelRecordSchema, label);
  if (!checked.ok) throw new Error(describeProblems(file, checked.problems));
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(checked.value)}\n`);
}

function readLines(file: string): LabelRecord[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .flatMap((line) => {
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        return [];
      }
      // A line of another format, such as an older one, is left out, as other records are; a label
      // of this format that doesn't read stops the command rather than drop out unseen.
      const kind = (value as { kind?: unknown } | null)?.kind;
      if (typeof kind !== "string" || !kind.startsWith(LABEL_FAMILY)) return [];
      const checked = checkSchema(LabelRecordSchema, value);
      if (!checked.ok) throw new Refusal(describeProblems(file, checked.problems));
      return [checked.value];
    });
}

/** Each labeled trial's newest label, by its trial id; a cleared one is no label. */
export function readLabels(store: string, dataset: string): Map<string, LabelRecord> {
  const labels = new Map<string, LabelRecord>();
  const lines = readLines(labelsFileOf(store, dataset));
  // A stable sort: two labels made in the same instant keep the order they were written in.
  for (const line of [...lines].sort((x, y) => x.at.localeCompare(y.at))) {
    if (line.mark === "cleared") labels.delete(line.trialId);
    else labels.set(line.trialId, line);
  }
  return labels;
}

type Tally = { labeled: number; agreed: number };

/** How a grader, or the lab as a whole, agrees with the person's labels. */
export type Agreement = {
  /** Trials marked good, and how many the lab passed. */
  good: Tally;
  /** Trials marked needs-work, and how many the lab failed. */
  needsWork: Tally;
};

export type PersonAgreement = Agreement & {
  /** Labeled trials the lab neither passed nor failed: errored, undecided, by numbers alone. */
  notCompared: number;
  /**
   * Each grader's own agreement, deciding or `manual`, one with an agent by it and its version;
   * with what grading the run's trials cost them.
   */
  graders: (Agreement & { grader: string; cost: number; deciding: boolean })[];
  disagreements: {
    case: string;
    column: number;
    trial: number;
    mark: "good" | "needs-work";
    note?: string;
    outcome: string;
  }[];
};

const tally = (): Agreement => ({
  good: { labeled: 0, agreed: 0 },
  needsWork: { labeled: 0, agreed: 0 },
});

function count(into: Agreement, mark: "good" | "needs-work", verdict: string | undefined) {
  const side = mark === "good" ? into.good : into.needsWork;
  side.labeled++;
  if (verdict === (mark === "good" ? "passed" : "failed")) side.agreed++;
}

/** A grader's name in agreement lines: a judge by its agent, voters and major, minor and pre-release tag. */
function graderName(entry: ReturnType<typeof newestEntries>[number]): string {
  if (!entry.agent) return entry.grader;
  const minor = versionKey(entry.version);
  return `${entry.grader} (${entry.agent.harness}/${entry.agent.model} ×${votersOf(entry.agent)}${minor ? ` ${minor}` : ""})`;
}

/** The lab's agreement with the person on a set of trials, undefined when none is labeled. */
export function agreementOf(
  trials: readonly StoredTrial[],
  labels: ReadonlyMap<string, LabelRecord>,
  decidersOf: (name: string) => ReadonlySet<string> | undefined,
  /** The `manual` graders `grading.ts` lists: graded beside the deciding ones, to compare. */
  manual: ReadonlySet<string> = new Set(),
): PersonAgreement | undefined {
  const all = tally();
  const graders = new Map<string, Agreement & { cost: number; deciding: boolean }>();
  const slot = (entry: ReturnType<typeof newestEntries>[number]) => {
    const name = graderName(entry);
    const into = graders.get(name) ?? { ...tally(), cost: 0, deciding: !manual.has(entry.grader) };
    graders.set(name, into);
    return into;
  };
  /** A grade counted: by a grader that decides the case, or a manual one. */
  const counted = (entry: { grader: string }, deciders: ReadonlySet<string> | undefined) =>
    manual.has(entry.grader) || !deciders || deciders.has(entry.grader);
  // What each grader cost on the run's trials, labeled or not: the price of what it agrees on.
  for (const { record, scores } of trials) {
    const deciders = decidersOf(record.case);
    for (const entry of newestEntries(scores)) {
      if (!counted(entry, deciders)) continue;
      if (entry.estimate !== undefined) slot(entry).cost += entry.estimate;
    }
  }
  const disagreements: PersonAgreement["disagreements"] = [];
  let notCompared = 0;
  for (const { record, scores } of trials) {
    const label = record.trialId ? labels.get(record.trialId) : undefined;
    if (!label || label.mark === "cleared") continue;
    const deciders = decidersOf(record.case);
    const { outcome } = trialOutcome(record, scores, deciders);
    if (outcome !== "passed" && outcome !== "failed") {
      notCompared++;
    } else {
      count(all, label.mark, outcome);
    }
    // Only a verdict can disagree: an errored or undecided trial is counted as not compared.
    if (
      (outcome === "passed" || outcome === "failed") &&
      (label.mark === "good") !== (outcome === "passed")
    ) {
      disagreements.push({
        case: record.case,
        column: record.column,
        trial: record.trial,
        mark: label.mark,
        ...(label.note ? { note: label.note } : {}),
        outcome,
      });
    }
    for (const entry of newestEntries(scores)) {
      if (!counted(entry, deciders)) continue;
      if (entry.skipped || entry.errored || !entry.verdict) continue;
      count(slot(entry), label.mark, entry.verdict);
    }
  }
  if (all.good.labeled + all.needsWork.labeled + notCompared === 0) return undefined;
  return {
    ...all,
    notCompared,
    graders: [...graders]
      .filter(([, a]) => a.good.labeled + a.needsWork.labeled > 0)
      .map(([grader, a]) => ({ grader, ...a })),
    disagreements,
  };
}

/** What clears the judge's "not checked against a person" mark. */
export const JUDGE_CHECK = { labeled: 10, needsWork: 3 } as const;

/**
 * The labeled trials the current judge graded, across the dataset's runs: one per workflow run,
 * counted when its newest grade by this `sentences` grader has this agent and major, minor and
 * pre-release tag.
 */
export function judgeLabeled(
  runs: readonly (readonly StoredTrial[])[],
  labels: ReadonlyMap<string, LabelRecord>,
  judge: { grader: string; harness: string; model: string; minor: string },
): { labeled: number; needsWork: number } {
  const seen = new Map<string, LabelRecord>();
  for (const trials of runs) {
    for (const { record, scores } of trials) {
      const label = record.trialId ? labels.get(record.trialId) : undefined;
      if (!label || seen.has(record.trialId!)) continue;
      const entry = newestEntries(scores).find((e) => e.grader === judge.grader);
      if (!entry || entry.skipped || entry.errored || !entry.verdict) continue;
      const minor = versionKey(entry.version);
      if (
        entry.agent?.harness !== judge.harness ||
        entry.agent?.model !== judge.model ||
        minor !== judge.minor
      )
        continue;
      seen.set(record.trialId!, label);
    }
  }
  const marks = [...seen.values()];
  return {
    labeled: marks.length,
    needsWork: marks.filter((l) => l.mark === "needs-work").length,
  };
}
