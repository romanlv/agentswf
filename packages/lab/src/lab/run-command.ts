import { existsSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { type LabPlan, PLAN_KIND } from "../format/output";
import { type Column, type Params, RUN_KIND, type RunRecord } from "../format/records";
import type { Limits, TargetFile } from "../format/settings";
import { versionKey } from "../shared/version";
import { boxPaths, readPlaceOf } from "./box";
import {
  columnLabel,
  columnsOf,
  combinations,
  type ParamPlan,
  readParams,
  withDeclared,
} from "./columns";
import {
  budgetExit,
  type Context,
  checkoutFolder,
  confirmPlan,
  datasetFacts,
  datasetGraders,
  envOf,
  externalsOf,
  loadDataset,
  printPlan,
  shownPath,
  tagged,
  tmpOf,
  withLock,
  workspaceOf,
} from "./command-context";
import { type CaseInfo, type DatasetInfo, judgesSentences } from "./dataset";
import { checkTargetFile, describeFiles, TARGET_FILE } from "./eval-files";
import type { FactsReader } from "./facts";
import { clearStale } from "./folders";
import { gitState } from "./git";
import type { LabGrader } from "./grading";
import { checkTargetScript, type FolderSetup, inspectFolder } from "./inspect";
import { failedPrecondition, gradingSpend, scoresInRun, trialOutcome, trialSpend } from "./outcome";
import { writeRecords } from "./record-copies";
import { Refusal } from "./refusal";
import { type BuiltCase, buildCases, reusableTrials, reuseKey, reuseTrial } from "./reuse";
import { runReport } from "./run-report";
import { barsOf, type CaseBar, criteriaCount, failedCases } from "./runs";
import { regradePlan, runScore, type ScoreDone, type ScorePlan } from "./score";
import {
  claimRun,
  clearStaleTrialFiles,
  readableRuns,
  readTrials,
  runSpan,
  type StoredTrial,
  writeRun,
  writeTrial,
} from "./store";
import { describeFolder, median, plural, seconds, usd } from "./text";
import { runTrial, type TrialDone, type TrialLab } from "./trial";
import { type ResolvedSettings, readLimits, resolveSettings } from "./trial-settings";
import { type CaseWorkspace, codeFolderOf, inside } from "./workspace";

/**
 * What a loop asks of `run` beyond its options: the code folders, the reference first, in place of
 * your checkout and `--against`; the cases in this order; each case's trials in every column before
 * the next case; and after each case whether to stop, from the trials so far.
 */
export type RunGiven = {
  /** Each with the loop's id of its code, which stands in for a version: no `target.ts` is asked. */
  folders?: readonly { dir: string; version: string }[];
  order?: readonly string[];
  stop?: (run: RunRecord, trials: readonly StoredTrial[]) => Promise<boolean>;
  /** Told the run's id once it has one. */
  started?: (id: string) => void;
  /** Off, the report is not printed: the loop prints its own line. */
  report?: boolean;
  /** The loop's id, kept on the run's record. */
  loop?: string;
  /** Waits for a store another command holds, instead of being refused: a loop's later runs. */
  waitForStore?: boolean;
};

/** How a run ended: its exit, its id once it started, and why it never did. */
export type RunDone = { exit: number; id?: string; unstarted?: string };

/** The lab broke during a run: exit 4. */
class LabBroke extends Error {}

/**
 * A folder of code, its `target.ts`, the version its trials run under, the sandbox and limits its
 * own `target.ts` gives with `--limit` over them, and its git state.
 */
type CodeFolder = {
  folder: FolderSetup;
  targetScript: string;
  version: string;
  settings: ResolvedSettings;
  state: ReturnType<typeof gitState>;
};

/** The trials kept from earlier runs that stand in for new ones, and what they need graded again. */
type Reuse = {
  /** Per case and column, the stored trials that are its first ones. */
  slots: Map<string, { column: number; trials: StoredTrial[] }>;
  count: number;
  /** A trial's reuse key in column `n`, from its built case's digest. */
  keyOf: (n: number, input: string) => string;
  /** The reused trials a key or grader changed for since they were graded. */
  regrade?: ScorePlan;
};

const slotOf = (name: string, column: number) => `${name}\0${column}`;

export async function run(context: Context, given: RunGiven = {}): Promise<RunDone> {
  const { options, environment, stderr } = context;
  const workspace = workspaceOf(context);
  const { info, cases } = loadDataset(context, workspace, options.dataset, options.holdout);
  if (options.holdout && cases.length === 0) {
    throw new Refusal(`${info.name} holds out no case: a key sets holdout: true`);
  }
  const now = environment.now ?? (() => new Date());
  const limits = readLimits(options.limit);
  let checkedTarget: string | undefined;
  const targetScriptOf = () => (checkedTarget ??= checkTargetScript(info.evalDir));
  const folderOf = checkoutFolder(context, workspace, targetScriptOf);
  const graders = await datasetGraders(context, workspace, info, folderOf, now);
  const facts = datasetFacts(context, workspace, info);
  const bars = barsOf(info, cases, graders);
  const paramPlan = readParams(options.param, options.vary);
  const combos = withDeclared(info, combinations(paramPlan));
  const chosen = selectCases(context, workspace, info, cases, bars, combos[0]!, given);
  if ("nothing" in chosen) {
    if (options.json) {
      printPlan(context, {
        kind: PLAN_KIND,
        command: "run",
        dataset: info.name,
        cases: [],
        columns: combos.length * (1 + options.against.length),
        trials: 0,
        nothing: chosen.nothing,
        concurrency: workspace.concurrency,
      });
    } else context.stdout(chosen.nothing);
    return { exit: 0, unstarted: chosen.nothing };
  }
  const { selected, trialsOf } = chosen;
  const targetScript = targetScriptOf();
  const criteria = criteriaCount(
    selected,
    selected.map((c) => c.name),
  );
  if (criteria > 0 && !judgesSentences(info)) {
    throw new Refusal(
      `keys in ${info.name} have must or must-not: list sentences({ agent: "{harness}/{model}", version: "1.0.0" }) in grading.ts's graders, one not manual`,
    );
  }
  const codeFolders: CodeFolder[] = [];
  if (given.folders) {
    // A loop's copies hold your checkout's evals/ as the loop started, which no try may change.
    const settings = resolveSettings(info.target, limits);
    for (const { dir, version } of given.folders) {
      // A loop may name one folder twice: the start against itself, for its spread.
      codeFolders.push(
        await againstFolder(context, workspace, info, dir, [], limits, { version, settings }),
      );
    }
  } else {
    codeFolders.push({
      folder: await folderOf(),
      targetScript,
      version: info.target.version,
      settings: resolveSettings(info.target, limits),
      state: gitState(workspace.root),
    });
    for (const dir of options.against) {
      codeFolders.push(await againstFolder(context, workspace, info, dir, codeFolders, limits));
    }
  }
  // A read the box would hide refuses the run here, not in its first trial.
  for (const code of codeFolders) {
    const { sandbox } = code.settings;
    if (sandbox.by !== "lab" || !sandbox.read) continue;
    boxPaths(
      sandbox.read,
      readPlaceOf(workspace, info, code.targetScript),
      code.folder.root,
      workspace,
      { data: info.dataDir, dir: selected[0]!.dir },
    );
  }
  const columns = columnsOf(codeFolders.length, combos);
  const tmp = tmpOf(context);
  const { built, drop } = buildCases(info.dataDir, selected, tmp);
  try {
    const reuse = await planReuse({
      context,
      workspace,
      info,
      cases,
      selected,
      trialsOf,
      columns,
      codeFolders,
      graders,
      facts,
      tmp,
      now,
      built,
    });
    const plan = planText({
      workspace,
      info,
      selected,
      trialsOf,
      codeFolders,
      paramPlan,
      columns,
      reuse,
      ...(options.budget !== undefined ? { budget: options.budget } : {}),
    });
    if (options.dryRun) {
      if (options.json) printPlan(context, plan.json);
      else context.stdout(plan.text);
      return { exit: 0, unstarted: "a dry run" };
    }
    const withBudget =
      options.budget !== undefined
        ? `${plan.text}\nstops starting trials once their estimates reach ${usd(options.budget)}`
        : plan.text;
    if (!(await confirmPlan(context, withBudget))) {
      stderr("declined; nothing run");
      return { exit: 2, unstarted: "declined" };
    }

    const ran = await withLock(
      context,
      workspace,
      async (): Promise<RunRecord | RunDone> => {
        let record: RunRecord | undefined;
        try {
          const id = claimRun(workspace.store, now());
          record = {
            kind: RUN_KIND,
            id,
            dataset: info.name,
            folders: codeFolders.map((c) => ({
              path: c.folder.root,
              ...c.state,
              version: c.version,
              ...c.settings,
            })),
            columns,
            asked: selected.map((c) => ({ case: c.name, trials: trialsOf(c.name) })),
            ...(given.loop ? { loop: given.loop } : {}),
            started: now().toISOString(),
          };
          writeRun(workspace.store, record);
          given.started?.(id);
          clearStale(tmp);
          clearStaleTrialFiles(workspace.labHome);
          const { runner, logs, estimate } = externalsOf(environment);
          const lab: TrialLab = {
            workspace,
            dataset: info,
            run: id,
            runner,
            logs,
            ...(estimate ? { estimate } : {}),
            tmp,
            env: environment.env ?? process.env,
            graders,
            facts,
            now,
          };
          try {
            record = await runPasses({
              context,
              lab,
              record,
              selected,
              trialsOf,
              codeFolders,
              reuse,
              built,
              bars,
              given,
            });
          } catch (error) {
            record = { ...record, broke: (error as Error).message, finished: now().toISOString() };
            writeRun(workspace.store, record);
            throw new LabBroke(`the lab broke during run ${id}: ${(error as Error).message}`);
          }
          record = { ...record, finished: now().toISOString() };
          writeRun(workspace.store, record);
          return record;
        } catch (error) {
          if (error instanceof LabBroke) {
            stderr(`awf-lab: ${error.message}`);
            return { exit: 4, ...(record ? { id: record.id } : {}) };
          }
          throw error;
        } finally {
          if (record && info.records) writeRecords(workspace.store, info.records, record.id);
        }
      },
      given.waitForStore ?? false,
    );
    if ("exit" in ran) return ran;
    const record = ran;
    const report = await runReport(context, workspace, {
      info,
      run: record,
      trials: readTrials(workspace.store, record.id),
      bars,
      graders,
      criteria,
      followsPlan: true,
    });
    const exit = budgetExit(record.stopped === "budget", report.exit);
    if (given.report !== false) {
      context.stdout(options.json ? JSON.stringify(report.json(exit), null, 2) : report.text);
    }
    return { exit, id: record.id };
  } finally {
    drop();
  }
}

/** The cases to run and each one's trials: `--cases`, a loop's order, `--tags` and `--failed`. */
function selectCases(
  context: Context,
  workspace: CaseWorkspace,
  info: DatasetInfo,
  cases: readonly CaseInfo[],
  bars: ReadonlyMap<string, CaseBar>,
  reference: Params,
  given: RunGiven,
): { selected: CaseInfo[]; trialsOf: (name: string) => number } | { nothing: string } {
  const { options } = context;
  const byName = new Map(cases.map((c) => [c.name, c]));
  for (const name of options.cases ?? []) {
    if (!byName.has(name)) {
      throw new Refusal(
        `no case ${name} in ${info.name}; known: ${cases.map((c) => c.name).join(", ")}`,
      );
    }
  }
  let selected = given.order
    ? given.order.flatMap((name) => byName.get(name) ?? [])
    : options.cases
      ? cases.filter((c) => options.cases!.includes(c.name))
      : [...cases];
  if (selected.length === 0) {
    throw new Refusal(
      `no cases in ${shownPath(context, info.dataDir)}; awf-lab case new ${info.name}/{case} makes one`,
    );
  }
  if (options.tags) {
    const before = selected;
    selected = selected.filter((c) => tagged(c, options.tags!));
    if (selected.length === 0) {
      const tags = options.tags.join(" or ");
      if (options.cases) {
        throw new Refusal(`none of --cases ${options.cases.join(",")} has tag ${tags}`);
      }
      const known = [...new Set(before.flatMap((c) => c.key.tags ?? []))].sort();
      const which = options.holdout ? "held-out case" : "case";
      throw new Refusal(
        `no ${which} in ${info.name} has tag ${tags}; ${known.length > 0 ? `its tags: ${known.join(", ")}` : `its ${which}s have no tags`}`,
      );
    }
  }
  const failed = options.failed
    ? failedCases(workspace.store, info.name, workspace.root, reference, bars)
    : undefined;
  // A known-failing case is expected to fail: --failed asks after the cases that shouldn't.
  if (failed) for (const [name] of failed) if (bars.get(name)?.knownFailing) failed.delete(name);
  if (failed) selected = selected.filter((c) => failed.has(c.name));
  if (selected.length === 0) {
    return { nothing: "nothing to run: no case's newest verdict is failed, flaky or unclear" };
  }
  return { selected, trialsOf: (name) => options.trials ?? failed?.get(name) ?? 1 };
}

/**
 * Trials that ran before on what shapes a trial now, kept within reuseDays, stand in for new ones.
 * --failed asks for new evidence on what failed: the trials that failed are never its answer.
 */
async function planReuse(args: {
  context: Context;
  workspace: CaseWorkspace;
  info: DatasetInfo;
  cases: readonly CaseInfo[];
  selected: readonly CaseInfo[];
  trialsOf: (name: string) => number;
  columns: readonly Column[];
  codeFolders: readonly CodeFolder[];
  graders: readonly LabGrader[];
  facts: FactsReader;
  tmp: string;
  now: () => Date;
  built: ReadonlyMap<string, BuiltCase>;
}): Promise<Reuse> {
  const { options } = args.context;
  const { workspace, info, columns, codeFolders } = args;
  const days = options.fresh || options.failed ? 0 : workspace.reuseDays;
  const keyOf = (n: number, input: string) => {
    const { folder, params } = columns[n]!;
    const { version, settings, folder: setup } = codeFolders[folder]!;
    return reuseKey({ version, params, input, settings, awf: setup.version });
  };
  const stored =
    days > 0
      ? reusableTrials(workspace.store, info.name, args.now(), days)
      : new Map<string, StoredTrial[]>();
  const slots: Reuse["slots"] = new Map();
  // One workflow run stands for one trial of one column: two columns that shape trials alike,
  // such as a clone at the same commit, each get trials of their own, or the pair is no check.
  const taken = new Set<string>();
  for (const c of args.selected) {
    for (const n of columns.keys()) {
      const found = (stored.get(keyOf(n, args.built.get(c.name)!.input)) ?? []).filter(
        (t) => t.record.case === c.name && !taken.has(t.record.trialId!),
      );
      const chosen = found.slice(0, args.trialsOf(c.name));
      for (const t of chosen) taken.add(t.record.trialId!);
      if (chosen.length > 0) slots.set(slotOf(c.name, n), { column: n, trials: chosen });
    }
  }
  const reused = [...slots.values()].flatMap((s) => s.trials);
  const regrade =
    reused.length > 0
      ? await regradePlan({
          trials: reused,
          store: workspace.store,
          info,
          cases: args.cases,
          graders: args.graders,
          facts: args.facts,
          tmp: args.tmp,
        })
      : undefined;
  return {
    slots,
    count: reused.length,
    keyOf,
    ...(regrade && regrade.items.length > 0 ? { regrade } : {}),
  };
}

/** The plan a run asks about: its cases and trials, code, parameters, reuse and estimate; as JSON too. */
function planText(args: {
  workspace: CaseWorkspace;
  info: DatasetInfo;
  selected: readonly CaseInfo[];
  trialsOf: (name: string) => number;
  codeFolders: readonly CodeFolder[];
  paramPlan: ParamPlan;
  columns: readonly Column[];
  reuse: Reuse;
  budget?: number;
}): { text: string; json: LabPlan } {
  const { info, selected, trialsOf, columns, reuse } = args;
  const total = selected.reduce((n, c) => n + trialsOf(c.name), 0);
  const counts = new Set(selected.map((c) => trialsOf(c.name)));
  const regrade = reuse.regrade;
  const atOnce = args.workspace.concurrency;
  const toRun = total * columns.length - reuse.count;
  const estimated = columnsEstimate(args);
  const text = [
    `${info.name} · ${plural(selected.length, "case")} · ${counts.size === 1 ? `${plural([...counts][0]!, "trial")} each` : plural(total, "trial")}`,
    ...args.codeFolders.map(
      (c, i) =>
        `${i === 0 ? "code" : c.folder.root === args.codeFolders[0]!.folder.root ? "the same code again" : `against ${i}`}: ${describeFolder({ path: i === 0 && c.folder.root === args.workspace.root ? undefined : c.folder.root, ...c.state })} · version ${c.version} · agentswf ${c.folder.version}`,
    ),
    ...paramLines(args.paramPlan, columns),
    ...(reuse.count > 0
      ? [
          `reuses ${reuse.count} of ${plural(total * columns.length, "trial")}: the same version, settings and cases; --fresh runs new ones`,
        ]
      : []),
    ...(regrade
      ? [
          `grades ${plural(regrade.items.length, "reused trial")} again, a key or grader changed${regrade.estimate !== undefined ? `: est. ${usd(regrade.estimate)}${regrade.upTo !== undefined && regrade.upTo > regrade.estimate ? `, up to ${usd(regrade.upTo)}` : ""}` : ""}`,
        ]
      : []),
    ...(atOnce > 1 ? [`runs up to ${plural(atOnce, "trial")} at once`] : []),
    ...estimated.lines,
  ].join("\n");
  const json: LabPlan = {
    kind: PLAN_KIND,
    command: "run",
    dataset: info.name,
    cases: selected.map((c) => ({ case: c.name, trials: trialsOf(c.name) })),
    columns: columns.length,
    trials: toRun,
    reused: reuse.count,
    ...(regrade ? { grades: Object.fromEntries(regrade.counts) } : {}),
    ...(toRun === 0 ? { nothing: "every trial reused: nothing to run" } : {}),
    ...(estimated.json ? { estimate: estimated.json } : {}),
    ...(estimated.unestimated.length > 0 ? { unestimated: estimated.unestimated } : {}),
    ...(args.budget !== undefined ? { budget: args.budget } : {}),
    concurrency: atOnce,
  };
  return { text, json };
}

/**
 * The plan's estimate, column by column: each from the earlier trials under its parameters and
 * version, since a column of another model may cost many times the reference's. A column with
 * none is named, never priced as another's.
 */
function columnsEstimate(args: {
  workspace: CaseWorkspace;
  info: DatasetInfo;
  selected: readonly CaseInfo[];
  trialsOf: (name: string) => number;
  codeFolders: readonly CodeFolder[];
  columns: readonly Column[];
  reuse: Reuse;
}): { lines: string[]; json?: LabPlan["estimate"]; unestimated: string[] } {
  const { workspace, info, selected, trialsOf, codeFolders, columns, reuse } = args;
  const atOnce = workspace.concurrency;
  const names = selected.map((c) => c.name);
  const toRunIn = (n: number) =>
    selected.reduce(
      (sum, c) =>
        sum +
        Math.max(0, trialsOf(c.name) - (reuse.slots.get(slotOf(c.name, n))?.trials.length ?? 0)),
      0,
    );
  const total = columns.reduce((sum, _, n) => sum + toRunIn(n), 0);
  if (total === 0) return { lines: ["every trial reused: nothing to run"], unestimated: [] };
  const labelled = { columns, folders: codeFolders.map((c) => ({ path: c.folder.root })) };
  const each = columns.map((column, n) => ({
    label: columnLabel(labelled as unknown as RunRecord, n),
    count: toRunIn(n),
    earlier: earlierTrials(workspace.store, info.name, names, {
      params: column.params,
      version: codeFolders[column.folder]!.version,
    }),
  }));
  const asked = each.filter((c) => c.count > 0);
  const priced = asked.filter((c) => c.earlier);
  const missing = asked.filter((c) => !c.earlier);
  if (columns.length === 1) {
    const [only] = asked;
    const params = Object.entries(columns[0]!.params).map(([name, value]) => `${name}=${value}`);
    const under = `version ${versionKey(codeFolders[0]!.version)}${params.length > 0 ? `, ${params.join(" ")}` : ""}`;
    return {
      lines: [
        only!.earlier
          ? estimateText(only!.earlier, only!.count, atOnce)
          : `no estimate yet: no earlier trials of these cases under ${under}`,
      ],
      ...(only!.earlier ? { json: estimateOf(only!.earlier, only!.count, atOnce) } : {}),
      unestimated: [],
    };
  }
  const parts = priced.map((c) => estimateOf(c.earlier, c.count, atOnce)!);
  const json =
    parts.length > 0
      ? {
          ms: parts.reduce((sum, p) => sum + (p.ms ?? 0), 0),
          ...(parts.some((p) => p.usd !== undefined)
            ? { usd: parts.reduce((sum, p) => sum + (p.usd ?? 0), 0) }
            : {}),
        }
      : undefined;
  const grading = priced.reduce((sum, c) => sum + c.earlier!.grading * c.count, 0);
  const workflowUnpriced = priced.some((c) => c.earlier!.usd === undefined);
  const price =
    json?.usd === undefined
      ? ""
      : `, est. ${usd(json.usd)}${grading > 0 ? `, grading ${usd(grading)} of it` : ""}${workflowUnpriced ? `, the workflow partly unpriced` : ""}`;
  const lines = [
    ...(json
      ? [
          `from earlier trials: about ${seconds(json.ms)}${price}${missing.length > 0 ? `, for ${priced.map((c) => c.label).join(", ")} alone` : ""}`,
        ]
      : []),
    ...missing.map((c) => `no estimate for ${c.label}: no earlier trials under it`),
  ];
  return { lines, ...(json ? { json } : {}), unestimated: missing.map((c) => c.label) };
}

/**
 * The run's trials: the reused ones put in place and graded again where a key or grader changed,
 * then trial t of every case, then t + 1; under a loop's `stop`, a case's every trial first. Up to
 * the dataset's `concurrency` run at once, started in that order. Stops starting trials once their
 * estimates reach `--budget`, once trials of two cases in a row failed a precondition, or at the
 * first trial whose run never entered a stage its case named.
 */
async function runPasses(args: {
  context: Context;
  lab: TrialLab;
  record: RunRecord;
  selected: readonly CaseInfo[];
  trialsOf: (name: string) => number;
  codeFolders: readonly CodeFolder[];
  reuse: Reuse;
  built: ReadonlyMap<string, BuiltCase>;
  bars: ReadonlyMap<string, CaseBar>;
  given: RunGiven;
}): Promise<RunRecord> {
  const { context, lab, selected, trialsOf, codeFolders, reuse, built, bars, given } = args;
  const { budget } = context.options;
  const { store } = lab.workspace;
  let record = args.record;
  const { columns } = record;
  let estimated = 0;
  const over = () => budget !== undefined && estimated >= budget;
  const counted = (done: TrialDone) => {
    estimated += trialSpend(
      { record: done.record, scores: done.score ? [done.score] : [] },
      record,
    );
  };
  const shown = (done: TrialDone) =>
    progress(context.stderr, record, done, bars.get(done.record.case)?.deciders);
  const trialIn = (n: number, info: CaseInfo, trial: number) => {
    const column = columns[n]!;
    const code = codeFolders[column.folder]!;
    return runTrial(lab, code.folder, info, built.get(info.name)!, n, trial, {
      targetScript: code.targetScript,
      params: column.params,
      version: code.version,
      settings: code.settings,
      reuseOf: (input) => reuse.keyOf(n, input),
    });
  };
  for (const { column, trials } of reuse.slots.values()) {
    for (const [i, from] of trials.entries()) reuseTrial(store, record.id, from, column, i + 1);
  }
  if (reuse.regrade) {
    const done = await gradeReused(context, lab, reuse.regrade);
    estimated += done.estimate;
    if (done.stopped) record = { ...record, stopped: "budget" };
  }
  const passes: { cases: CaseInfo[]; trial: number }[] = [];
  if (given.stop) {
    for (const c of selected) {
      for (let trial = 1; trial <= trialsOf(c.name); trial++) passes.push({ cases: [c], trial });
    }
  } else {
    const most = Math.max(...selected.map((c) => trialsOf(c.name)));
    for (let trial = 1; trial <= most; trial++) {
      passes.push({ cases: selected.filter((c) => trialsOf(c.name) >= trial), trial });
    }
  }
  const reusedIn = (name: string, n: number) =>
    reuse.slots.get(slotOf(name, n))?.trials.length ?? 0;
  type Unit = { info: CaseInfo; n: number; trial: number; pass: number; retry?: true };
  const units: Unit[] = [];
  for (const [pass, { cases: inPass, trial }] of passes.entries()) {
    for (const info of inPass) {
      for (const n of columns.keys()) {
        if (trial > reusedIn(info.name, n)) units.push({ info, n, trial, pass });
      }
    }
  }
  // Per case, its trials not yet done, a try again included: a case is whole at none.
  const left = new Map<string, number>();
  for (const u of units) left.set(u.info.name, (left.get(u.info.name) ?? 0) + 1);
  // A provider's failure is tried once more, after the rest of its pass has started.
  const again: Unit[] = [];
  let next = 0;
  const take = (): Unit | undefined => {
    const waiting = again[0];
    if (waiting && (next >= units.length || units[next]!.pass > waiting.pass)) {
      return again.shift();
    }
    return next < units.length ? units[next++] : undefined;
  };
  const hasNext = () => again.length > 0 || next < units.length;
  // Under a loop's `stop`, cases are checked whole in their order: the comparison may stop the rest.
  let checked = 0;
  const checkWhole = async () => {
    while (
      given.stop &&
      !record.stopped &&
      checked < selected.length &&
      (left.get(selected[checked]!.name) ?? 0) === 0
    ) {
      checked++;
      const stop = await given.stop(record, readTrials(store, record.id));
      // A trial that ended meanwhile may have stopped the run first: its reason stands.
      if (stop && !record.stopped) record = { ...record, stopped: "compare" };
    }
  };
  let checks = checkWhole();
  // The cases of the precondition failures in a row, in the order trials end: two cases say the
  // environment isn't ready; one case's own trials say only that case isn't.
  const unready = new Set<string>();
  const play = async (unit: Unit) => {
    const done = await trialIn(unit.n, unit.info, unit.trial);
    counted(done);
    const name = unit.info.name;
    if (failedPrecondition(done.record)) unready.add(name);
    else unready.clear();
    if (unready.size >= 2 && !record.stopped) record = { ...record, stopped: "precondition" };
    // A stage a case named and the run never entered is nearly always misspelt: every case would.
    if (done.record.errored?.code === "stage-not-entered" && !record.stopped) {
      record = { ...record, stopped: "stage" };
    }
    if (unit.retry) {
      const retried = { ...done.record, retried: true };
      writeTrial(done.dir, retried);
      shown({ ...done, record: retried });
    } else {
      if (done.record.errored?.by === "provider") {
        again.push({ ...unit, retry: true });
        left.set(name, left.get(name)! + 1);
      }
      shown(done);
    }
    left.set(name, left.get(name)! - 1);
    checks = checks.then(checkWhole);
    await checks;
  };
  const atOnce = lab.workspace.concurrency;
  const running = new Set<Promise<void>>();
  let failure: { error: unknown } | undefined;
  await checks;
  for (;;) {
    // Stops starting trials once their estimates reach --budget; the ones running finish.
    while (!failure && !record.stopped && running.size < atOnce && hasNext()) {
      if (over()) {
        record = { ...record, stopped: "budget" };
        break;
      }
      const playing: Promise<void> = play(take()!)
        .catch((error) => {
          failure ??= { error };
        })
        .finally(() => running.delete(playing));
      running.add(playing);
    }
    if (running.size === 0) break;
    await Promise.race(running);
  }
  if (failure) throw failure.error;
  return record;
}

/**
 * Grades the trials a run reused where a key or grader changed since they were graded, as `score`
 * would, with no question: the run's plan asked. The plan's trials are read as this run's.
 */
async function gradeReused(
  context: Context,
  lab: Pick<TrialLab, "workspace" | "run" | "tmp" | "now">,
  planned: ScorePlan,
): Promise<ScoreDone> {
  const { budget } = context.options;
  const { store } = lab.workspace;
  const { run } = lab;
  const here = new Map(
    readTrials(store, run)
      .filter((t) => t.record.reused)
      .map((t) => [t.dir, t]),
  );
  const plan = {
    ...planned,
    items: planned.items.map((item) => ({
      ...item,
      trial: here.get(item.trial.dir) ?? item.trial,
    })),
  };
  return runScore({
    plan,
    tmp: lab.tmp,
    run,
    store,
    env: envOf(context),
    ...(budget !== undefined ? { budget } : {}),
    atOnce: lab.workspace.concurrency,
    now: lab.now,
    progress: context.stderr,
  });
}

/** Earlier trials of some cases, each a median: its time, its cost, and its grading's cost. */
export type Earlier = { ms: number; usd?: number; grading: number };

/**
 * Earlier trials of these cases: their median time and cost, each with the grading it was given as
 * its run ran, since a judge can cost far more than the workflow it judges.
 */
export function earlierTrials(
  store: string,
  dataset: string,
  names: readonly string[],
  /** A column's parameters and version: only trials under both. */
  under?: { params: Params; version: string },
): Earlier | undefined {
  const ms: number[] = [];
  const cost: number[] = [];
  const grading: number[] = [];
  const same = (params: Params) =>
    under !== undefined &&
    Object.keys(params).length === Object.keys(under.params).length &&
    Object.entries(under.params).every(([name, value]) => params[name] === value);
  for (const { run, trials } of readableRuns(store, { dataset })) {
    const span = runSpan(store, run);
    for (const { record: trial, scores } of trials) {
      if (!names.includes(trial.case) || !trial.trialId || trial.reused) continue;
      if (
        under &&
        (!same(trial.params) || versionKey(trial.version) !== versionKey(under.version))
      ) {
        continue;
      }
      if (trialOutcome(trial, scores).outcome === "errored") continue;
      const graded = scoresInRun(scores, span);
      ms.push(trial.ms + graded.flatMap((s) => s.entries).reduce((sum, e) => sum + (e.ms ?? 0), 0));
      if (trial.estimate !== undefined) cost.push(trial.estimate);
      grading.push(gradingSpend(graded));
    }
  }
  const time = median(ms);
  if (time === undefined) return undefined;
  const each = median(cost);
  return { ms: time, ...(each !== undefined ? { usd: each } : {}), grading: median(grading) ?? 0 };
}

/** `count` trials at `earlier`'s medians, `atOnce` sharing the time. */
export function estimateOf(
  earlier: Earlier | undefined,
  count: number,
  atOnce: number,
): LabPlan["estimate"] | undefined {
  if (!earlier) return undefined;
  const priced =
    earlier.usd !== undefined || earlier.grading > 0
      ? { usd: ((earlier.usd ?? 0) + earlier.grading) * count }
      : {};
  return { ms: earlier.ms * Math.ceil(count / atOnce), ...priced };
}

/** The plan's estimate line. */
export function estimateText(
  earlier: Earlier | undefined,
  count: number,
  atOnce: number,
  about = "about ",
): string {
  if (!earlier) return "no estimate yet: no earlier trials of these cases";
  const { usd: each, grading: grades } = earlier;
  const price =
    each === undefined
      ? grades > 0
        ? `, grading est. ${usd(grades * count)}, the workflow unpriced`
        : ""
      : `, est. ${usd((each + grades) * count)}${grades > 0 ? `, grading ${usd(grades * count)} of it` : ""}`;
  return `from earlier trials: ${about}${seconds(earlier.ms * Math.ceil(count / atOnce))}${price}`;
}

/**
 * The plan's lines for parameters: those every column shares, `target.ts`'s defaults included, as
 * the report prints them; and what varies.
 */
function paramLines(plan: ParamPlan, columns: readonly Column[]): string[] {
  const fixed = Object.entries(columns[0]!.params)
    .filter(([name, value]) => columns.every((c) => c.params[name] === value))
    .map(([name, value]) => `${name}=${value}`);
  return [
    ...(fixed.length > 0 ? [`params: ${fixed.join(" ")}`] : []),
    ...(plan.varied.length > 0
      ? [
          `vary: ${plan.varied.map(([name, values]) => `${name}=${values.join(",")}`).join(" ")} · ${plural(columns.length, "column")}, the first value of each the reference`,
        ]
      : []),
  ];
}

/**
 * A folder `--against` names: another checkout of the project, holding the dataset at the same
 * path as yours. Only its `target.ts`, its code and its `awf` are used; its cases, keys and grading
 * are never read. Its `target.ts` gives its version, sandbox and limits, `--limit` over them.
 * Checked as your checkout is before the first trial.
 */
async function againstFolder(
  context: Context,
  workspace: CaseWorkspace,
  info: DatasetInfo,
  given: string,
  taken: readonly CodeFolder[],
  limits: Limits,
  /** A loop's id of the code and its settings, in place of what its `target.ts` declares. */
  loop?: { version: string; settings: ResolvedSettings },
): Promise<CodeFolder> {
  const at = resolve(context.cwd, given);
  if (!existsSync(at)) throw new Refusal(`--against ${given}: no such folder`);
  const dir = realpathSync(at);
  const top = workspace.repository ?? workspace.root;
  const evalDir = join(dir, relative(top, info.evalDir));
  const evals = join(dir, relative(top, workspace.evals));
  if (!existsSync(join(evalDir, TARGET_FILE))) {
    throw new Refusal(
      `--against ${given}: no ${relative(top, join(info.evalDir, TARGET_FILE))} there; it names another checkout of this project, holding the eval folder at the same path`,
    );
  }
  if (dir === workspace.root || dir === workspace.repository) {
    throw new Refusal(`--against ${given}: that is your checkout`);
  }
  const root = codeFolderOf(dirname(evals));
  // Its own install, never one above it: a worktree inside another checkout would run that one.
  if (!inside(dir, root) || !existsSync(join(root, "node_modules", "agentswf"))) {
    throw new Refusal(
      `--against ${given}: no agentswf installed in it; run bun install there (its code runs on its own install)`,
    );
  }
  if (taken.some((c) => c.folder.root === root)) {
    throw new Refusal(`--against ${given}: ${root} is named twice`);
  }
  let targetScript: string;
  try {
    targetScript = checkTargetScript(evalDir);
  } catch (error) {
    throw new Refusal(`--against ${given}: ${(error as Error).message}`);
  }
  const shaped = loop ?? againstTarget(context, root, targetScript, given, taken, limits);
  const folder = await (context.environment.inspect ?? inspectFolder)(root, targetScript);
  return { folder, targetScript, ...shaped, state: gitState(root) };
}

/**
 * The version, sandbox and limits an `--against` folder's `target.ts` declares, read in that
 * folder. Its version must differ from every other column's in its major, minor or pre-release
 * tag: the lab never looks at the code, so the same version would share the other's kept trials.
 */
function againstTarget(
  context: Context,
  root: string,
  targetScript: string,
  given: string,
  taken: readonly CodeFolder[],
  limits: Limits,
): { version: string; settings: ResolvedSettings } {
  let target: TargetFile;
  try {
    const described = describeFiles(
      { target: targetScript },
      { root, env: envOf(context), tmp: tmpOf(context) },
    );
    target = checkTargetFile(targetScript, described.target);
  } catch (error) {
    throw new Refusal(`--against ${given}: ${(error as Error).message}`);
  }
  const { version } = target;
  const same = taken.find((c) => versionKey(c.version) === versionKey(version));
  if (same) {
    throw new Refusal(
      `--against ${given}: both columns are version ${versionKey(version)}, so they would share each other's kept trials: bump it in the one you changed`,
    );
  }
  return { version, settings: resolveSettings(target, limits) };
}

function progress(
  stderr: (text: string) => void,
  run: RunRecord,
  done: TrialDone,
  deciders: ReadonlySet<string> | undefined,
): void {
  const view = trialOutcome(done.record, done.score ? [done.score] : [], deciders);
  stderr(
    `  ${done.record.case} ${done.record.trial}${done.record.column > 0 ? ` (${columnLabel(run, done.record.column)})` : ""}: ${view.outcome}${done.record.retried ? " (tried again)" : ""} · ${seconds(done.record.ms)}`,
  );
}
