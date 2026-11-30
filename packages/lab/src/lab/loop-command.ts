import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { HypothesisSchema } from "../format/loop";
import {
  type LabPlan,
  LOOP_REPORT_KIND,
  type LoopReport,
  LoopReportSchema,
  PLAN_KIND,
} from "../format/output";
import { waitingOnAllowance } from "../shared/allowance";
import { checkSchema, describeProblems } from "../shared/validate";
import { boxSpec, heldOutOf, hiddenOf, writeBoxSpec } from "./box";
import { checkGoodRecords } from "./check-command";
import {
  type Context,
  countedGraders,
  envOf,
  externalsOf,
  loadDataset,
  type Options,
  printPlan,
  tmpOf,
  workspaceOf,
} from "./command-context";
import { roomOf } from "./compare";
import { type CaseInfo, comparingFile, type DatasetInfo, fileDigest } from "./dataset";
import { gitState } from "./git";
import { checkTargetScript, inspectFolder } from "./inspect";
import {
  bestSoFarOf,
  changedDefinition,
  codeOf,
  digestOf,
  keepRuns,
  type LoopDefinition,
  type LoopDeps,
  loopDirOf,
  loopEstimates,
  loopIdOf,
  newestLoop,
  readFinals,
  readLoop,
  readLoops,
  readSpread,
  readTries,
  runFinal,
  runLoop,
  spreadWarningOf,
  type TryRun,
} from "./loop";
import { patchOf } from "./loop-code";
import { readLoopRecords, writeLoopRecords } from "./loop-records";
import {
  factsOf,
  newestEntries,
  preconditionFailure,
  stageFailure,
  trialOutcome,
  trialSpend,
  whyNot,
} from "./outcome";
import { Refusal } from "./refusal";
import { differingCases } from "./report";
import { earlierTrials, estimateOf, estimateText, type RunGiven, run } from "./run-command";
import { columnDecisions } from "./run-report";
import { barsOf, type CaseBar, rowsOf } from "./runs";
import { awfRunsOf, newRunId, readRunRecord, readTrials, runSpan, type StoredTrial } from "./store";
import { plural, usd } from "./text";
import { afterMsOf } from "./trial-settings";
import {
  type CaseWorkspace,
  chooseLoop,
  type LoopRef,
  recordsFolders,
  recordsOf,
} from "./workspace";

export const PROPOSER = join(import.meta.dir, "../loop/propose.workflow.ts");

const LOOP_VERBS = ["run", "final", "patch"] as const;
type LoopVerb = (typeof LOOP_VERBS)[number];

/** `loop run {name}`, `loop final {name}` and `loop patch {name}`. */
export async function loopCommand(context: Context, names: readonly string[]): Promise<number> {
  const { options } = context;
  const [verb, name, ...extra] = names;
  if (!LOOP_VERBS.includes(verb as LoopVerb)) {
    throw new Refusal(
      `loop takes ${LOOP_VERBS.join(", ")}, then the loop's name${verb ? `, not ${verb}` : ""}: awf-lab loop run {name}`,
    );
  }
  if (!name) throw new Refusal(`loop ${verb} needs the loop's name: loop ${verb} {name}`);
  if (extra.length > 0) {
    throw new Refusal(
      `loop ${verb} takes one name; got ${names.length - 1} words: ${names.slice(1).join(" ")}`,
    );
  }
  const workspace = workspaceOf(context);
  const top = workspace.repository ?? workspace.root;
  // A loop run elsewhere, as its committed records have it, goes on here.
  for (const records of recordsFolders(workspace)) {
    readLoopRecords(workspace.store, records, name, top, workspace);
  }
  const recorded = (dir: string) => {
    const dataset = readLoop(dir)?.dataset;
    const records = dataset === undefined ? undefined : recordsOf(workspace, dataset);
    if (records) writeLoopRecords(dir, records);
  };
  // `final` and `patch` act on the newest loop of the name, which `--new` supersedes the one before.
  const newest = newestLoop(workspace.store, name);
  const none = () =>
    new Refusal(`no loop ${name} in ${workspace.store}: awf-lab loop run ${name} starts one`);
  if (verb === "patch") {
    if (!newest) throw none();
    const kept = bestSoFarOf(readTries(newest.dir));
    if (kept === 0) {
      context.stderr(`loop ${loopIdOf(newest.loop)} kept nothing: no patch`);
      return 1;
    }
    context.stdout(patchOf(codeOf(newest.dir, kept)));
    return 0;
  }
  // The cap is the person's answer, given up front: a loop runs unattended, so it never asks.
  if (options.budget === undefined && !options.dryRun) {
    throw new Refusal(
      `loop ${verb} runs trials at a cost and never asks: --budget {usd} caps this command's estimates`,
    );
  }
  const final = verb === "final";
  if (final && !newest) throw none();
  // `loop run` reads the entry once: a new loop records it, and a resume is refused one changed.
  const fromEntry = final ? undefined : definitionOf(chooseLoop(workspace, name));
  const resuming = final ? newest : options.new ? undefined : newest;
  if (fromEntry && resuming) {
    const changed = changedDefinition(resuming.loop, fromEntry.definition);
    if (changed.length > 0) {
      throw new Refusal(
        `loop ${name}'s entry changed since ${loopIdOf(resuming.loop)} started: ${changed.join("; ")}: put it back to go on, or loop run ${name} --new starts a new loop from the entry as it is now`,
      );
    }
  }
  const definition: LoopDefinition = resuming?.loop ?? fromEntry!.definition;
  const started = resuming
    ? resuming.loop.started
    : (context.environment.now ?? (() => new Date()))().toISOString();
  const dir = resuming?.dir ?? loopDirOf(workspace.store, loopIdOf({ name, started }));
  const { info, cases } = loadDataset(context, workspace, definition.dataset);
  const { cases: held } = loadDataset(context, workspace, info.name, true);
  if (info.target.sandbox?.by === "workflow") {
    throw new Refusal(
      `a loop runs code no person wrote: ${info.name}'s target.ts needs the lab's sandbox, sandbox.by "lab", the default`,
    );
  }
  if (!info.grading.compare) {
    throw new Refusal(
      `a loop keeps a try only when better: ${info.name} needs compare in grading.ts`,
    );
  }
  const bars = barsOf(info, [...cases, ...held], await countedGraders(context, workspace, info));
  // Every run of the loop is under its own parameters and trials.
  const scoped: Context = {
    ...context,
    options: { ...options, param: [...definition.params], trials: definition.trials },
  };
  const deps = loopDeps(scoped, {
    workspace,
    info,
    bars,
    top,
    dir,
    proposer: definition.proposer,
    heldOut: held.map((c) => c.dir),
    comparison: `grading.ts ${fileDigest(comparingFile(info)!).slice(0, 19)}`,
  });
  const reported = () => {
    if (options.json) context.stdout(JSON.stringify(loopReportJson(workspace, dir), null, 2));
  };

  if (final) {
    const loop = resuming!.loop;
    const kept = bestSoFarOf(readTries(dir));
    const plan: LoopPlan = {
      command: "loop final",
      dataset: info.name,
      loop: name,
      cases: loop.holdout,
      trials: loop.trials,
      columns: 2,
      lines: [
        `loop ${loopIdOf(loop)} final · ${info.name} · try ${kept} against the start on ${plural(loop.holdout.length, "held-out case")} · ${plural(loop.trials, "trial")} each`,
      ],
      newTrials: 2 * loop.holdout.length * loop.trials,
      workspace,
    };
    if (options.dryRun) {
      if (kept === 0) {
        const nothing = `loop ${loopIdOf(loop)} kept nothing: there is nothing to check`;
        if (options.json) printPlan(context, { ...planOf(context, plan).json, trials: 0, nothing });
        else context.stderr(nothing);
        return 1;
      }
      showPlan(context, plan);
      return 0;
    }
    if (kept > 0) context.stderr(planOf(context, plan).text);
    const outcome = await runFinal({ dir, budget: options.budget! }, deps).finally(() =>
      recorded(dir),
    );
    if (options.json) {
      context.stderr(outcome.why);
      reported();
    } else context.stdout(outcome.why);
    return outcome.exit;
  }
  const tuning = resuming
    ? cases.filter((c) => resuming.loop.tuning.includes(c.name))
    : tuningOf(name, info.name, cases, definition);
  const tries = options.tries ?? 1;
  const spreadFirst = definition.spread && !readSpread(dir) && readTries(dir).length === 0;
  const plan: LoopPlan = {
    command: "loop run",
    dataset: info.name,
    loop: name,
    cases: tuning.map((c) => c.name),
    trials: definition.trials,
    columns: 2,
    tries,
    spread: spreadFirst,
    lines: [
      `loop ${name} · ${info.name} · ${plural(tuning.length, "tuning case")} · ${plural(definition.trials, "trial")} each · up to ${tries} ${tries === 1 ? "try" : "tries"}${resuming ? `, going on with ${loopIdOf(resuming.loop)}` : ""}`,
      ...(spreadFirst ? ["first: the start twice on the tuning cases"] : []),
      "each try: the best version so far on the tuning cases, a proposal, then the try against it",
    ],
    // A try runs its own column anew, and the best version so far reuses what it ran; the spread, two.
    newTrials: tuning.length * definition.trials * (tries + (spreadFirst ? 2 : 0)),
    workspace,
  };
  if (options.dryRun) {
    showPlan(context, plan);
    return 0;
  }
  context.stderr(planOf(context, plan).text);
  const state = gitState(workspace.root);
  const outcome = await runLoop(
    {
      name,
      dir,
      top,
      workspace,
      tuning,
      holdout: held.map((c) => c.name),
      tries,
      budget: options.budget!,
      definition,
      briefFile: fromEntry!.brief,
      project: relative(top, workspace.project),
      from: { path: workspace.root, commit: state.commit, dirty: state.dirty },
      started,
    },
    deps,
  ).finally(() => recorded(dir));
  const warning = spreadWarningOf(dir);
  const said = `loop ${name}: ${outcome.why}${warning ? `\n${warning}` : ""}`;
  if (options.json) {
    context.stderr(said);
    reported();
  } else context.stdout(said);
  return outcome.exit;
}

/**
 * What a loop's entry says now, as its record would keep it, and its brief's file: refused when the
 * brief is missing.
 */
function definitionOf(entry: LoopRef): { definition: LoopDefinition; brief: string } {
  const brief = entry.brief.value;
  if (!existsSync(brief) || !statSync(brief).isFile()) {
    throw new Refusal(`${entry.brief.from}: loop ${entry.name}'s brief ${brief} doesn't exist`);
  }
  return {
    brief,
    definition: {
      dataset: entry.dataset.value,
      brief: digestOf(readFileSync(brief)),
      edit: { allow: [...entry.allow.value], deny: [...entry.deny.value] },
      proposer: entry.proposer.value,
      trials: entry.trials.value,
      params: Object.entries(entry.params)
        .map(([param, p]) => `${param}=${p.value}`)
        .sort(),
      ...(entry.cases ? { cases: [...entry.cases.value] } : {}),
      ...(entry.tags ? { tags: [...entry.tags.value] } : {}),
      spread: entry.spread.value,
    },
  };
}

/** The tuning cases a new loop's entry picks: of those not held out, its `cases`, then its `tags`. */
function tuningOf(
  name: string,
  dataset: string,
  cases: readonly CaseInfo[],
  definition: LoopDefinition,
): CaseInfo[] {
  let picked = [...cases];
  if (definition.cases) {
    const unknown = definition.cases.filter((n) => !cases.some((c) => c.name === n));
    if (unknown.length > 0) {
      throw new Refusal(
        `loop ${name}'s cases: no tuning case ${unknown.join(", ")} in ${dataset}; known: ${cases.map((c) => c.name).join(", ")}`,
      );
    }
    picked = picked.filter((c) => definition.cases!.includes(c.name));
  }
  if (definition.tags) {
    const tags = definition.tags;
    picked = picked.filter((c) => (c.key.tags ?? []).some((t) => tags.includes(t)));
    if (picked.length === 0) {
      throw new Refusal(
        `loop ${name}'s tags: no tuning case of ${dataset}${definition.cases ? " its cases name" : ""} has ${tags.join(" or ")}`,
      );
    }
  }
  return picked;
}

type LoopPlan = {
  command: "loop run" | "loop final";
  dataset: string;
  loop: string;
  cases: readonly string[];
  trials: number;
  columns: number;
  tries?: number;
  spread?: boolean;
  lines: string[];
  /** The trials it would run at most, none reused. */
  newTrials: number;
  workspace: CaseWorkspace;
};

/** A loop command's plan: what it runs, an estimate from earlier trials, and its budget. */
function planOf(context: Context, plan: LoopPlan): { text: string; json: LabPlan } {
  const { workspace } = plan;
  const { budget } = context.options;
  const earlier = earlierTrials(workspace.store, plan.dataset, plan.cases);
  const atOnce = workspace.concurrency;
  const estimate = estimateOf(earlier, plan.newTrials, atOnce);
  const json: LabPlan = {
    kind: PLAN_KIND,
    command: plan.command,
    dataset: plan.dataset,
    loop: plan.loop,
    cases: plan.cases.map((c) => ({ case: c, trials: plan.trials })),
    columns: plan.columns,
    trials: plan.newTrials,
    ...(plan.tries !== undefined ? { tries: plan.tries } : {}),
    ...(plan.spread !== undefined ? { spread: plan.spread } : {}),
    ...(estimate ? { estimate } : {}),
    ...(budget !== undefined ? { budget } : {}),
    concurrency: atOnce,
  };
  const text = [
    ...plan.lines,
    ...(atOnce > 1 ? [`runs up to ${plural(atOnce, "trial")} at once`] : []),
    `${estimateText(earlier, plan.newTrials, atOnce, "up to ")}; the proposer is not in it`,
    ...(budget !== undefined
      ? [`stops starting work once this command's estimates reach ${usd(budget)}`]
      : []),
  ].join("\n");
  return { text, json };
}

function showPlan(context: Context, plan: LoopPlan): void {
  const made = planOf(context, plan);
  if (context.options.json) printPlan(context, made.json);
  else context.stdout(made.text);
}

/** `report --loop {name or id}`: a loop's tries, checks and the total of its estimates so far. */
export function loopReport(context: Context, given: string): number {
  const workspace = workspaceOf(context);
  const loops = readLoops(workspace.store);
  // A name means the newest loop of that name; an id from runs, that loop.
  const found =
    loops.filter((l) => l.loop.name === given).at(-1) ??
    loops.find((l) => loopIdOf(l.loop) === given);
  if (!found) {
    throw new Refusal(
      `no loop ${given} in ${workspace.store}${loops.length > 0 ? `; its loops: ${loops.map((l) => `${l.loop.name} (${loopIdOf(l.loop)})`).join(", ")}` : ""}`,
    );
  }
  const json = loopReportJson(workspace, found.dir);
  if (context.options.json) {
    context.stdout(JSON.stringify(json, null, 2));
    return 0;
  }
  const from = (parent: number) => (parent === 0 ? "the start" : `try ${parent}`);
  const spread = json.spread;
  const lines = [
    `loop ${json.name} · ${json.id} · ${json.dataset}`,
    `${plural(json.tuning.length, "tuning case")} · ${plural(json.holdout.length, "held-out case")} · ${plural(json.trials, "trial")} each · proposer ${json.proposer}${json.params.length > 0 ? ` · params ${json.params.join(" ")}` : ""}`,
    spread === null
      ? "the start twice: not yet"
      : spread === "skipped"
        ? "the start twice: skipped"
        : `the start twice: ${spread.decision ?? "no comparison"}, ${spread.unsteady.length} of ${json.tuning.length} cases differed · run ${spread.labRun} · est. ${usd(spread.estimate)}`,
    ...json.tries.map(
      (t) =>
        `try ${t.n} against ${from(t.parent)}: ${t.outcome}: ${t.why}${t.labRun ? ` · run ${t.labRun}` : ""} · est. ${usd(t.estimate)}`,
    ),
    ...json.finals.map(
      (f) =>
        `final check ${f.k}: try ${f.kept} against the start: ${f.why} · est. ${usd(f.estimate)}`,
    ),
    `keeps ${json.kept === 0 ? "the start: no try kept" : `try ${json.kept}`} · est. ${usd(json.estimate)} so far`,
  ];
  context.stdout(lines.join("\n"));
  return 0;
}

function loopReportJson(workspace: CaseWorkspace, dir: string): LoopReport {
  const loop = readLoop(dir)!;
  const tries = readTries(dir);
  const spread = readSpread(dir);
  const finals = readFinals(dir);
  const estimates = loopEstimates(dir, (ids) =>
    ids.reduce((sum, id) => sum + estimatedIn(workspace.store, id), 0),
  );
  const report: LoopReport = {
    kind: LOOP_REPORT_KIND,
    id: loopIdOf(loop),
    name: loop.name,
    dataset: loop.dataset,
    started: loop.started,
    proposer: loop.proposer,
    trials: loop.trials,
    params: [...loop.params],
    tuning: [...loop.tuning],
    holdout: [...loop.holdout],
    spread: !spread
      ? null
      : "labRun" in spread
        ? {
            labRun: spread.labRun,
            decision: spread.decision,
            unsteady: spread.unsteady.map((d) => d.case),
            estimate: spread.estimate,
          }
        : "skipped",
    tries: tries.map((t) => ({
      n: t.n,
      parent: t.parent,
      outcome: t.outcome,
      why: t.why,
      ...(t.hypothesis ? { change: t.hypothesis.change } : {}),
      changed: [...t.changed],
      ...(t.labRun ? { labRun: t.labRun } : {}),
      ...(t.decision !== undefined ? { decision: t.decision } : {}),
      estimate: t.estimate.proposer + t.estimate.trials,
    })),
    kept: bestSoFarOf(tries),
    finals: finals.map((f) => ({
      k: f.k,
      kept: f.kept,
      labRun: f.labRun,
      decision: f.decision,
      why: f.why,
      estimate: f.estimate,
    })),
    estimate:
      estimates.spread + estimates.tries + (estimates.pending?.estimate ?? 0) + estimates.finals,
  };
  const checked = checkSchema(LoopReportSchema, report);
  if (!checked.ok) throw new Error(describeProblems("report --loop --json", checked.problems));
  return report;
}

function loopDeps(
  context: Context,
  at: {
    workspace: CaseWorkspace;
    info: DatasetInfo;
    bars: ReadonlyMap<string, CaseBar>;
    top: string;
    dir: string;
    proposer: string;
    /** The held-out cases' folders. */
    heldOut: readonly string[];
    comparison: string;
  },
): LoopDeps {
  const { options, environment } = context;
  const { workspace, info, bars } = at;
  const { runner, estimate, allowance } = externalsOf(environment);
  // The share of a plan window at which a loop waits: `--allowance`, the local file's, or 90.
  const limit = options.allowance ?? workspace.allowance;
  // The agents a loop draws on, as far as it can name them: the proposer, and any parameter
  // value that is a harness/model.
  const named = () => [at.proposer, ...options.param.map((p) => p.slice(p.indexOf("=") + 1))];
  // The store is the loop's for each run of trials alone: busy at the first, the command is
  // refused, as any is; at a later one, the loop waits for it.
  let ranOnce = false;
  const wait =
    allowance && limit !== "off"
      ? waitingOnAllowance(async () => undefined, allowance, { limit, log: context.stderr })
      : undefined;
  return {
    comparison: at.comparison,
    log: (line) => context.stderr(line),
    now: environment.now ?? (() => new Date()),
    async waitForAllowance() {
      if (wait) await wait({ argv: named() });
    },
    estimatedIn(runIds) {
      return runIds.reduce((sum, id) => sum + estimatedIn(workspace.store, id), 0);
    },
    async checkGood({ cases }) {
      const all = loadDataset(context, workspace, info.name, "all").cases;
      const checks = await checkGoodRecords(
        context,
        workspace,
        info,
        all.filter((c) => cases.includes(c.name)),
      );
      if (checks.length === 0) return undefined;
      return {
        failing: checks.filter((c) => !c.passed).map((c) => c.case),
        lines: checks.map((c) => c.line),
      };
    },
    async room(runId) {
      const run = readRunRecord(workspace.store, runId);
      if (!run) return undefined;
      return roomOf({
        trials: readTrials(workspace.store, runId),
        bars,
        planned: run.asked.length,
        gradingFile: comparingFile(info),
        root: workspace.root,
        tmp: tmpOf(context),
        env: envOf(context),
        timeoutMs: afterMsOf(info),
      });
    },
    differed(runId) {
      const run = readRunRecord(workspace.store, runId);
      if (!run || run.columns.length < 2) return [];
      const trials = bothRan(readTrials(workspace.store, runId), run.columns.length);
      const ran = new Set(trials.map((t) => t.record.case));
      const asked = { ...run, asked: run.asked.filter((a) => ran.has(a.case)) };
      return differingCases(
        rowsOf(workspace.store, asked, trials, bars, 0),
        rowsOf(workspace.store, asked, trials, bars, 1),
      );
    },
    async runFolders({ folders, order, budget, stopOnDecision, holdout, started }) {
      const { budget: _, ...rest } = options;
      const scoped: Context = {
        ...context,
        options: {
          ...rest,
          dataset: info.name,
          yes: true,
          fresh: false,
          failed: false,
          holdout: holdout ?? false,
          against: [],
          vary: [],
          json: false,
          dryRun: false,
          ...(Number.isFinite(budget) ? { budget: Math.max(budget, 0.01) } : {}),
        } satisfies Options,
      };
      const loop = readLoop(at.dir);
      const given: RunGiven = {
        folders,
        order,
        report: false,
        ...(loop ? { loop: loopIdOf(loop) } : {}),
        ...(ranOnce ? { waitForStore: true } : {}),
        ...(started ? { started } : {}),
        ...(stopOnDecision
          ? {
              stop: async (run, trials) => {
                const said = (
                  await columnDecisions(scoped, {
                    workspace,
                    info,
                    run,
                    trials: bothRan(trials, folders.length),
                    bars,
                  })
                )?.[0];
                return said !== undefined && !("error" in said) && said.stop;
              },
            }
          : {}),
      };
      ranOnce = true;
      const done = await run(scoped, given);
      const runId = done.id;
      if (!runId) {
        throw new Error(
          `the try's run never started${done.unstarted ? `: ${done.unstarted}` : ""}`,
        );
      }
      const record = readRunRecord(workspace.store, runId)!;
      // Decided by nothing: the loop stops undecided, and resumes with this try.
      if (record.broke) throw new Error(`the lab broke during run ${runId}: ${record.broke}`);
      const trials = readTrials(workspace.store, runId);
      const verdicts =
        folders.length > 1
          ? await columnDecisions(scoped, {
              workspace,
              info,
              run: record,
              trials: bothRan(trials, folders.length),
              bars,
            })
          : undefined;
      const first = verdicts?.[0];
      const result: TryRun = {
        labRun: runId,
        ...(record.stopped ? { stopped: record.stopped } : {}),
        ...(record.stopped === "precondition"
          ? { precondition: preconditionFailure(trials) ?? "no trial says which" }
          : {}),
        ...(record.stopped === "stage"
          ? { stage: stageFailure(trials) ?? "no trial says which" }
          : {}),
        ...(first
          ? {
              decision:
                "error" in first
                  ? { error: first.error }
                  : {
                      decision: first.decision,
                      stop: first.stop,
                      reason: first.reason,
                      metrics: first.metrics,
                    },
            }
          : {}),
        estimate: estimatedIn(workspace.store, runId),
      };
      return result;
    },
    feedback(runId, column) {
      const views = readTrials(workspace.store, runId)
        .filter((t) => t.record.column === column)
        .map((t) => ({ ...t, view: trialOutcome(t.record, t.scores) }));
      // An errored or leaked trial's outcome is not the workflow's: no change to it fixes one.
      const notOurs = (outcome: string) => outcome === "errored" || outcome === "leaked";
      const others = views
        .filter((t) => notOurs(t.view.outcome))
        .map(
          ({ record, scores }) =>
            `${record.case} trial ${record.trial}: ${whyNot({ record, scores })}`,
        );
      const trials = views
        .filter((t) => !notOurs(t.view.outcome))
        .map(({ record, scores, view }) => ({
          case: record.case,
          trial: record.trial,
          outcome: view.outcome,
          ms: record.ms,
          ...(factsOf(scores) ? { facts: factsOf(scores) } : {}),
          ...(record.runFacts ? { runFacts: record.runFacts } : {}),
          ...(record.stageMs ? { stageMs: record.stageMs } : {}),
          ...(record.workflowError ? { workflowError: record.workflowError } : {}),
          ...(record.stopped ? { stopped: record.stopped } : {}),
          grades: newestEntries(scores).map((e) => ({
            grader: e.grader,
            ...(e.verdict ? { verdict: e.verdict } : {}),
            ...(e.numbers ? { numbers: e.numbers } : {}),
            ...(e.reasons ? { reasons: e.reasons } : {}),
            ...(e.parts
              ? { parts: e.parts.map((p) => ({ about: p.about, label: p.label, why: p.why })) }
              : {}),
            ...(e.errored ? { errored: e.errored } : {}),
          })),
        }));
      return { trials, others };
    },
    async propose({ tryDir, code, bundle, proposer }) {
      // The copy's own install, which its box reads, not your checkout's.
      const copyRoot = join(code, relative(at.top, workspace.root));
      const folder = await (environment.inspect ?? inspectFolder)(
        copyRoot,
        checkTargetScript(join(copyRoot, relative(workspace.root, info.evalDir))),
      );
      const id = newRunId((environment.now ?? (() => new Date()))());
      const own = join(tryDir, "proposer");
      const runRoot = join(own, "runs");
      mkdirSync(runRoot, { recursive: true });
      const path = [folder.bin, (environment.env ?? process.env).PATH].filter(Boolean).join(":");
      const lab = realpathSync(join(import.meta.dir, "../.."));
      // It works in the try's folder, writes the copy but its `evals/`, and reads its bundle.
      const box = boxSpec({
        read: [lab, bundle, join(code, relative(at.top, workspace.evals))],
        write: [code, own],
        // The store and the lab's home whole but this try's folder, where the proposer works.
        hide: [
          ...hiddenOf(code, workspace, { keep: [tryDir] }),
          ...heldOutOf(at.heldOut, workspace, copyRoot),
        ],
        network: [],
      });
      const result = await runner({
        workflow: PROPOSER,
        cwd: tryDir,
        timeout: "30m",
        argv: ["--runtime", proposer],
        runRoot,
        id,
        awf: { bin: folder.awf.bin, dir: folder.awf.dir },
        quiet: true,
        env: { ...envOf(context), PATH: path },
        in: writeBoxSpec(box, join(tryDir, "box.json")),
      });
      keepRuns(runRoot, awfRunsOf(workspace.store));
      const record = result.record;
      // A proposer cut short prints no record; its folder still says what its agent is estimated at.
      const unrecorded =
        record || !estimate ? undefined : await estimate(folder.awf, runRoot, id, envOf(context));
      const estimated = record?.accounting.totals.estimate ?? unrecorded ?? 0;
      if (record?.outcome !== "completed") {
        return {
          estimate: estimated,
          ...(record ? { runId: record.runId } : {}),
          why: `the proposer's run ${record?.outcome ?? "printed no record"}: ${
            (record && "reason" in record ? record.reason : undefined) ??
            result.unread ??
            result.stderr.trim().split("\n").at(-1) ??
            ""
          }`,
        };
      }
      const checked = checkSchema(HypothesisSchema, record.value);
      if (!checked.ok) {
        return {
          estimate: estimated,
          runId: record.runId,
          why: describeProblems("the proposer's answer", checked.problems),
        };
      }
      return { estimate: estimated, runId: record.runId, hypothesis: checked.value };
    },
  };
}

/**
 * The trials of the cases every column has run: a try's run holds the best version so far's reused trials of
 * every case from its start, and a comparison weighs only what both have.
 */
function bothRan(trials: readonly StoredTrial[], columns: number): StoredTrial[] {
  const ran = new Map<string, Set<number>>();
  for (const t of trials) {
    const seen = ran.get(t.record.case) ?? new Set<number>();
    seen.add(t.record.column);
    ran.set(t.record.case, seen);
  }
  return trials.filter((t) => (ran.get(t.record.case)?.size ?? 0) === columns);
}

/** What a run's trials and their grades are estimated at, as its `--budget` counted them. */
function estimatedIn(store: string, id: string): number {
  const run = readRunRecord(store, id);
  if (!run) return 0;
  const span = runSpan(store, run);
  return readTrials(store, id).reduce((sum, t) => sum + trialSpend(t, span), 0);
}
