import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { createInterface } from "node:readline/promises";
import { type AllowanceSource, awfAllowance } from "../../shared/allowance";
import { findConfigFile } from "../../shared/config-file";
import {
  awfLogs,
  awfRunEstimate,
  processRunner,
  type Runner,
  withoutCallingSession,
} from "../../shared/runner";
import type { RunRecord } from "../format/records";
import { codeGraders, graderVersions } from "./code-graders";
import { criteriaJudge } from "./criteria";
import { type CaseInfo, type DatasetInfo, graderSpecs, readCases, readDataset } from "./dataset";
import type { LabGrader } from "./grading";
import { type FolderSetup, inspectFolder } from "./inspect";
import { readRecords } from "./record-copies";
import { Refusal } from "./refusal";
import { awfRunsOf, RUN_ID, readRunRecord, runIds, takeLock, UnreadableRecord } from "./store";
import { definedOf, type TrialLab } from "./trial";
import { trialSettingsOf } from "./trial-settings";
import { workflowGraders } from "./workflow-graders";
import { type CaseWorkspace, chooseDataset, openCaseWorkspace } from "./workspace";

// What the commands share: the options and environment they run under, the workspace and dataset
// they open, and the graders they grade with.

export type CasesEnvironment = {
  cwd?: string;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  /** Runs one trial's `awf run`; absent, the folder's own `awf`, as a process. */
  runner?: Runner;
  /** `awf logs` of a trial's run, for the marker search; absent, the folder's own `awf`, unless
   * the runner is scripted. */
  logs?: TrialLab["logs"];
  /** What a run that printed no record is estimated at; absent, the folder's own `awf`, unless
   * the runner is scripted. */
  estimate?: TrialLab["estimate"];
  /** Asked before a run; absent, a run on a terminal asks the operator. */
  confirm?: (plan: string) => Promise<boolean>;
  /** The home `~/.awf/lab` is in. */
  home?: string;
  /** Where trial folders are made. */
  tmp?: string;
  /** The environment trials start from. */
  env?: Readonly<Record<string, string | undefined>>;
  /** The checks of a folder before the first trial; absent, the real ones. */
  inspect?: (root: string, envFile: string) => Promise<FolderSetup>;
  /** `awf allowance --json`, for a loop's wait; absent, the operator's, unless the runner is scripted. */
  allowance?: AllowanceSource;
  /** Graders a test adds after `expect`, before the dataset's own. */
  graders?: readonly LabGrader[];
  now?: () => Date;
};

export type Options = {
  config?: string;
  dataset?: string;
  cases?: string[];
  /** Folders `--against` names, as given. */
  against: string[];
  /** `--param` and `--vary`, as given. */
  param: string[];
  fresh: boolean;
  /** `run --holdout`: the held-out cases alone. */
  holdout: boolean;
  clear: boolean;
  md: boolean;
  /** `score --judge {harness}/{model}`, repeatable, and `--voters`. */
  judges: string[];
  voters?: number;
  tags?: string[];
  vary: string[];
  failed: boolean;
  trials?: number;
  yes: boolean;
  case?: string;
  grader?: string;
  good: boolean;
  needsWork?: string;
  dryRun: boolean;
  budget?: number;
  json: boolean;
  help: boolean;
  program?: string;
  proposer?: string;
  rounds?: number;
  allowance?: number | "off";
  final: boolean;
  patch: boolean;
  /** `run --answer`: each case's known answer, in place of the workflow. */
  answer: boolean;
  /** `loop --no-spread`: no run of the start twice before the first try. */
  noSpread: boolean;
};

export type Context = {
  cwd: string;
  home: string;
  options: Options;
  environment: CasesEnvironment;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
};

/**
 * What the lab reaches outside itself through: the runner, and the `awf logs`, run-estimate and
 * allowance readers. A scripted runner switches the real readers off: they would read runs it
 * never started. The logs reader then reads nothing, so the marker search fails closed.
 */
export function externalsOf(environment: CasesEnvironment): {
  runner: Runner;
  logs: TrialLab["logs"];
  estimate?: TrialLab["estimate"];
  allowance?: AllowanceSource;
} {
  const scripted = environment.runner !== undefined;
  const estimate = environment.estimate ?? (scripted ? undefined : awfRunEstimate);
  const allowance = environment.allowance ?? (scripted ? undefined : awfAllowance);
  return {
    runner: environment.runner ?? processRunner(),
    logs:
      environment.logs ??
      (scripted ? async () => ({ unread: "no awf logs beside a scripted runner" }) : awfLogs),
    ...(estimate ? { estimate } : {}),
    ...(allowance ? { allowance } : {}),
  };
}

/** A path as a person in `cwd` would type it: relative when under it. */
export function shownPath(context: Pick<Context, "cwd">, path: string): string {
  const under = relative(context.cwd, path);
  return under && !under.startsWith("..") && !isAbsolute(under) ? under : path;
}

/** A message's paths under `cwd`, relative to it. */
export function relativePaths(cwd: string, message: string): string {
  const escaped = cwd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return message.replace(new RegExp(`(^|[\\s(:'"=,])${escaped}/`, "gm"), "$1");
}

/** The environment a trial, grader or helper starts from: the lab's, less the calling session. */
export const envOf = (context: Context) =>
  definedOf(withoutCallingSession(context.environment.env ?? process.env));

/** Where trial folders and the lab's other scratch folders are made. */
export const tmpOf = (context: Context) => realpathSync(context.environment.tmp ?? tmpdir());

export function workspaceOf(context: Context): CaseWorkspace {
  const config = findConfigFile(context.cwd, context.options.config);
  if (!config) {
    throw new Refusal(
      `no awf-lab.json here or above ${context.cwd}; awf-lab case new {dataset}/{case} makes one`,
    );
  }
  const workspace = openCaseWorkspace(config, context.home);
  if (workspace.records) readRecords(workspace.store, workspace.records);
  return workspace;
}

/**
 * A dataset and its cases: those not held out, or with `holdout` the held-out ones alone, so
 * nothing tuned on the rest ever sees them unasked.
 */
export function loadDataset(
  workspace: CaseWorkspace,
  name?: string,
  /** `all` for a kept run's report or score: its cases are whichever it ran. */
  holdout: boolean | "all" = false,
): { info: DatasetInfo; cases: CaseInfo[] } {
  const chosen = chooseDataset(workspace, name);
  const info = readDataset(chosen.name, chosen.dir);
  const all = readCases(info);
  const held = new Set(info.dataset.holdout ?? []);
  const unknown = [...held].filter((name) => !all.some((c) => c.name === name));
  if (unknown.length > 0) {
    throw new Refusal(`${info.name}'s holdout names no case ${unknown.join(", ")}`);
  }
  return {
    info,
    cases: holdout === "all" ? all : all.filter((c) => held.has(c.name) === holdout),
  };
}

/** Whether a case carries any of these tags. */
export const tagged = (info: CaseInfo, tags: readonly string[]) =>
  (info.key.tags ?? []).some((t) => tags.includes(t));

async function askOperator(
  plan: string,
  stderr: (text: string) => void,
  question: string,
): Promise<boolean> {
  stderr(plan);
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^y(es)?$/i.test((await prompt.question(`${question} [y/N] `)).trim());
  } finally {
    prompt.close();
  }
}

/**
 * Asks about a plan on a terminal, unless `--yes`, or prints it; false when the operator declines.
 * The question goes to stderr, so `--json` still asks at a terminal: what it starts costs money.
 */
export async function confirmPlan(
  context: Context,
  plan: string,
  question = "run it?",
): Promise<boolean> {
  const { environment, options, stderr } = context;
  const confirm =
    environment.confirm ??
    (process.stdin.isTTY && !options.yes
      ? (text: string) => askOperator(text, stderr, question)
      : undefined);
  if (confirm && !options.yes) return confirm(plan);
  stderr(plan);
  return true;
}

function lockHeld(workspace: CaseWorkspace, heldBy: number | undefined): string {
  const file = join(workspace.labHome, "lock");
  return heldBy === undefined
    ? `${file} holds no process this lab can read: remove it once no awf-lab runs`
    : `another awf-lab run or score (process ${heldBy}) holds ${file}`;
}

/** Runs `work` holding the lab's lock, refused while another command holds it. */
export async function withLock<T>(workspace: CaseWorkspace, work: () => Promise<T>): Promise<T> {
  const lock = takeLock(workspace.labHome);
  if ("heldBy" in lock) throw new Refusal(lockHeld(workspace, lock.heldBy));
  try {
    return await work();
  } finally {
    lock.release();
  }
}

/** A budget stop leaves work undone: 3, unless the report already exits worse. */
export const budgetExit = (stopped: boolean, exit: number) => (stopped && exit === 0 ? 3 : exit);

/** Your checkout's folder, inspected once, when first needed. */
export function checkoutFolder(
  context: Context,
  workspace: CaseWorkspace,
  envFile: () => string,
): () => Promise<FolderSetup> {
  let inspected: Promise<FolderSetup> | undefined;
  return () =>
    (inspected ??= (context.environment.inspect ?? inspectFolder)(workspace.root, envFile()));
}

/** A trial's id, its workflow run's: `20261119T054028Z-c13b6e75`. */
const TRIAL_ID = /^[0-9]{8}T[0-9]{6}Z-[0-9a-f]+$/;

/** The run named, by its id or the last four characters of it, or the newest. */
export function chooseRun(
  workspace: CaseWorkspace,
  names: readonly string[],
  command: string,
): RunRecord {
  if (names.length > 1) {
    throw new Refusal(`${command} takes one run; got ${names.length}: ${names.join(" ")}`);
  }
  const ids = runIds(workspace.store);
  const given = names[0];
  if (given === undefined) {
    // The store is the project's: another worktree's newest run is not the one you mean.
    // `score` grades runs of the workflow: an answer run was graded by the free graders as it ran.
    const yours = ids.filter((id) => {
      try {
        const run = readRunRecord(workspace.store, id);
        if (command === "score" && run?.answer) return false;
        return run?.folders[0]?.path === workspace.root;
      } catch (error) {
        if (error instanceof UnreadableRecord) return false;
        throw error;
      }
    });
    const newest = yours.at(-1) ?? ids.at(-1);
    if (newest === undefined) {
      throw new Refusal(`no runs in ${workspace.store} yet; awf-lab run makes one`);
    }
    return readRunOrRefuse(workspace, newest);
  }
  if (TRIAL_ID.test(given)) {
    throw new Refusal(
      `${given} is a trial's id: ${command} takes a run from awf-lab runs; label and capture take trial ids`,
    );
  }
  if (!RUN_ID.test(given) && !/^[0-9a-f]{4}$/.test(given)) {
    throw new Refusal(
      `${given} is no run: a run is its id, such as 20261117-142233-a3f9, or its last four characters; awf-lab runs lists them`,
    );
  }
  const found = ids.filter((id) => id === given || id.endsWith(`-${given}`));
  if (found.length === 0)
    throw new Refusal(`no run ${given} in ${workspace.store}; awf-lab runs lists them`);
  if (found.length > 1) {
    throw new Refusal(
      `${given} names ${found.length} runs: ${found.join(", ")}; give the whole id`,
    );
  }
  const run = readRunOrRefuse(workspace, found[0]!);
  if (command === "score" && run.answer) {
    throw new Refusal(
      `run ${run.id} checked known answers, graded by expect and the code graders as it ran: score grades a run of the workflow`,
    );
  }
  return run;
}

/** Refuses a lab run's id given where a trial's is wanted, naming where trial ids are listed. */
export function refuseLabRun(workspace: CaseWorkspace, given: string, command: string): void {
  const run =
    RUN_ID.test(given) ||
    (/^[0-9a-f]{4}$/.test(given) && runIds(workspace.store).some((id) => id.endsWith(`-${given}`)));
  if (run) {
    throw new Refusal(
      `${given} is a run's id: ${command} takes a trial's id, which report --case {case} lists`,
    );
  }
}

function readRunOrRefuse(workspace: CaseWorkspace, id: string): RunRecord {
  const run = readRunRecord(workspace.store, id);
  if (!run) throw new Refusal(`no run ${id} in ${workspace.store}`);
  return run;
}

/**
 * The test's graders and the dataset's own, each with its version read in your checkout before
 * the first grade: a grader that doesn't load stops the command (exit 2). Grader workflows run on
 * your checkout's `awf`, which `folder` gives when one is first needed.
 */
export async function datasetGraders(
  context: Context,
  workspace: CaseWorkspace,
  info: DatasetInfo,
  folder: () => Promise<FolderSetup>,
  now: () => Date,
): Promise<LabGrader[]> {
  const { environment } = context;
  const { runner } = externalsOf(environment);
  const specs = graderSpecs(info);
  const settings = trialSettingsOf(info.name, info.dataset);
  let versions = new Map<string, string>();
  if (specs.length > 0) {
    const work = mkdtempSync(join(tmpOf(context), "awf-lab-versions-"));
    try {
      versions = await graderVersions(info, {
        root: workspace.root,
        work,
        env: envOf(context),
        timeoutMs: settings.setupTimeoutMs,
      });
    } catch (error) {
      throw new Refusal(`${info.name}'s graders: ${(error as Error).message}`);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
  const runRoot = awfRunsOf(workspace.store);
  const workflows = workflowGraders(
    { dataset: info, awf: async () => (await folder()).awf, runner, runRoot, now },
    specs,
  );
  const judgeAgent = info.dataset.judgeAgent ?? workspace.judgeAgent;
  const judge = judgeAgent ? [criteriaJudge({ runner, runRoot, now }, judgeAgent)] : [];
  return [
    ...(environment.graders ?? []),
    ...codeGraders(info, workspace.root, settings.setupTimeoutMs),
    ...workflows,
    ...judge,
  ].map((g) => {
    const version = versions.get(g.name) ?? g.version;
    return version ? { ...g, version } : g;
  });
}

/** The dataset's graders, only counted, never run, so no folder is inspected. */
export function countedGraders(context: Context, workspace: CaseWorkspace, info: DatasetInfo) {
  return datasetGraders(
    context,
    workspace,
    info,
    () => Promise.reject(new Error("counting graders runs none")),
    () => new Date(),
  );
}
