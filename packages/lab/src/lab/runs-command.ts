import { basename } from "node:path";
import { type LabRuns, LabRunsSchema, RUNS_KIND } from "../format/output";
import type { RunRecord } from "../format/records";
import { checkSchema, describeProblems } from "../shared/validate";
import { type Context, loadDataset, workspaceOf } from "./command-context";
import { graderSpecs } from "./dataset";
import { bestSoFarOf, loopIdOf, readLoopFolders, readTries } from "./loop";
import { caseRow } from "./outcome";
import { barsOf, type CaseBar } from "./runs";
import { readRunRecord, readTrials, runIds, type StoredTrial, UnreadableRecord } from "./store";
import { plural } from "./text";
import type { CaseWorkspace } from "./workspace";

type Listed =
  | { at: string; run: LabRuns["runs"][number] }
  | { at: string; loop: LabRuns["loops"][number] }
  | { at: string; unread: LabRuns["unread"][number]; dataset?: string };

/** `runs`: the store's runs and loops, newest first, and any run whose records don't read. */
export function runs(context: Context): number {
  const workspace = workspaceOf(context);
  const only = context.options.dataset;
  const bars = barsBy(context, workspace);
  const listed: Listed[] = [];
  for (const id of runIds(workspace.store)) {
    let run: RunRecord | undefined;
    let trials: StoredTrial[] = [];
    try {
      run = readRunRecord(workspace.store, id);
      if (run) trials = readTrials(workspace.store, id);
    } catch (error) {
      if (!(error instanceof UnreadableRecord)) throw error;
      // "{file} is not valid:" then its problems: the file's name and the first problem do.
      const [head = "", first] = (error as Error).message.split("\n");
      const why = `${basename(head.replace(/ is not valid:$/, ""))}${first ? `: ${first.trim()}` : ""}`;
      if (!run || run.dataset === only || only === undefined) {
        listed.push({ at: id, unread: { id, why }, ...(run ? { dataset: run.dataset } : {}) });
      }
      continue;
    }
    // A loop's runs are its report's.
    if (!run || run.loop !== undefined) continue;
    if (only !== undefined && run.dataset !== only) continue;
    listed.push({ at: id, run: runOf(run, trials, bars(run.dataset)) });
  }
  for (const found of readLoopFolders(workspace.store)) {
    if ("unread" in found) {
      // A loop from before its entry, or broken: listed with why, never in the way.
      if (only === undefined) {
        const id = basename(found.dir);
        listed.push({ at: id.slice(id.indexOf("-") + 1), unread: { id, why: found.unread } });
      }
      continue;
    }
    const { dir, loop } = found;
    if (only !== undefined && loop.dataset !== only) continue;
    const tries = readTries(dir);
    listed.push({
      // A loop sorts among runs by when it started, as a run's id does.
      at: loopIdOf(loop).slice(loop.name.length + 1),
      loop: {
        id: loopIdOf(loop),
        name: loop.name,
        dataset: loop.dataset,
        started: loop.started,
        tries: tries.length,
        kept: bestSoFarOf(tries),
      },
    });
  }
  listed.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  if (context.options.json) {
    const json: LabRuns = {
      kind: RUNS_KIND,
      runs: listed.flatMap((l) => ("run" in l ? [l.run] : [])),
      loops: listed.flatMap((l) => ("loop" in l ? [l.loop] : [])),
      unread: listed.flatMap((l) => ("unread" in l ? [l.unread] : [])),
    };
    const checked = checkSchema(LabRunsSchema, json);
    if (!checked.ok) throw new Error(describeProblems("runs --json", checked.problems));
    context.stdout(JSON.stringify(json, null, 2));
    return 0;
  }
  const unread = listed.flatMap((l) => ("unread" in l ? [l.unread.id] : []));
  const lines = listed.flatMap((l) => {
    if ("unread" in l) return [];
    if ("loop" in l) {
      const { id, dataset, tries, kept } = l.loop;
      return `${id}  ${dataset}  loop, ${tries} ${tries === 1 ? "try" : "tries"}, ${kept === 0 ? "keeps the start" : `keeps try ${kept}`}`;
    }
    const { id, dataset, cases, trials, columns, state, stopped, verdicts } = l.run;
    const counted = (["passed", "failed", "flaky", "unclear", "knownFailing", "none"] as const)
      .filter((v) => (verdicts[v] ?? 0) > 0)
      .map(
        (v) =>
          `${v === "none" ? "no verdict" : v === "knownFailing" ? "known failing" : v} ${verdicts[v]}`,
      );
    return [
      `${id}  ${dataset}  ${plural(cases, "case")}, ${plural(trials, "trial")}${columns > 1 ? ` in ${columns} columns` : ""}`,
      state === "broke" ? "the lab broke" : stopped ? STOPS[stopped] : state,
      ...(counted.length > 0 ? [counted.join(" · ")] : []),
    ].join("  ");
  });
  // Nearly always an older lab's records: the count is enough here, --json names each and why.
  if (unread.length > 0) {
    lines.push(
      `${unread.length === 1 ? "1 run or loop" : `${unread.length} runs or loops`} whose records don't read, left out: older records this lab won't read, in ${workspace.store} (--json names them)`,
    );
  }
  context.stdout(
    lines.length > 0
      ? lines.join("\n")
      : `no runs yet${only ? ` of ${only}` : ""}: awf-lab run makes one`,
  );
  return 0;
}

/** Each dataset's bars as its keys say now, read once; the default bars for one that doesn't read. */
function barsBy(
  context: Context,
  workspace: CaseWorkspace,
): (dataset: string) => ReadonlyMap<string, CaseBar> {
  const read = new Map<string, ReadonlyMap<string, CaseBar>>();
  return (dataset) => {
    let bars = read.get(dataset);
    if (!bars) {
      try {
        const { info, cases } = loadDataset(context, workspace, dataset, "all");
        bars = barsOf(info, cases, graderSpecs(info));
      } catch {
        bars = new Map();
      }
      read.set(dataset, bars);
    }
    return bars;
  };
}

/** How a stopped run is said: as its report says it. */
const STOPS: Record<NonNullable<RunRecord["stopped"]>, string> = {
  budget: "stopped at --budget",
  compare: "stopped by the comparison",
  precondition: "stopped on preconditions",
  stage: "stopped: a stage never entered",
};

/** A run's line in the list, its verdicts as its report counts them. */
function runOf(
  run: RunRecord,
  trials: readonly StoredTrial[],
  bars: ReadonlyMap<string, CaseBar>,
): LabRuns["runs"][number] {
  const verdicts: LabRuns["runs"][number]["verdicts"] = {};
  for (const { case: name, trials: asked } of run.asked) {
    const bar = bars.get(name) ?? { pass: "all", knownFailing: false, tags: [] };
    const own = trials.filter((t) => t.record.case === name && t.record.column === 0);
    const row = caseRow(name, own, asked, bar.pass, bar.knownFailing, [], bar.deciders);
    const verdict = row.knownFailing ? "knownFailing" : (row.tally.verdict ?? "none");
    verdicts[verdict] = (verdicts[verdict] ?? 0) + 1;
  }
  return {
    id: run.id,
    dataset: run.dataset,
    cases: run.asked.length,
    trials: trials.length,
    columns: run.columns.length,
    state: run.broke ? "broke" : run.finished ? "finished" : "partial",
    ...(run.stopped && !run.broke ? { stopped: run.stopped } : {}),
    verdicts,
  };
}
