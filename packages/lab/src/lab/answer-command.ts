import {
  type Errored,
  type Outcome,
  type Params,
  RUN_KIND,
  type RunRecord,
} from "../format/records";
import { withDeclared } from "./columns";
import {
  type Context,
  checkoutFolder,
  confirmPlan,
  datasetFacts,
  datasetGraders,
  externalsOf,
  loadDataset,
  tagged,
  tmpOf,
  withLock,
  workspaceOf,
} from "./command-context";
import { clearStale } from "./folders";
import { gitState } from "./git";
import { checkTrialScript } from "./inspect";
import { trialOutcome, whyNot } from "./outcome";
import { Refusal } from "./refusal";
import { runReport } from "./run-report";
import { barsOf } from "./runs";
import { claimRun, clearStaleTrialFiles, readTrials, type StoredTrial, writeRun } from "./store";
import { plural } from "./text";
import { runTrial, type TrialLab } from "./trial";
import { isBroken } from "./verdict";

// `run --answer`: each case's known answer, `key/answer/`, applied by `setup`'s `answer` in place
// of the workflow, then read by `facts` and graded by the free graders. One that doesn't pass is the
// case's to fix, before a round spends anything on it.

/** One case's known answer, as checked. */
export type AnswerCheck = {
  case: string;
  outcome: Outcome;
  errored?: Pick<Errored, "by">;
  line: string;
};

export type AnswersDone = {
  /** As `run` exits, so `report {run}` agrees; 3 when no case picked has a known answer. */
  exit: number;
  id?: string;
  checks: AnswerCheck[];
  /** The cases that failed, errored by the dataset or grading, or leaked on their known answer. */
  failing: string[];
  /** Each case's line, then how many had no known answer. */
  lines: string[];
  /** Under `--json`, the run's report as `report --json` gives it. */
  json?: unknown;
};

/**
 * The known answers of the cases picked (`--cases`, `--tags`, or a loop's), one trial each, on
 * your checkout, under the dataset's `concurrency`. Graded by `expect` and the code graders only:
 * no agent runs, so no budget is asked.
 */
export async function runAnswers(
  context: Context,
  given: { cases?: readonly string[] } = {},
): Promise<AnswersDone> {
  const { options, environment, stderr } = context;
  const workspace = workspaceOf(context);
  const { info, cases } = loadDataset(context, workspace, options.dataset, "all");
  const names = given.cases ?? options.cases;
  for (const name of names ?? []) {
    if (!cases.some((c) => c.name === name)) {
      throw new Refusal(
        `no case ${name} in ${info.name}; known: ${cases.map((c) => c.name).join(", ")}`,
      );
    }
  }
  let selected = names ? cases.filter((c) => names.includes(c.name)) : cases;
  if (options.tags && !given.cases) {
    selected = selected.filter((c) => tagged(c, options.tags!));
    if (selected.length === 0) {
      throw new Refusal(`no case in ${info.name} has tag ${options.tags.join(" or ")}`);
    }
  }
  const answered = selected.filter((c) => c.answer);
  const without = selected.length - answered.length;
  const withoutLine =
    without > 0
      ? [`${plural(without, "case")} ${without === 1 ? "has" : "have"} no known answer`]
      : [];
  if (answered.length === 0) {
    return { exit: 3, checks: [], failing: [], lines: withoutLine };
  }
  const [params] = withDeclared(info, [{}]) as [Params];
  const now = environment.now ?? (() => new Date());
  const trialScript = checkTrialScript(info.evalDir);
  const folderOf = checkoutFolder(context, workspace, () => trialScript);
  // The free graders: no judge, no grader workflow.
  const graders = (await datasetGraders(context, workspace, info, folderOf, now)).filter(
    (g) => !g.costly && !g.onDemand,
  );
  const bars = barsOf(info, answered, graders);
  const atOnce = workspace.concurrency;
  const plan = [
    `${info.name} · ${plural(answered.length, "known answer")} · this checkout, no agents`,
    ...(atOnce > 1 ? [`runs up to ${plural(atOnce, "trial")} at once`] : []),
  ].join("\n");
  if (options.dryRun) {
    context.stdout(plan);
    return { exit: 0, checks: [], failing: [], lines: [] };
  }
  if (!(await confirmPlan(context, plan))) {
    stderr("declined; nothing run");
    return { exit: 2, checks: [], failing: [], lines: [] };
  }
  const folder = await folderOf();
  const tmp = tmpOf(context);
  const ran = await withLock(workspace, async () => {
    const id = claimRun(workspace.store, now());
    let record: RunRecord = {
      kind: RUN_KIND,
      id,
      dataset: info.name,
      folders: [{ path: folder.root, ...gitState(workspace.root), version: info.trial.version }],
      columns: [{ folder: 0, params }],
      asked: answered.map((c) => ({ case: c.name, trials: 1 })),
      started: now().toISOString(),
      answer: true,
    };
    writeRun(workspace.store, record);
    // An answer run is a check, kept in the store alone: never mirrored into the records.
    clearStale(tmp);
    clearStaleTrialFiles(workspace.labHome);
    const { runner, logs, estimate } = externalsOf(environment);
    const lab: TrialLab = {
      workspace,
      dataset: info,
      trialScript,
      run: id,
      runner,
      logs,
      ...(estimate ? { estimate } : {}),
      tmp,
      env: environment.env ?? process.env,
      graders,
      facts: datasetFacts(context, workspace, info),
      now,
      answers: true,
    };
    const queue = [...answered];
    const play = async (): Promise<void> => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        await runTrial(lab, folder, next, 0, 1, trialScript, params);
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(atOnce, answered.length) }, play));
    } catch (error) {
      record = { ...record, broke: (error as Error).message, finished: now().toISOString() };
      writeRun(workspace.store, record);
      stderr(`awf-lab: the lab broke during run ${id}: ${(error as Error).message}`);
      return { id, broke: true as const };
    }
    record = { ...record, finished: now().toISOString() };
    writeRun(workspace.store, record);
    return { id, record };
  });
  if ("broke" in ran) return { exit: 4, id: ran.id, checks: [], failing: [], lines: [] };
  const trials = readTrials(workspace.store, ran.id);
  const checks = answered.map((c): AnswerCheck => {
    const trial = trials.find((t) => t.record.case === c.name)!;
    const deciders = bars.get(c.name)?.deciders;
    const view = trialOutcome(trial.record, trial.scores, deciders);
    return {
      case: c.name,
      outcome: view.outcome,
      ...(view.errored ? { errored: view.errored } : {}),
      line: `${c.name}: ${answerLine(trial, view, deciders)}`,
    };
  });
  const failing = checks
    .filter((c) => c.outcome === "failed" || isBroken(c.outcome, c.errored))
    .map((c) => c.case);
  // Run's own exit table, so `report {run}` says the same of it.
  const report = await runReport(context, workspace, {
    info,
    run: ran.record,
    trials,
    bars,
    graders,
    criteria: 0,
  });
  return {
    exit: report.exit,
    id: ran.id,
    checks,
    failing,
    lines: [...checks.map((c) => c.line), ...withoutLine],
    ...(options.json ? { json: report.json(report.exit) } : {}),
  };
}

/** How a case's known answer did, in words: the case's to fix when it fails. */
function answerLine(
  trial: StoredTrial,
  view: ReturnType<typeof trialOutcome>,
  deciders: ReadonlySet<string> | undefined,
): string {
  const { record } = trial;
  switch (view.outcome) {
    case "passed":
      return "the known answer passes";
    case "failed":
      return `the known answer fails: ${whyNot(trial, deciders)}: the case's to fix`;
    case "errored": {
      const errored = record.errored;
      return errored
        ? `the known answer errored in ${errored.phase}${errored.code ? ` (${errored.code})` : ""}: ${errored.reason}`
        : `the known answer errored by ${view.errored?.by}: ${view.errored?.reason}`;
    }
    case "leaked":
      return "the known answer leaked: the key turned up where it ran";
    default:
      return `the known answer is ${view.outcome}`;
  }
}

/** `run --answer`, printed: each case's line, or the report as JSON. */
export async function answerCommand(context: Context): Promise<number> {
  const done = await runAnswers(context);
  if (done.json !== undefined) {
    context.stdout(JSON.stringify(done.json, null, 2));
  } else if (done.lines.length > 0) context.stdout(done.lines.join("\n"));
  return done.exit;
}
