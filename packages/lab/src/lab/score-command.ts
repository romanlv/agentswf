import { type LabPlan, PLAN_KIND } from "../format/output";
import {
  budgetExit,
  type Context,
  checkoutFolder,
  chooseRun,
  confirmPlan,
  datasetFacts,
  datasetGraders,
  envOf,
  loadDataset,
  printPlan,
  tagged,
  tmpOf,
  withLock,
  workspaceOf,
} from "./command-context";
import { clearStale } from "./folders";
import type { LabGrader } from "./grading";
import { checkTargetScript } from "./inspect";
import { writeRecords } from "./record-copies";
import { Refusal } from "./refusal";
import { runReport } from "./run-report";
import { barsOf, criteriaCount } from "./runs";
import { describePlan, regradePlan, runScore, type ScoreDone } from "./score";
import { readTrials } from "./store";
import { usd } from "./text";

/**
 * Grades a kept run again, without running a trial: never `target.ts` or the workflow. `facts`
 * reads each trial record again.
 * Graders in `grading.ts`'s order, each skipped again while one before it still fails the trial.
 * `--grader` names one alone, a `manual` one included.
 */
export async function score(context: Context, names: readonly string[]): Promise<number> {
  const { options, environment, stderr } = context;
  const workspace = workspaceOf(context);
  const run = chooseRun(workspace, names, "score");
  const { info, cases } = loadDataset(context, workspace, run.dataset, "all");
  const now = environment.now ?? (() => new Date());
  const graders = await datasetGraders(
    context,
    workspace,
    info,
    checkoutFolder(context, workspace, () => checkTargetScript(info.evalDir)),
    now,
  );
  let chosen: LabGrader[];
  if (options.grader) {
    const one = graders.find((g) => g.name === options.grader);
    if (!one) {
      throw new Refusal(
        `no grader ${options.grader} in ${info.name}; its graders: ${graders.map((g) => g.name).join(", ") || "none"}`,
      );
    }
    chosen = [one];
  } else chosen = graders.filter((g) => !g.manual);
  const tmp = tmpOf(context);
  const trials = readTrials(workspace.store, run.id);
  const byCase = new Map(cases.map((c) => [c.name, c]));
  const ran = run.asked.map((a) => a.case);
  for (const name of options.cases ?? []) {
    if (!ran.includes(name)) {
      throw new Refusal(`run ${run.id} ran no case ${name}; its cases: ${ran.join(", ")}`);
    }
  }
  // --cases and --tags pick within the run, and together the cases that match both.
  const picked = trials.filter((t) => {
    if (options.cases && !options.cases.includes(t.record.case)) return false;
    if (!options.tags) return true;
    const info = byCase.get(t.record.case);
    return info !== undefined && tagged(info, options.tags);
  });
  const plan = await regradePlan({
    trials: picked,
    store: workspace.store,
    info,
    cases,
    graders,
    facts: datasetFacts(context, workspace, info),
    tmp,
    only: {
      graders: chosen,
      expect: options.grader === undefined,
    },
  });
  const described = describePlan(plan, run.id);
  const perCase = new Map<string, number>();
  for (const item of plan.items) {
    perCase.set(item.trial.record.case, (perCase.get(item.trial.record.case) ?? 0) + 1);
  }
  const atOnce = workspace.concurrency;
  const planJson: LabPlan = {
    kind: PLAN_KIND,
    command: "score",
    dataset: info.name,
    labRun: run.id,
    cases: [...perCase].map(([name, n]) => ({ case: name, trials: n })),
    columns: run.columns.length,
    trials: plan.items.length,
    grades: Object.fromEntries(plan.counts),
    maybe: Object.fromEntries(plan.maybe),
    unpriced: plan.unpriced,
    ...(plan.estimate !== undefined
      ? {
          estimate: {
            usd: plan.estimate,
            ...(plan.upTo !== undefined ? { upTo: plan.upTo } : {}),
          },
        }
      : {}),
    ...(options.budget !== undefined ? { budget: options.budget } : {}),
    concurrency: atOnce,
  };
  if (options.dryRun) {
    if (options.json) {
      printPlan(context, {
        ...planJson,
        ...(plan.items.length === 0 ? { nothing: "every grade is current" } : {}),
      });
    } else context.stdout(described);
    return 0;
  }
  const reported = () =>
    runReport(context, workspace, {
      info,
      run,
      trials: readTrials(workspace.store, run.id),
      bars: barsOf(info, cases, graders),
      graders,
      criteria: criteriaCount(
        cases,
        run.asked.map((a) => a.case),
      ),
    });
  // With nothing to grade, the report would only say again what the run's already did; its exit
  // code stands.
  if (plan.items.length === 0) {
    const { exit } = await reported();
    if (options.json) printPlan(context, { ...planJson, nothing: "every grade is current" });
    else context.stdout(described);
    return exit;
  }
  if (!(await confirmPlan(context, described, "grade them?"))) {
    stderr("declined; nothing graded");
    return 2;
  }
  const done: ScoreDone = await withLock(context, workspace, async () => {
    try {
      clearStale(tmp);
      return await runScore({
        plan,
        tmp,
        run: run.id,
        store: workspace.store,
        env: envOf(context),
        ...(options.budget !== undefined ? { budget: options.budget } : {}),
        atOnce,
        now,
        progress: stderr,
      });
    } finally {
      if (info.records) writeRecords(workspace.store, info.records, run.id);
    }
  });
  const rendered = await reported();
  const exit = budgetExit(done.stopped, rendered.exit);
  if (options.json) {
    const scored = {
      graded: Object.fromEntries(done.graded),
      errored: Object.fromEntries(done.errored),
      estimate: done.estimate,
      stopped: done.stopped,
    };
    context.stdout(JSON.stringify(rendered.json(exit, scored), null, 2));
    return exit;
  }
  const counted = (map: Map<string, number>) =>
    [...map].map(([name, n]) => `${name} ×${n}`).join(", ");
  const lines = [
    [
      `graded again: ${counted(done.graded) || "nothing"}`,
      ...(done.errored.size > 0 ? [`errored: ${counted(done.errored)}`] : []),
      ...(done.estimate > 0 ? [`est. ${usd(done.estimate)}`] : []),
      ...(done.stopped
        ? [`stopped at the budget, ${usd(options.budget!)}: the rest is not graded`]
        : []),
    ].join(" · "),
    "",
  ];
  const text =
    done.stopped && rendered.exit === 0
      ? rendered.text.replace(/exit 0: .*$/, "exit 3: score stopped at its budget")
      : rendered.text;
  context.stdout([...lines, text].join("\n"));
  return exit;
}
