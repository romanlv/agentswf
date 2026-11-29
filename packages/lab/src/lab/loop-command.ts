import { mkdirSync, realpathSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { HypothesisSchema } from "../format/loop";
import { DEFAULT_PROPOSER } from "../loop/propose.workflow";
import { waitingOnAllowance } from "../shared/allowance";
import { checkSchema, describeProblems } from "../shared/validate";
import { runAnswers } from "./answer-command";
import { boxSpec, hiddenOf, writeBoxSpec } from "./box";
import {
  type Context,
  countedGraders,
  envOf,
  externalsOf,
  loadDataset,
  type Options,
  tmpOf,
  workspaceOf,
} from "./command-context";
import { roomOf } from "./compare";
import { comparingFile, type DatasetInfo, fileDigest } from "./dataset";
import { gitState } from "./git";
import { checkTrialScript, inspectFolder } from "./inspect";
import {
  codeOf,
  incumbentOf,
  keepRuns,
  type LoopDeps,
  loopDirOf,
  readLoop,
  readTries,
  resumedFlags,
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
import { type RunGiven, run } from "./run-command";
import { columnVerdicts } from "./run-report";
import { barsOf, type CaseBar, rowsOf } from "./runs";
import { awfRunsOf, newRunId, readRunRecord, readTrials, runSpan, type StoredTrial } from "./store";
import { trialSettingsOf } from "./trial-settings";
import { type CaseWorkspace, recordsFolders, recordsOf } from "./workspace";

export const PROPOSER = join(import.meta.dir, "../loop/propose.workflow.ts");

/** `loop {name}`: tries, `--final` or `--patch`. */
export async function loopCommand(context: Context, names: readonly string[]): Promise<number> {
  const { options } = context;
  const [name, ...extra] = names;
  if (!name) throw new Refusal("loop needs a name: loop {name} --budget {usd}");
  if (extra.length > 0) {
    throw new Refusal(`loop takes one name; got ${names.length} words: ${names.join(" ")}`);
  }
  const workspace = workspaceOf(context);
  const dir = loopDirOf(workspace.store, name);
  const top = workspace.repository ?? workspace.root;
  // A loop run elsewhere, as its committed records have it, goes on here.
  for (const records of recordsFolders(workspace)) {
    readLoopRecords(dir, records, name, top, workspace);
  }
  const recorded = <T>(outcome: T): T => {
    const dataset = readLoop(dir)?.dataset;
    const records = dataset === undefined ? undefined : recordsOf(workspace, dataset);
    if (records) writeLoopRecords(dir, records, name);
    return outcome;
  };
  if (options.patch) {
    const kept = incumbentOf(readTries(dir));
    if (!readLoop(dir)) throw new Refusal(`no loop ${name}`);
    if (kept === 0) {
      context.stderr(`loop ${name} kept nothing: no patch`);
      return 1;
    }
    context.stdout(patchOf(codeOf(dir, kept)));
    return 0;
  }
  const started = readLoop(dir);
  // A resume takes what it isn't given from loop.json, and is refused a flag that differs.
  const resumed =
    started && !options.final
      ? resumedFlags(started, {
          ...(options.dataset ? { dataset: options.dataset } : {}),
          ...(options.cases ? { cases: options.cases } : {}),
          ...(options.trials !== undefined ? { trials: options.trials } : {}),
          params: options.param,
          ...(options.proposer ? { proposer: options.proposer } : {}),
        })
      : undefined;
  const { info, cases } = loadDataset(context, workspace, started?.dataset ?? options.dataset);
  const { cases: held } = loadDataset(context, workspace, info.name, true);
  const sandbox = info.trial.sandbox;
  if (typeof sandbox !== "object" || !("lab" in sandbox)) {
    throw new Refusal(
      `a loop runs code no person wrote: ${info.name}'s trial.ts needs sandbox: { lab: "srt" }`,
    );
  }
  if (!info.grading.compare) {
    throw new Refusal(
      `a loop keeps a try only when better: ${info.name} needs compare in grading.ts`,
    );
  }
  const bars = barsOf(info, [...cases, ...held], await countedGraders(context, workspace, info));
  // A resume and a final check run under the loop's own parameters and trials.
  const scoped = started
    ? { ...context, options: { ...options, param: [...started.params], trials: started.trials } }
    : context;
  const deps = loopDeps(scoped, {
    workspace,
    info,
    bars,
    top,
    dir,
    comparison: `grading.ts ${fileDigest(comparingFile(info)!).slice(0, 19)}`,
  });

  if (options.final) {
    if (options.budget === undefined) {
      throw new Refusal("a final check runs trials at a cost: --budget {usd} is required");
    }
    const outcome = await runFinal({ dir, budget: options.budget }, deps).finally(() =>
      recorded(undefined),
    );
    context.stdout(outcome.why);
    return outcome.exit;
  }
  if (options.budget === undefined && !started) {
    throw new Refusal("a loop runs until its estimates reach a cap: --budget {usd} is required");
  }
  const tuningNames = resumed?.cases ?? options.cases;
  const unknown = (options.cases ?? []).filter((n) => !cases.some((c) => c.name === n));
  if (unknown.length > 0) {
    throw new Refusal(
      `no tuning case ${unknown.join(", ")} in ${info.name}; known: ${cases.map((c) => c.name).join(", ")}`,
    );
  }
  const state = gitState(workspace.root);
  const outcome = await runLoop(
    {
      name,
      dataset: info.name,
      dir,
      top,
      workspace,
      tuning: tuningNames ? cases.filter((c) => tuningNames.includes(c.name)) : cases,
      holdout: held.map((c) => c.name),
      trials: resumed?.trials ?? options.trials ?? 1,
      params: resumed?.params ?? options.param,
      rounds: options.rounds ?? 1,
      ...(options.budget !== undefined ? { budget: options.budget } : {}),
      ...(options.program ? { program: resolve(context.cwd, options.program) } : {}),
      proposer: resumed?.proposer ?? options.proposer ?? DEFAULT_PROPOSER,
      from: { path: workspace.root, commit: state.commit, dirty: state.dirty },
      spread: !options.noSpread,
      ...(resumed ? { resumed: true } : {}),
    },
    deps,
  ).finally(() => recorded(undefined));
  const warning = spreadWarningOf(dir);
  context.stdout(`loop ${name}: ${outcome.why}${warning ? `\n${warning}` : ""}`);
  return outcome.exit;
}

function loopDeps(
  context: Context,
  at: {
    workspace: CaseWorkspace;
    info: DatasetInfo;
    bars: ReadonlyMap<string, CaseBar>;
    top: string;
    dir: string;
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
  const named = () => [
    readLoop(at.dir)?.proposer ?? options.proposer ?? DEFAULT_PROPOSER,
    ...options.param.map((p) => p.slice(p.indexOf("=") + 1)),
  ];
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
      return runIds.reduce((sum, id) => sum + spendOf(workspace.store, id), 0);
    },
    async checkAnswers({ cases }) {
      const scoped: Context = {
        ...context,
        options: {
          ...options,
          dataset: info.name,
          yes: true,
          dryRun: false,
          json: false,
        } satisfies Options,
      };
      const done = await runAnswers(scoped, { cases });
      // The lab's break says nothing of a case: the loop stops as the lab's, never refused.
      if (done.exit === 4) {
        throw new Error(
          `the known answers' run ${done.id ?? "(none)"} says nothing of the cases: the lab broke or errored a trial${done.lines.length > 0 ? `; ${done.lines.join("; ")}` : ""}`,
        );
      }
      if (!done.id || done.checks.length === 0) return undefined;
      return { runId: done.id, failing: done.failing, lines: done.lines };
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
        timeoutMs: trialSettingsOf(info).setupTimeoutMs,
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
    async runFolders({ folders, order, budget, stopOnVerdict, holdout, started }) {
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
      const given: RunGiven = {
        folders,
        order,
        report: false,
        ...(started ? { started } : {}),
        ...(stopOnVerdict
          ? {
              stop: async (run, trials) => {
                const verdict = (
                  await columnVerdicts(scoped, {
                    workspace,
                    info,
                    run,
                    trials: bothRan(trials, folders.length),
                    bars,
                  })
                )?.[0];
                return verdict !== undefined && "verdict" in verdict && verdict.verdict.stop;
              },
            }
          : {}),
      };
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
          ? await columnVerdicts(scoped, {
              workspace,
              info,
              run: record,
              trials: bothRan(trials, folders.length),
              bars,
            })
          : undefined;
      const first = verdicts?.[0];
      const result: TryRun = {
        runId,
        ...(record.stopped ? { stopped: record.stopped } : {}),
        ...(record.stopped === "precondition"
          ? { precondition: preconditionFailure(trials) ?? "no trial says which" }
          : {}),
        ...(record.stopped === "stage"
          ? { stage: stageFailure(trials) ?? "no trial says which" }
          : {}),
        ...(first
          ? {
              verdict:
                "verdict" in first
                  ? {
                      verdict: first.verdict.verdict,
                      stop: first.verdict.stop,
                      reason: first.verdict.reason,
                      metrics: first.verdict.metrics,
                    }
                  : { error: first.error },
            }
          : {}),
        spend: spendOf(workspace.store, runId),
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
        checkTrialScript(join(copyRoot, relative(workspace.root, info.evalDir))),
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
        hide: hiddenOf(code, workspace, [tryDir]),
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
      const spend = record?.accounting.totals.estimate ?? unrecorded ?? 0;
      if (record?.outcome !== "completed") {
        return {
          spend,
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
          spend,
          runId: record.runId,
          why: describeProblems("the proposer's answer", checked.problems),
        };
      }
      return { spend, runId: record.runId, hypothesis: checked.value };
    },
  };
}

/**
 * The trials of the cases every column has run: a try's run holds the incumbent's reused trials of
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
function spendOf(store: string, id: string): number {
  const run = readRunRecord(store, id);
  if (!run) return 0;
  const span = runSpan(store, run);
  return readTrials(store, id).reduce((sum, t) => sum + trialSpend(t, span), 0);
}
