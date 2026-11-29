import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runLogLine, type SandboxRecord } from "@agentswf/contract/records";
import {
  type Errored,
  type Params,
  SCORE_KIND,
  type ScoreRecord,
  TRIAL_KIND,
  type TrialRecord,
} from "../format/records";
import { TRIAL_ENV } from "../format/trial-env";
import { type AwfBin, loginRefused, type Runner, withoutCallingSession } from "../shared/runner";
import { blame, harnessStop, readTrialLines } from "./blame";
import { type BoxSpec, boxNetwork, boxReach, boxSpec, hiddenOf, writeBoxSpec } from "./box";
import { type CaseInfo, type DatasetInfo, folderDigest } from "./dataset";
import { type FactsReader, recordOf } from "./facts";
import {
  buildCase,
  keepFiles,
  makeTrialFolders,
  type Needle,
  searchFolder,
  searchText,
} from "./folders";
import { decidersOf, gradeTrial, type LabGrader } from "./grading";
import type { FolderSetup } from "./inspect";
import { checkReach, type OpenedAgent } from "./reach";
import { agentsOpenedOf, runFactsOf, turnsOf } from "./run-logs";
import {
  appendScore,
  awfRunsOf,
  gradedRecord,
  keepInput,
  newRunId,
  trialDirOf,
  trialFileOf,
  writeTrial,
} from "./store";
import { backstopOf, trialSettingsOf } from "./trial-settings";
import type { CaseWorkspace } from "./workspace";

export type TrialLab = {
  workspace: CaseWorkspace;
  dataset: DatasetInfo;
  trialScript: string;
  run: string;
  runner: Runner;
  /** Everything `awf logs` has for a trial's run, or why it couldn't be read whole. */
  logs: (
    awf: AwfBin,
    runRoot: string,
    ref: string,
    env: Record<string, string | undefined>,
  ) => Promise<{ text: string } | { unread: string }>;
  /** What a run that printed no record is estimated at, read from its folder; absent, unpriced. */
  estimate?: (
    awf: AwfBin,
    runRoot: string,
    ref: string,
    env: Record<string, string | undefined>,
  ) => Promise<number | undefined>;
  /** Where trial folders are made: the system's temporary folder. */
  tmp: string;
  /** The lab's environment, which every trial starts from. */
  env: Readonly<Record<string, string | undefined>>;
  graders: readonly LabGrader[];
  /** `grading.ts`'s `facts`, run on the trial record once it ends. */
  facts: FactsReader;
  now: () => Date;
  /**
   * An answer run's: each trial applies its case's known answer, copied beside the trial's folders,
   * through `setup`'s `answer`; one whose run took an agent turn errors as the dataset's.
   */
  answers?: true;
};

export type TrialDone = { record: TrialRecord; score?: ScoreRecord; dir: string };

/**
 * One trial: the case folder built without the key, the marker looked for, the folder's own `awf`
 * run on `trial.ts`, its ending blamed, its agents' reach checked, the marker looked for again, the
 * facts graded; then both folders deleted.
 */
export async function runTrial(
  lab: TrialLab,
  folder: FolderSetup,
  info: CaseInfo,
  column: number,
  trial: number,
  /** The column's `trial.ts`: your checkout's, or the same file in a folder `--against` names. */
  trialScript: string = lab.trialScript,
  /** The column's parameters. */
  params: Params = {},
  /** The column's version: its `trial.ts`'s, or the loop's id of its code. */
  version: string = lab.dataset.trial.version,
  /** The trial's reuse key, from its built case's digest; absent, never reused. */
  reuseOf: (input: string) => string | undefined = () => undefined,
): Promise<TrialDone> {
  const { workspace, dataset } = lab;
  const started = Date.now();
  const dir = trialDirOf(workspace.store, lab.run, info.name, column, trial);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const folders = makeTrialFolders(lab.tmp, lab.run);
  // In the lab's box, everything the trial's process writes is in its own folder: the box denies
  // the home folder, so `~/.awf/lab` too.
  const boxed = dataset.trial.sandbox !== "workflow";
  const trialFile = boxed
    ? join(folders.parent, "trial", "trial.jsonl")
    : trialFileOf(workspace.labHome);
  const answer = lab.answers && info.answer ? join(folders.parent, "answer") : undefined;
  try {
    buildCase(dataset.dataDir, info, folders.dir);
    if (answer && info.answer) cpSync(info.answer.dir, answer, { recursive: true });
    const input = folderDigest(folders.dir);
    keepInput(workspace.store, input, folders.dir);
    const reuse = reuseOf(input);
    const needle: Needle = { marker: info.key.marker, keyFiles: info.keyFiles };
    const base: TrialRecord = {
      kind: TRIAL_KIND,
      run: lab.run,
      dataset: dataset.name,
      case: info.name,
      column,
      trial,
      params,
      version,
      ...(reuse ? { reuse } : {}),
      ...(answer ? { answer: true as const } : {}),
      awf: { bin: folder.awf.bin, version: folder.version },
      input,
      sandbox: boxed ? "lab" : "workflow",
      agentReach: dataset.trial.agentReach,
      models: [],
      at: lab.now().toISOString(),
      ms: 0,
      files: [],
      unused: [],
      refused: [],
      leaked: false,
    };
    if (searchFolder(folders.dir, needle, "the case folder").length > 0) {
      const record = { ...base, leaked: true, ms: Date.now() - started };
      writeTrial(dir, record);
      return { record, dir };
    }

    mkdirSync(dirname(trialFile), { recursive: true });
    writeFileSync(trialFile, "");
    const settings = trialSettingsOf(dataset);
    const id = newRunId(lab.now());
    const storeRuns = awfRunsOf(workspace.store);
    const path = [folder.bin, lab.env.PATH].filter(Boolean).join(":");
    // The box's run records are its own, copied into the store after: the box never reads it.
    const runRoot = boxed ? join(folders.parent, "runs") : storeRuns;
    const box: BoxSpec | undefined = boxed
      ? boxSpec({
          read: [folder.root, folders.dir, ...(answer ? [answer] : [])],
          write: [".", dirname(trialFile)],
          hide: hiddenOf(folder.root, workspace),
          network: boxNetwork(dataset.trial.agentReach, settings.realHosts),
          webSearch: dataset.trial.agentReach.webSearch === true,
        })
      : undefined;
    // Unset unless this is an answer trial: one inherited never makes a trial apply an answer.
    const env: Record<string, string | undefined> = {
      ...definedOf(withoutCallingSession(lab.env)),
      PATH: path,
      [TRIAL_ENV.case]: folders.dir,
      [TRIAL_ENV.trial]: trialFile,
      [TRIAL_ENV.scratch]: folders.scratch,
      [TRIAL_ENV.root]: folder.root,
      [TRIAL_ENV.settings]: JSON.stringify(settings),
      [TRIAL_ENV.params]: JSON.stringify(params),
      [TRIAL_ENV.answer]: answer,
    };
    const result = await lab.runner({
      workflow: trialScript,
      cwd: folders.scratch,
      timeout: backstopOf(settings),
      argv: [],
      runRoot,
      id,
      awf: folder.awf,
      quiet: true,
      env,
      ...(box ? { in: writeBoxSpec(box, join(folders.parent, "box.json")) } : {}),
    });
    // The box's run records move into the store, where `awf logs` and history find them.
    if (boxed && existsSync(runRoot)) cpSync(runRoot, storeRuns, { recursive: true });
    // The lab's own failures to read what the trial left: its result says nothing of the workflow.
    const unread: string[] = [];
    if (result.unread) unread.push(result.unread);
    const trialText = readFileSync(trialFile, "utf8");
    writeFileSync(join(dir, "trial.jsonl"), trialText);
    const { lines, bad } = readTrialLines(trialText);
    if (bad > 0) unread.push(`${bad} line${bad === 1 ? "" : "s"} of the trial file fit no shape`);
    const run = result.record;
    const blamed = blame(lines, {
      ...(run ? { outcome: run.outcome } : {}),
      ...(run && run.outcome !== "completed" ? { reason: run.reason } : {}),
      ...(run?.outcome === "completed" ? { value: run.value } : {}),
      stderr: result.stderr,
      loginRefused: run !== undefined && loginRefused(run),
    });

    const boxedDir = run?.artifacts?.startsWith(runRoot)
      ? join(storeRuns, run.artifacts.slice(runRoot.length))
      : undefined;
    const runDir = boxed
      ? (boxedDir ?? findRunDir(storeRuns, id))
      : (run?.artifacts ?? findRunDir(runRoot, id));
    const reach = box
      ? boxReach(box, runDir ? readAgents(runDir).opened.map((a) => a.agent) : [])
      : runDir
        ? checkReach({
            ...readAgents(runDir),
            sandboxes: sandboxesOf(runDir, run?.sandboxes),
            agentReach: dataset.trial.agentReach,
          })
        : undefined;

    const gathered = blamed.gathered;
    const files = gathered ? keepFiles(folders.scratch, gathered.files, join(dir, "kept")) : [];
    const ref = run?.ref ?? (run ? `${run.workflow.name}/${run.runId}` : undefined);
    const shown = JSON.stringify({
      value: run?.outcome === "completed" ? run.value : null,
      gathered: gathered ?? null,
    });
    const logs = ref ? await lab.logs(folder.awf, storeRuns, ref, env) : undefined;
    if (logs && "unread" in logs) unread.push(logs.unread);
    const turns = logs && "text" in logs ? turnsOf(logs.text) : undefined;
    if (run && !runDir) unread.push(`no folder for run ${run.runId} under ${runRoot}`);
    const leaks = [
      ...searchFolder(folders.scratch, needle, "the scratch folder"),
      ...searchText(shown, needle, "the result"),
      ...(logs && "text" in logs ? searchText(logs.text, needle, "the run's logs") : []),
      ...(runDir ? searchFolder(runDir, needle, "the run's records") : []),
    ];

    let errored: Errored | undefined =
      (unread.length > 0
        ? { by: "lab" as const, phase: "after" as const, reason: unread.join("; ") }
        : undefined) ??
      blamed.errored ??
      (reach && !reach.ok
        ? {
            by: "dataset" as const,
            phase: "after" as const,
            code: "reach" as const,
            reason: reach.problems[0]!,
          }
        : undefined) ??
      harnessStop(blamed, turns ?? []);
    const accounting = run?.accounting;
    if (answer) errored ??= answerAgents(turns ?? [], accounting);
    // A run cut short prints no record, though its agents ran: its folder still says what it is
    // estimated at.
    const lost =
      !run && lab.estimate
        ? await lab.estimate(folder.awf, boxed ? storeRuns : runRoot, id, env)
        : undefined;
    const estimate = accounting?.totals.estimate ?? lost;
    const record: TrialRecord = {
      ...base,
      ...(blamed.workflow ? { workflow: blamed.workflow } : {}),
      ...(run ? { runId: run.runId, runOutcome: run.outcome } : {}),
      ...(run && run.outcome !== "completed" ? { runReason: run.reason } : {}),
      models: accounting ? accounting.byModel.map((m) => m.model) : [],
      ms: accounting?.wallMs ?? result.ms,
      ...(estimate !== undefined ? { estimate } : {}),
      ...(accounting
        ? {
            known: accounting.totals.known,
            priced: accounting.totals.priced,
            agents: accounting.totals.agents,
          }
        : {}),
      ...(gathered ? { ...gathered, files } : { files }),
      // Empty when the logs were no page; absent only on a trial kept before the lab read them.
      runFacts:
        turns && logs && "text" in logs ? runFactsOf(turns, agentsOpenedOf(logs.text) ?? []) : {},
      ...stageTimes(run?.stages, Object.keys(gathered?.stubbedStages ?? {})),
      unused: blamed.unused,
      refused: blamed.refused,
      leaked: leaks.length > 0,
      ...(reach ? { reach } : {}),
      ...(blamed.stopped !== undefined ? { stopped: blamed.stopped } : {}),
      ...(blamed.workflowError !== undefined ? { workflowError: blamed.workflowError } : {}),
    };

    let score: ScoreRecord | undefined;
    const gradable =
      !record.leaked &&
      !errored &&
      !record.workflowError &&
      record.stopped === undefined &&
      gathered !== undefined;
    // A draft's facts are read too, though it isn't graded: `capture` and the report show them.
    // What stops grading is kept with the score, never the trial, so `score` grades it again.
    const read = gradable ? (await lab.facts([recordOf(record)], folders.parent))[0] : undefined;
    const at = lab.now().toISOString();
    if (gradable && (!read || "problem" in read)) {
      score = {
        kind: SCORE_KIND,
        at,
        entries: [],
        errored: {
          by: "dataset",
          phase: "facts",
          code: read?.problem.code ?? "facts-missing",
          reason: read?.problem.reason ?? "facts gave no answer",
        },
      };
    } else if (read && "facts" in read) {
      const graded = info.key.draft
        ? { entries: [] }
        : await gradeTrial({
            info,
            facts: read.facts,
            ...(record.runFacts ? { runFacts: record.runFacts } : {}),
            stages: record.stages ?? {},
            result: record.result ?? null,
            caseDir: folders.dir,
            scratch: folders.scratch,
            kept: join(dir, "kept"),
            work: folders.parent,
            env: definedOf(withoutCallingSession(lab.env)),
            params,
            expect: Object.keys(info.key.expect ?? {}).length > 0,
            ...(answer ? { answer: true } : {}),
            graders: lab.graders.filter((g) => !g.onDemand),
            deciders: decidersOf(info.key, lab.graders),
          });
      score = {
        kind: SCORE_KIND,
        at,
        facts: read.facts,
        entries: "entries" in graded ? graded.entries : [],
        ...("errored" in graded
          ? {
              errored: {
                by: "dataset" as const,
                phase: "facts" as const,
                ...(graded.errored.code ? { code: graded.errored.code } : {}),
                reason: graded.errored.reason,
              },
            }
          : {}),
      };
    }
    const final = { ...record, ...(errored ? { errored } : {}) };
    writeTrial(dir, final);
    if (score) appendScore(dir, score);
    return { record: gradedRecord(final, score ? [score] : []), ...(score ? { score } : {}), dir };
  } finally {
    rmSync(folders.parent, { recursive: true, force: true });
    rmSync(trialFile, { force: true });
  }
}

/**
 * An answer trial whose run had an agent: its `answer` ran what it was to stand in for. Turns in
 * the logs, or agents and models in the run's accounting; the record can't tell `setup`'s from
 * `answer`'s, so it says both.
 */
function answerAgents(
  turns: readonly { kind: string }[],
  accounting: { totals: { agents: number }; byModel: readonly { model: string }[] } | undefined,
): Errored | undefined {
  const n = turns.filter((t) => t.kind === "turn").length;
  const agents = accounting?.totals.agents ?? 0;
  const models = accounting?.byModel.map((m) => m.model) ?? [];
  if (n === 0 && agents === 0 && models.length === 0) return undefined;
  const took =
    n > 0
      ? `took ${n} agent turn${n === 1 ? "" : "s"}`
      : agents > 0
        ? `opened ${agents} agent${agents === 1 ? "" : "s"}`
        : `used ${models.join(", ")}`;
  return {
    by: "dataset",
    phase: "answer",
    code: "answer-agents",
    reason: `the known answer ${took}, in setup or answer: setup's answer applies the answer to the case's world, with no agent`,
  };
}

/** How long each stage the run ran took; a stage stubbed or reused ran no work of its own. */
function stageTimes(
  stages: readonly { stage: string; source: string; spanMs: number; provided?: true }[] | undefined,
  given: readonly string[] = [],
): { stageMs?: Record<string, number> } {
  // A stage the case stubbed ran through the engine too, its work only handing the value back.
  const ran = (stages ?? []).filter(
    (s) => s.source === "ran" && !s.provided && !given.includes(s.stage),
  );
  if (ran.length === 0) return {};
  return { stageMs: Object.fromEntries(ran.map((s) => [s.stage, s.spanMs])) };
}

export function definedOf(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

function findRunDir(runRoot: string, id: string): string | undefined {
  if (!existsSync(runRoot)) return undefined;
  for (const path of new Bun.Glob(`*/${id}`).scanSync({ cwd: runRoot, onlyFiles: false })) {
    return join(runRoot, path);
  }
  return undefined;
}

function jsonLines(file: string): object[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .flatMap((line) => {
      if (line.trim() === "") return [];
      try {
        const value = JSON.parse(line);
        return value && typeof value === "object" ? [value as object] : [];
      } catch {
        return [];
      }
    });
}

/** The agents a run opened, and every agent its sessions and turns name. */
function readAgents(runDir: string): { opened: OpenedAgent[]; named: string[] } {
  const opened: OpenedAgent[] = [];
  const named: string[] = [];
  for (const raw of jsonLines(join(runDir, "log.jsonl"))) {
    const line = runLogLine(raw);
    if (!line) continue;
    if (line.kind === "agent-opened") {
      if (line.caller) continue;
      opened.push({
        agent: line.agent,
        harness: line.harness,
        ...(line.sandbox ? { sandbox: line.sandbox } : {}),
        ...(line.domains ? { domains: line.domains } : {}),
      });
    } else if (line.kind === "turn" || line.kind === "compact") {
      named.push(line.agent);
    }
  }
  for (const raw of jsonLines(join(runDir, "run.jsonl"))) {
    const line = raw as { kind?: unknown; agent?: unknown };
    if (line.kind === "session" && typeof line.agent === "string") named.push(line.agent);
  }
  return { opened, named };
}

/** The run record's sandboxes, and any its `sandbox-opened` lines have that it lacks. */
function sandboxesOf(
  runDir: string,
  recorded: readonly SandboxRecord[] | undefined,
): Pick<SandboxRecord, "key" | "provider" | "spec">[] {
  const byKey = new Map<string, Pick<SandboxRecord, "key" | "provider" | "spec">>();
  for (const raw of jsonLines(join(runDir, "log.jsonl"))) {
    const line = runLogLine(raw);
    if (line?.kind === "sandbox-opened") byKey.set(line.key, line);
  }
  for (const sandbox of recorded ?? []) byKey.set(sandbox.key, sandbox);
  return [...byKey.values()];
}
