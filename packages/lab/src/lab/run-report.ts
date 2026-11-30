import { type LabReport, LabReportSchema, REPORT_KIND } from "../format/output";
import type { RunRecord } from "../format/records";
import { checkSchema, describeProblems } from "../shared/validate";
import { versionKey } from "../shared/version";
import { columnLabel } from "./columns";
import { type Context, envOf, tmpOf } from "./command-context";
import { type ColumnDecision, compareColumns } from "./compare";
import { comparingFile, type DatasetInfo } from "./dataset";
import type { LabGrader } from "./grading";
import { agreementOf, judgeLabeled, type PersonAgreement, readLabels } from "./labels";
import { type CaseRow, newestEntries } from "./outcome";
import { agreements, poolNumbers } from "./pooled";
import { pairedDifference, ratesOf } from "./rates";
import { notRunOf, type RunReport, renderRun, tagRows, trialSums } from "./report";
import { type CaseBar, rowsOf } from "./runs";
import { readableRuns, type StoredTrial } from "./store";
import { afterMsOf } from "./trial-settings";
import type { CaseWorkspace } from "./workspace";

// The report a run ends with: its rows, the other columns, compare's decisions and the person's
// agreement.

/** `compare`'s verdict on each column but the reference; undefined when the dataset has none. */
export async function columnDecisions(
  context: Context,
  {
    workspace,
    info,
    run,
    trials,
    bars,
  }: {
    workspace: CaseWorkspace;
    info: DatasetInfo;
    run: RunRecord;
    trials: readonly StoredTrial[];
    bars: ReadonlyMap<string, CaseBar>;
  },
): Promise<ColumnDecision[] | undefined> {
  return compareColumns({
    run,
    trials,
    bars,
    gradingFile: comparingFile(info),
    root: workspace.root,
    tmp: tmpOf(context),
    env: envOf(context),
    timeoutMs: afterMsOf(info),
  });
}

/**
 * The person's labels on a run's trials and how the lab agrees with them, and how many labeled
 * trials the current judge graded across the dataset's runs, for its "checked" mark.
 */
function personOf({
  workspace,
  dataset,
  trials,
  bars,
  graders,
}: {
  workspace: CaseWorkspace;
  dataset: string;
  trials: readonly StoredTrial[];
  bars: ReadonlyMap<string, CaseBar>;
  graders: readonly LabGrader[] | undefined;
}): Pick<RunReport, "person" | "judgeLabeled" | "manual" | "judges"> {
  const labels = readLabels(workspace.store, dataset);
  const manual = new Set((graders ?? []).filter((g) => g.manual).map((g) => g.name));
  const person = agreementOf(trials, labels, (name) => bars.get(name)?.deciders, manual);
  const judges = graders
    ? new Set(graders.filter((g) => g.agent && !g.manual).map((g) => g.name))
    : undefined;
  const shown = { ...(manual.size > 0 ? { manual } : {}), ...(judges ? { judges } : {}) };
  // The judge whose "checked" mark the report gives: the first `sentences` that decides.
  const listed = graders?.find((g) => g.agent && !g.manual);
  const graded = listed
    ? undefined
    : trials.flatMap((t) => newestEntries(t.scores)).find((e) => e.agent && !manual.has(e.grader));
  const agent = listed?.agent ?? graded?.agent;
  const name = listed?.name ?? graded?.grader;
  if (!agent || !name) return { ...(person ? { person } : {}), ...shown };
  const runs = [...readableRuns(workspace.store, { dataset })].map((r) => r.trials);
  return {
    ...(person ? { person } : {}),
    ...shown,
    judgeLabeled: judgeLabeled(runs, labels, {
      grader: name,
      ...agent,
      minor: versionKey(listed?.version ?? graded?.version) ?? "",
    }),
  };
}

/** The rows of each column but yours, from the second on. */
function otherColumns(
  store: string,
  run: RunRecord,
  trials: readonly StoredTrial[],
  bars: ReadonlyMap<string, CaseBar>,
): CaseRow[][] {
  return run.columns.slice(1).map((_, i) => rowsOf(store, run, trials, bars, i + 1));
}

/**
 * How a run, report or score ends: the run's rows and the other columns', the person's agreement
 * and `compare`'s decisions, rendered, and as `--json` for an exit the caller settles.
 */
export async function runReport(
  context: Context,
  workspace: CaseWorkspace,
  args: {
    /** The dataset as it is now; undefined when it no longer reads. */
    info: DatasetInfo | undefined;
    run: RunRecord;
    trials: readonly StoredTrial[];
    bars: ReadonlyMap<string, CaseBar>;
    graders: readonly LabGrader[] | undefined;
    criteria: number;
    stale?: LabReport["stale"];
    /** The run's plan was printed just before. */
    followsPlan?: boolean;
  },
) {
  const { info, run, trials, bars, stale } = args;
  const rows = rowsOf(workspace.store, run, trials, bars);
  const others = otherColumns(workspace.store, run, trials, bars);
  const personal = personOf({
    workspace,
    dataset: run.dataset,
    trials,
    bars,
    graders: args.graders,
  });
  const decisions = info
    ? await columnDecisions(context, { workspace, info, run, trials, bars })
    : undefined;
  const { text, exit } = renderRun({
    run,
    rows,
    others,
    trials: [...trials],
    criteria: args.criteria,
    ...(stale !== undefined ? { stale } : {}),
    decidersOf: (name) => bars.get(name)?.deciders,
    tagsOf: (name) => bars.get(name)?.tags ?? [],
    ungradedOf: (name) => bars.get(name)?.ungraded,
    ...(args.followsPlan ? { followsPlan: true } : {}),
    ...(decisions ? { decisions } : {}),
    ...personal,
  });
  return {
    rows,
    others,
    person: personal.person,
    decisions,
    text,
    exit,
    json: (exit: number, scored?: LabReport["scored"]) =>
      reportJson({
        ...(scored ? { scored } : {}),
        run,
        rows,
        trials,
        exit,
        bars,
        others,
        ...(stale !== undefined ? { stale } : {}),
        ...(personal.person ? { person: personal.person } : {}),
        ...(decisions ? { decisions } : {}),
      }),
  };
}

/** `report --json`: a run's cases, pooled numbers and agreement, checked against its schema. */
export function reportJson(args: {
  run: RunRecord;
  rows: readonly CaseRow[];
  trials: readonly StoredTrial[];
  exit: number;
  bars: ReadonlyMap<string, CaseBar>;
  stale?: LabReport["stale"];
  withTrials?: boolean;
  others?: readonly CaseRow[][];
  person?: PersonAgreement;
  decisions?: readonly ColumnDecision[];
  scored?: LabReport["scored"];
}): LabReport {
  const { run, rows, trials, exit, bars } = args;
  const own = trials.filter((t) => t.record.column === 0);
  const pooled = poolNumbers(own);
  const decidersOf = (name: string) => bars.get(name)?.deciders;
  const sumsOf = (column: number) => {
    const sums = trialSums(
      trials.filter((t) => t.record.column === column),
      decidersOf,
    );
    return {
      ...(sums.msMedian !== undefined ? { msMedian: sums.msMedian } : {}),
      ...(sums.estimateMedian !== undefined ? { estimateMedian: sums.estimateMedian } : {}),
      estimate: sums.estimate,
      reusedEstimate: sums.reused,
      gradingEstimate: sums.grading,
      unpriced: sums.unpriced,
    };
  };
  const idsOf = (name: string, column: number) =>
    trials.flatMap((t) =>
      t.record.case === name && t.record.column === column && t.record.trialId
        ? [t.record.trialId]
        : [],
    );
  const report: LabReport = {
    kind: REPORT_KIND,
    labRun: run.id,
    dataset: run.dataset,
    partial: run.finished === undefined || run.broke !== undefined,
    ...(run.stopped ? { stop: { why: run.stopped, notRun: notRunOf(run, trials) } } : {}),
    exit,
    params: run.columns[0]!.params,
    code: run.folders[run.columns[0]!.folder]!,
    sums: sumsOf(0),
    reused: trials.filter((t) => t.record.reused).length,
    rates: ratesOf(rows),
    tags: tagRows(rows, (name) => bars.get(name)?.tags ?? []),
    cases: rows.map((row) => ({
      name: row.name,
      verdict: row.tally.verdict ?? null,
      ...(row.tally.none ? { none: row.tally.none } : {}),
      passed: row.tally.passed,
      trials: row.tally.trials,
      trialIds: idsOf(row.name, 0),
      knownFailing: row.knownFailing,
      outcomes: row.outcomes,
      ...(row.why ? { why: row.why } : {}),
      notes: row.notes,
      history: row.history,
    })),
    numbers: Object.fromEntries(
      [...pooled.graders].map(([grader, numbers]) => [grader, Object.fromEntries(numbers)]),
    ),
    numbersLeftOut: pooled.left,
    agreement: agreements(own, (name) => bars.get(name)?.deciders),
    ...(args.person ? { labels: args.person } : {}),
    ...(args.stale !== undefined ? { stale: args.stale } : {}),
    ...(args.others && args.others.length > 0
      ? {
          columns: args.others.map((column, i) => {
            const { folder: at, params } = run.columns[i + 1]!;
            const folder = run.folders[at]!;
            const theirs = poolNumbers(trials.filter((t) => t.record.column === i + 1));
            const difference = pairedDifference(rows, column);
            return {
              label: columnLabel(run, i + 1),
              ...(args.decisions?.[i] ? { compare: args.decisions[i] } : {}),
              rates: ratesOf(column),
              ...(difference ? { difference } : {}),
              ...folder,
              params,
              sums: sumsOf(i + 1),
              numbers: Object.fromEntries(
                [...theirs.graders].map(([grader, numbers]) => [
                  grader,
                  Object.fromEntries(numbers),
                ]),
              ),
              numbersLeftOut: theirs.left,
              cases: column.map((row) => ({
                name: row.name,
                verdict: row.tally.verdict ?? null,
                passed: row.tally.passed,
                trials: row.tally.trials,
                trialIds: idsOf(row.name, i + 1),
              })),
            };
          }),
        }
      : {}),
    ...(args.withTrials ? { trials: trials.map((t) => ({ ...t.record, scores: t.scores })) } : {}),
    ...(args.scored ? { scored: args.scored } : {}),
  };
  const checked = checkSchema(LabReportSchema, report);
  if (!checked.ok) throw new Error(describeProblems("report --json", checked.problems));
  return report;
}
