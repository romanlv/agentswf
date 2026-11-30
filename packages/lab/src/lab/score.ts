import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { FactsProblem } from "../env/facts";
import { type GraderEntry, SCORE_KIND } from "../format/records";
import type { Fact } from "../format/settings";
import { type CaseInfo, type DatasetInfo, folderDigest } from "./dataset";
import { type FactsReader, recordOf } from "./facts";
import { buildCase, makeTrialFolders } from "./folders";
import {
  decidersOf,
  EXPECT_VERSION,
  expectDigestOf,
  expectGivenOf,
  failsIn,
  givenFor,
  gradeTrial,
  keyFor,
  type LabGrader,
  previousFrom,
  staleBecause,
} from "./grading";
import { gradingSpend, newestEntries } from "./outcome";
import { appendScore, inputDirOf, keepInput, type StoredTrial } from "./store";
import { median, usd } from "./text";

/** One trial to grade again, and with what. */
export type ScoreItem = {
  trial: StoredTrial;
  info: CaseInfo;
  deciders: ReadonlySet<string>;
  expect: boolean;
  /** The graders to grade it with again, in `grading.ts`'s order. */
  graders: LabGrader[];
  /** Those of `graders` that run agents and follow one graded again: they run only if it passes. */
  maybe: LabGrader[];
  /** The facts `grading.ts`'s `facts` reads off the trial's record now, or why it couldn't. */
  facts: { facts: Record<string, Fact> } | { problem: FactsProblem };
};

export type ScorePlan = {
  items: ScoreItem[];
  /** Every grader's name, in `grading.ts`'s order: the order standing grades are read in. */
  order: string[];
  /** Trials whose case changed since they ran: graded again only by running them again. */
  changed: StoredTrial[];
  /** Grades per grader that will be made, and those that depend on the graders before them. */
  counts: Map<string, number>;
  maybe: Map<string, number>;
  /** The costly graders' estimate, from their earlier grades; `upTo` with the maybes too. */
  estimate?: number;
  upTo?: number;
  /** A costly grader with no earlier grade to price it by. */
  unpriced: string[];
};

const add = (map: Map<string, number>, name: string) => map.set(name, (map.get(name) ?? 0) + 1);

/**
 * What `score` would grade again: on each trial graders run on (not leaked, errored, failed by
 * the workflow, or a draft's), each grader whose grade no longer stands (`staleBecause`); and a
 * grader skipped before, once no grader before it fails the trial. A trial whose built case no
 * longer matches its `input` digest is left for a new run. The graders are every one not marked
 * `manual`, and `expect`, as a run's reused trials and a plain `score` grade them, unless `only`
 * names them. Facts are read off each trial's record again first, so a grader given facts
 * grades again once they change; a trial whose facts can't be read errors each grader that reads
 * them.
 */
export async function regradePlan(args: {
  trials: readonly StoredTrial[];
  /** Where each built case is kept, for the graders to read. */
  store: string;
  info: DatasetInfo;
  cases: readonly CaseInfo[];
  /** The dataset's graders, whose grades decide per case. */
  graders: readonly LabGrader[];
  tmp: string;
  /** The grader `--grader` names, and whether `expect` is graded again with it. */
  only?: { graders: readonly LabGrader[]; expect: boolean };
  /** `grading.ts`'s `facts`. */
  facts: FactsReader;
}): Promise<ScorePlan> {
  const chosen = args.only?.graders ?? args.graders.filter((g) => !g.manual);
  const order = args.graders.map((g) => g.name);
  const before = (a: string, b: string) => a === "expect" || order.indexOf(a) < order.indexOf(b);
  const expectAgain = args.only?.expect ?? true;
  const byName = new Map(args.cases.map((c) => [c.name, c]));
  const items: ScoreItem[] = [];
  const changed: StoredTrial[] = [];
  const inputs = new Map<string, string>();
  const scratch = mkdtempSync(join(args.tmp, "awf-lab-score-plan-"));
  /** Each case built once, as a trial would see it, for its digest. */
  const inputOf = (info: CaseInfo) => {
    let digest = inputs.get(info.name);
    if (digest === undefined) {
      const built = join(scratch, String(inputs.size));
      mkdirSync(built);
      buildCase(args.info.dataDir, info, built);
      digest = folderDigest(built);
      // A run read from committed records has no built case yet: this one is it, if unchanged.
      keepInput(args.store, digest, built);
      rmSync(built, { recursive: true, force: true });
      inputs.set(info.name, digest);
    }
    return digest;
  };
  try {
    const candidates: { trial: StoredTrial; info: CaseInfo }[] = [];
    for (const trial of args.trials) {
      const { record } = trial;
      const info = byName.get(record.case);
      if (!info || info.key.draft) continue;
      // A trial whose grading couldn't start, `facts` or `expect`, is graded again: `grading.ts`
      // may be fixed since.
      const errored = record.errored && record.errored.phase !== "facts";
      if (record.leaked || errored || record.workflowError || record.stopped !== undefined)
        continue;
      if (inputOf(info) !== record.input) {
        changed.push(trial);
        continue;
      }
      candidates.push({ trial, info });
    }
    const read = await args.facts(
      candidates.map((c) => recordOf(c.trial.record)),
      scratch,
    );
    for (const [i, { trial, info }] of candidates.entries()) {
      const facts = read[i] ?? {
        problem: { code: "facts-missing" as const, reason: "facts gave no answer" },
      };
      const deciders = decidersOf(info.key, args.graders);
      const newest = new Map(newestEntries(trial.scores).map((e) => [e.grader, e]));
      const graders = chosen.filter((g) => g.appliesTo?.(info.key) ?? true);
      if ("problem" in facts) {
        // Grading can't start: `score` keeps why, unless it says so already.
        const said = trial.record.errored;
        if (said?.code !== facts.problem.code || said?.reason !== facts.problem.reason) {
          items.push({ trial, info, deciders, expect: false, graders: [], maybe: [], facts });
        }
        continue;
      }
      // Grading errored before: every grade is made again, on the facts as they are now.
      const errorBefore = trial.record.errored?.phase === "facts";
      const expect =
        expectAgain &&
        deciders.has("expect") &&
        (errorBefore ||
          staleBecause(
            newest.get("expect"),
            expectDigestOf(info.key),
            EXPECT_VERSION,
            undefined,
            expectGivenOf(facts.facts, trial.record.runFacts),
          ) !== undefined);
      const stale = (g: LabGrader) =>
        errorBefore ||
        staleBecause(
          newest.get(g.name),
          keyFor(g, info),
          g.version,
          g.agent,
          givenFor(g, facts.facts),
        ) !== undefined;
      const again: LabGrader[] = [];
      const maybe: LabGrader[] = [];
      for (const g of graders) {
        const entry = newest.get(g.name);
        if (!entry?.skipped && !stale(g)) continue;
        // Graded again before this one, so whether it runs is known only once they are.
        const earlier = [...(expect ? ["expect"] : []), ...again.map((a) => a.name)];
        const standing = [...newest.values()].filter(
          (e) => !earlier.includes(e.grader) && e.grader !== g.name && before(e.grader, g.name),
        );
        // Skipped again while what stands before it fails the trial: nothing new to say.
        if (entry?.skipped && earlier.length === 0 && failsIn(standing, deciders)) continue;
        again.push(g);
        if (g.costly && earlier.length > 0) maybe.push(g);
      }
      if (expect || again.length > 0) {
        items.push({ trial, info, deciders, expect, graders: again, maybe, facts });
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const counts = new Map<string, number>();
  const maybeCounts = new Map<string, number>();
  for (const item of items) {
    // A trial whose facts can't be read is graded by nothing: `score` keeps why.
    if ("problem" in item.facts) add(counts, "facts");
    if (item.expect) add(counts, "expect");
    for (const g of item.graders) add(item.maybe.includes(g) ? maybeCounts : counts, g.name);
  }
  let estimate: number | undefined;
  let upTo: number | undefined;
  const unpriced: string[] = [];
  for (const grader of chosen.filter((g) => g.costly)) {
    const sure = counts.get(grader.name) ?? 0;
    const unsure = maybeCounts.get(grader.name) ?? 0;
    if (sure + unsure === 0) continue;
    const each = median(
      args.trials.flatMap((t) =>
        t.scores.flatMap((s) =>
          s.entries.flatMap((e) =>
            e.grader === grader.name && e.estimate !== undefined && !e.skipped ? [e.estimate] : [],
          ),
        ),
      ),
    );
    if (each === undefined) {
      unpriced.push(grader.name);
      continue;
    }
    estimate = (estimate ?? 0) + each * sure;
    upTo = (upTo ?? 0) + each * (sure + unsure);
  }
  return {
    items,
    order,
    changed,
    counts,
    maybe: maybeCounts,
    ...(estimate !== undefined ? { estimate } : {}),
    ...(upTo !== undefined && upTo !== estimate ? { upTo } : {}),
    unpriced,
  };
}

/** The plan in lines, for the operator. */
export function describePlan(plan: ScorePlan, run: string): string {
  const lines: string[] = [];
  if (plan.items.length === 0) lines.push(`nothing to grade: every grade in run ${run} is current`);
  else {
    const graders = [
      ...[...plan.counts].map(([name, n]) => `${name} ×${n}`),
      ...[...plan.maybe].map(([name, n]) => `${name} ×${n} if the graders before it now pass`),
    ].join(", ");
    lines.push(
      `score run ${run}: ${plan.items.length} trial${plan.items.length === 1 ? "" : "s"} · ${graders}`,
    );
    const priced = [
      ...(plan.estimate !== undefined ? [`est. ${usd(plan.estimate)}`] : []),
      ...(plan.upTo !== undefined ? [`up to ${usd(plan.upTo)}`] : []),
    ];
    if (priced.length > 0) {
      lines.push(
        `from earlier grades: ${priced.join(", ")}${plan.unpriced.length > 0 ? `; ${plan.unpriced.join(", ")} unpriced` : ""}`,
      );
    } else if (plan.unpriced.length > 0) {
      lines.push(`${plan.unpriced.join(", ")}: no earlier grade to price by`);
    }
  }
  if (plan.changed.length > 0) {
    const names = [...new Set(plan.changed.map((t) => t.record.case))];
    lines.push(
      `${plan.changed.length} trial${plan.changed.length === 1 ? "" : "s"} left: the case changed since it ran; run it again: awf-lab run --cases ${names.join(",")}`,
    );
  }
  return lines.join("\n");
}

export type ScoreDone = {
  /** Grades written, by grader. */
  graded: Map<string, number>;
  /** Grades that errored, by grader. */
  errored: Map<string, number>;
  estimate: number;
  /** Stopped at the budget before a costly grader. */
  stopped: boolean;
};

/** Grades each planned trial again and appends one score record per trial graded. */
export async function runScore(args: {
  plan: ScorePlan;
  tmp: string;
  run: string;
  store: string;
  env: Record<string, string>;
  budget?: number;
  /** Trials graded at once; 1 unless the local file or `--concurrency` says. */
  atOnce?: number;
  now: () => Date;
  progress?: (line: string) => void;
}): Promise<ScoreDone> {
  const graded = new Map<string, number>();
  const errored = new Map<string, number>();
  let estimated = 0;
  let stopped = false;
  const cost = (entries: readonly GraderEntry[]) => gradingSpend([{ entries }]);
  const gradeOne = async (item: ScorePlan["items"][number]): Promise<void> => {
    const { trial, info } = item;
    const newest = new Map(newestEntries(trial.scores).map((e) => [e.grader, e]));
    const graders = item.graders;
    const regrading = new Set([...(item.expect ? ["expect"] : []), ...graders.map((g) => g.name)]);
    const standing = [...newest.values()].filter((e) => !regrading.has(e.grader));
    const byName = new Map(graders.map((g) => [g.name, g]));
    if ("problem" in item.facts) {
      const { code, reason } = item.facts.problem;
      appendScore(trial.dir, {
        kind: SCORE_KIND,
        at: args.now().toISOString(),
        entries: [],
        errored: { by: "dataset", phase: "facts", code, reason },
      });
      add(errored, "facts");
      args.progress?.(`  ${trial.record.case} ${trial.record.trial}: facts errored: ${reason}`);
      return;
    }
    const facts = item.facts.facts;
    const work = makeTrialFolders(args.tmp, args.run).parent;
    try {
      const result = await gradeTrial({
        info,
        facts,
        ...(trial.record.runFacts ? { runFacts: trial.record.runFacts } : {}),
        stages: trial.record.stages ?? {},
        result: trial.record.result ?? null,
        caseDir: inputDirOf(args.store, trial.record.input),
        scratch: null,
        kept: join(trial.dir, "kept"),
        work,
        env: args.env,
        params: trial.record.params,
        expect: item.expect,
        graders,
        deciders: item.deciders,
        standing,
        order: args.plan.order,
        previousOf: (name) => {
          const grader = byName.get(name);
          return previousFrom(
            newest.get(name),
            grader?.version,
            grader?.agent,
            grader ? givenFor(grader, facts) : undefined,
          );
        },
        mayContinue: (made) => args.budget === undefined || estimated + cost(made) < args.budget,
      });
      if ("errored" in result) {
        appendScore(trial.dir, {
          kind: SCORE_KIND,
          at: args.now().toISOString(),
          facts,
          entries: [],
          errored: { by: "dataset", phase: "facts", ...result.errored },
        });
        add(errored, "expect");
        args.progress?.(
          `  ${trial.record.case} ${trial.record.trial}: expect errored: ${result.errored.reason}`,
        );
        return;
      }
      // A grader skipped again over a skip says nothing new.
      const entries = result.entries.filter((e) => !(e.skipped && newest.get(e.grader)?.skipped));
      // Facts read clean after grading errored: the score says so, even with no grade new.
      if (entries.length > 0 || trial.record.errored?.phase === "facts") {
        appendScore(trial.dir, { kind: SCORE_KIND, at: args.now().toISOString(), facts, entries });
      }
      for (const entry of entries) {
        if (entry.skipped) continue;
        add(entry.errored ? errored : graded, entry.grader);
      }
      estimated += cost(entries);
      const said = entries.map(
        (e) =>
          `${e.grader} ${e.errored ? `errored: ${e.errored.reason}` : e.skipped ? "skipped" : (e.verdict ?? e.notApplies ?? "graded")}`,
      );
      args.progress?.(
        `  ${trial.record.case} ${trial.record.trial}: ${said.join(", ") || "nothing new"}`,
      );
      if ("stopped" in result && result.stopped) stopped = true;
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  };
  // Stops starting trials once the budget stopped one; the ones grading finish.
  const atOnce = args.atOnce ?? 1;
  const items = [...args.plan.items];
  const running = new Set<Promise<void>>();
  let failure: { error: unknown } | undefined;
  for (;;) {
    while (!failure && !stopped && running.size < atOnce && items.length > 0) {
      const grading: Promise<void> = gradeOne(items.shift()!)
        .catch((error) => {
          failure ??= { error };
        })
        .finally(() => running.delete(grading));
      running.add(grading);
    }
    if (running.size === 0) break;
    await Promise.race(running);
  }
  if (failure) throw failure.error;
  return { graded, errored, estimate: estimated, stopped };
}
