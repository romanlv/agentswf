import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import type { Room } from "../env/compare";
import {
  FINAL_KIND,
  type Final,
  FinalSchema,
  type Hypothesis,
  LOOP_KIND,
  type Loop,
  LoopSchema,
  PROPOSAL_KIND,
  type Proposal,
  ProposalSchema,
  SPREAD_KIND,
  type Spread,
  SpreadSchema,
  TRY_KIND,
  type Try,
  TrySchema,
} from "../format/loop";
import type { ComparedMetric } from "../shared/compare";
import { checkSchema, describeProblems } from "../shared/validate";
import type { CaseInfo } from "./dataset";
import {
  ALWAYS_DENIED,
  branchCode,
  changedFiles,
  changeOf,
  commitTry,
  copyStart,
  outOfScope,
  outsideGit,
} from "./loop-code";
import { PRECONDITION_STOP } from "./outcome";
import { Refusal } from "./refusal";
import { usd } from "./text";
import type { CaseWorkspace } from "./workspace";

// The loop: a proposer changes a copy of the best version so far, the copy runs against it on the
// tuning cases until the dataset's `compare` stops it, and it becomes the best version so far only
// on `better`. Its code and records live in the store, `loops/{id}/`.

/** The entry's brief as the loop started with it, beside `loop.json`. */
export const BRIEF_FILE = "brief.md";

/** A try's own change against its parent's code, beside its records. */
export const CHANGE_FILE = "change.patch";

/** The trials not the workflow's a try lists for a person, at most; the report has the rest. */
const OTHERS_SHOWN = 10;

/** The start run twice before the first try, beside `loop.json`. */
export const SPREAD_FILE = "spread.json";

/** How many tries in a row that kept nothing stop a loop's command: the stall a person should look at. */
export const STALL = 3;

/**
 * A loop's id, as `runs` lists it and `report --loop` takes it: its name and when it started, as
 * `desk-20261129-101112`.
 */
export const loopIdOf = (loop: Pick<Loop, "name" | "started">) =>
  `${loop.name}-${loop.started.replace(/[-:]/g, "").replace("T", "-").slice(0, 15)}`;

export type LoopFolder = { dir: string; loop: Loop } | { dir: string; unread: string };

/**
 * Every loop folder of the store, oldest first: its loop, or why its `loop.json` doesn't read, as
 * one from before the loop's entry doesn't.
 */
export function readLoopFolders(store: string): LoopFolder[] {
  const root = join(store, "loops");
  if (!existsSync(root)) return [];
  const found = readdirSync(root).flatMap((name): LoopFolder[] => {
    const dir = join(root, name);
    if (!existsSync(join(dir, "loop.json"))) return [];
    try {
      return [{ dir, loop: readLoop(dir)! }];
    } catch (error) {
      const first = (error as Error).message.split("\n")[1]?.trim();
      return [{ dir, unread: `loop.json${first ? `: ${first}` : " doesn't read"}` }];
    }
  });
  const at = (f: LoopFolder) => ("loop" in f ? f.loop.started : "");
  return found.sort((a, b) => (at(a) < at(b) ? -1 : 1));
}

/** Every loop in the store that reads, oldest first. */
export const readLoops = (store: string): { dir: string; loop: Loop }[] =>
  readLoopFolders(store).flatMap((f) => ("loop" in f ? [f] : []));

/** The newest loop of a name, which `loop run`, `final` and `patch` act on. */
export const newestLoop = (store: string, name: string) =>
  readLoops(store)
    .filter((l) => l.loop.name === name)
    .at(-1);

export const loopDirOf = (store: string, id: string) => join(store, "loops", id);

/** The tuning cases in the loop's seeded order: by a digest of the loop's name and each case's. */
function seededOrder(name: string, cases: readonly string[]): string[] {
  const rank = (c: string) => createHash("sha256").update(`${name}\0${c}`).digest("hex");
  return [...cases].sort((a, b) => (rank(a) < rank(b) ? -1 : 1));
}

const writeJson = (file: string, value: unknown, flag = "w") =>
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { flag });

function readChecked<T>(file: string, schema: Parameters<typeof checkSchema>[0]): T {
  const value = JSON.parse(readFileSync(file, "utf8"));
  const checked = checkSchema(schema, value);
  if (!checked.ok) throw new Error(describeProblems(file, checked.problems));
  return checked.value as T;
}

export function readLoop(dir: string): Loop | undefined {
  const file = join(dir, "loop.json");
  return existsSync(file) ? readChecked<Loop>(file, LoopSchema) : undefined;
}

export function readTries(dir: string): Try[] {
  const root = join(dir, "tries");
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((entry) => existsSync(join(root, entry, "try.json")))
    .map((entry) => readChecked<Try>(join(root, entry, "try.json"), TrySchema))
    .sort((a, b) => a.n - b.n);
}

/** The start run twice before the first try, if it ran or was skipped. */
export function readSpread(dir: string): Spread | undefined {
  const file = join(dir, SPREAD_FILE);
  return existsSync(file) ? readChecked<Spread>(file, SpreadSchema) : undefined;
}

export function readFinals(dir: string): Final[] {
  const root = join(dir, "finals");
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readChecked<Final>(join(root, f), FinalSchema))
    .sort((a, b) => a.k - b.k);
}

/** The code of try `n`, or the start's for 0. */
export const codeOf = (dir: string, n: number) =>
  n === 0 ? join(dir, "start") : join(dir, "tries", String(n), "code");

/**
 * The version a loop's code runs under, in place of `target.ts`'s: the loop's own id of it, the
 * start's from the loop's name and when it started, a try's with its number. A loop started again
 * has another, so it shares no trial with the one before it.
 */
export const loopVersionOf = (loop: Pick<Loop, "name" | "started">, n: number) =>
  `loop ${loop.name} ${loop.started}${n === 0 ? "" : ` try ${n}`}`;

/** Try `n`'s code, or the start's for 0, as a column of a run. */
const columnOf = (loop: Loop, dir: string, n: number) => ({
  dir: codeOf(dir, n),
  version: loopVersionOf(loop, n),
});

/** The best version so far: the last kept try, or the start. */
export const bestSoFarOf = (tries: readonly Try[]) =>
  tries.filter((t) => t.outcome === "kept").at(-1)?.n ?? 0;

/** What a try's run gave the loop: its run, how it ended, the decision on the second column. */
export type TryRun = {
  labRun: string;
  /**
   * `budget`, the cap stopped it; `compare`, the comparison did; `precondition`, the environment;
   * `stage`, a case named a stage its run never entered.
   */
  stopped?: "budget" | "compare" | "precondition" | "stage";
  /** Under a precondition stop, the last trial's: `"{what}" failed: {message}`. */
  precondition?: string;
  /** Under a stage stop, the trial's reason. */
  stage?: string;
  decision?:
    | {
        decision: string;
        stop: boolean;
        reason: string;
        /** The comparison's metrics, the second column's minus the first's. */
        metrics?: readonly ComparedMetric[];
      }
    | { error: string };
  /** The estimates of its own trials and grades, not those it reused. */
  estimate: number;
};

/** A case that came out differently between a run's two columns, each one's passes. */
export type Differed = { case: string; a: string; b: string };

/** What the loop is given to run trials and its proposer: `loop-command.ts` binds these to `run`. */
export type LoopDeps = {
  /** The cases in `order` on these folders, the reference first, under a cap; `stop` per case. */
  runFolders(args: {
    /** Each folder with the loop's id of its code, its version. */
    folders: readonly { dir: string; version: string }[];
    order: readonly string[];
    budget: number;
    stopOnDecision: boolean;
    holdout?: boolean;
    /** Called with the run's id as it starts, before any trial. */
    started?: (runId: string) => void;
  }): Promise<TryRun>;
  /** What these runs' own trials and their grades are estimated at, from the store's records. */
  estimatedIn(runIds: readonly string[]): number;
  /**
   * The known good records of these cases, those that have one, graded with no trial: the cases
   * whose record failed, and a line each. Undefined when none has one.
   */
  checkGood(args: {
    cases: readonly string[];
  }): Promise<{ failing: string[]; lines: string[] } | undefined>;
  /** The cases of a two-column run that came out differently between its columns. */
  differed(runId: string): Differed[];
  /**
   * What the dataset's comparison says of a run of the start, every column of it the start's: how
   * many cases a try could still win, and how many it must. Undefined when it can't tell.
   */
  room(runId: string): Promise<Room | undefined>;
  /**
   * The feedback of a run's column, for the proposer's bundle: the trials whose outcome is the
   * workflow's. `others` are the rest, a line each, for a person.
   */
  feedback(runId: string, column: number): { trials: unknown[]; others: string[] };
  /** The proposer, in the box: its answer and its estimate. */
  propose(args: {
    tryDir: string;
    code: string;
    bundle: string;
    proposer: string;
  }): Promise<{ hypothesis?: Hypothesis; why?: string; estimate: number; runId?: string }>;
  /** Waits while a plan window the loop draws on is nearly used. */
  waitForAllowance(): Promise<void>;
  /** The comparison's version, from `grading.ts`, as a loop records it. */
  comparison: string;
  log(line: string): void;
  now(): Date;
};

export type LoopRequest = {
  name: string;
  dir: string;
  top: string;
  workspace: CaseWorkspace;
  /** The tuning cases: those the entry picks of the cases the dataset doesn't hold out. */
  tuning: readonly CaseInfo[];
  holdout: readonly string[];
  tries: number;
  /** This command's cap on its estimates: a loop keeps none of its own. */
  budget: number;
  /** What the entry says now; a new loop records it, and a resumed one was checked against it. */
  definition: LoopDefinition;
  /** The entry's brief, which a new loop copies. */
  briefFile: string;
  /** The project in a copy, the folder holding `evals/`, which `edit`'s globs are relative to. */
  project: string;
  from: { path: string; commit: string | null; dirty: boolean };
  /** A new loop's start, which its id and folder are named by. */
  started: string;
};

/** What a loop's entry said, as its record keeps it: a resume is refused one that differs. */
export type LoopDefinition = Pick<
  Loop,
  "dataset" | "brief" | "edit" | "proposer" | "trials" | "params" | "cases" | "tags" | "spread"
>;

/** The fields of the definition, in the order a refusal names them. */
const DEFINITION_FIELDS = [
  "dataset",
  "brief",
  "edit",
  "proposer",
  "trials",
  "params",
  "cases",
  "tags",
  "spread",
] as const satisfies readonly (keyof LoopDefinition)[];

/** The fields of a loop's entry that differ now from what its record kept, each said. */
export function changedDefinition(loop: Loop, now: LoopDefinition): string[] {
  const said = (field: keyof LoopDefinition, value: unknown) =>
    value === undefined
      ? "none"
      : field === "edit"
        ? `allow ${(value as Loop["edit"]).allow.join(", ")}${(value as Loop["edit"]).deny.length > 0 ? ` · deny ${(value as Loop["edit"]).deny.join(", ")}` : ""}`
        : Array.isArray(value)
          ? value.join(", ") || "none"
          : String(value);
  return DEFINITION_FIELDS.flatMap((field) => {
    if (JSON.stringify(loop[field]) === JSON.stringify(now[field])) return [];
    if (field === "brief") return ["its brief"];
    return [`${field} ${said(field, loop[field])}, now ${said(field, now[field])}`];
  });
}

export type LoopOutcome = { exit: 0 | 1 | 3; why: string };

/**
 * These cases' known good records: one that fails is the case's to fix, and a loop's cases are
 * fixed, so the loop is refused. Free: no trial or agent runs, so nothing counts toward the cap.
 */
async function checkGood(deps: LoopDeps, cases: readonly string[], which: string): Promise<void> {
  const checked = await deps.checkGood({ cases });
  if (!checked) return;
  if (checked.failing.length > 0) {
    for (const line of checked.lines) deps.log(`  ${line}`);
    throw new Refusal(
      `the known good record of ${which} case ${checked.failing.join(", ")} fails: the case's to fix, and a loop's cases are fixed; awf-lab case check --cases ${checked.failing.join(",")} checks it again`,
    );
  }
  deps.log(`the known good records: ${checked.lines.join("; ")}`);
}

/** The loop as it stands, made or resumed; a resumed loop is refused what would judge tries apart. */
function startOrResume(request: LoopRequest, deps: LoopDeps): Loop {
  const { dir } = request;
  const loop = readLoop(dir);
  const tuning = seededOrder(
    request.name,
    request.tuning.map((c) => c.name),
  );
  if (loop) {
    const now = {
      holdout: JSON.stringify([...request.holdout].sort()),
      comparison: deps.comparison,
    };
    const then = {
      holdout: JSON.stringify(loop.holdout),
      comparison: loop.comparison,
    };
    const moved = (Object.keys(now) as (keyof typeof now)[]).filter((k) => now[k] !== then[k]);
    if (moved.length > 0) {
      throw new Refusal(
        `loop ${loop.name} was started with another ${moved.join(", ")}: a loop's tries are judged alike; loop run ${loop.name} --new starts another`,
      );
    }
    const present = new Set(tuning);
    const gone = loop.tuning.filter((name) => !present.has(name));
    if (gone.length > 0) {
      throw new Refusal(
        `loop ${loop.name}'s tuning case${gone.length === 1 ? "" : "s"} ${gone.join(", ")} ${gone.length === 1 ? "is" : "are"} no longer in ${loop.dataset}: a loop's tuning cases are fixed; restore ${gone.length === 1 ? "it" : "them"}, or loop run ${loop.name} --new starts another`,
      );
    }
    return loop;
  }
  if (existsSync(dir)) {
    throw new Refusal(
      `loop ${loopIdOf(request)} is already in the store: start it again in a second`,
    );
  }
  mkdirSync(dir, { recursive: true });
  copyFileSync(request.briefFile, join(dir, BRIEF_FILE));
  copyStart(request.top, codeOf(dir, 0), request.workspace);
  const made: Loop = {
    kind: LOOP_KIND,
    name: request.name,
    started: request.started,
    from: request.from,
    ...request.definition,
    tuning,
    holdout: [...request.holdout].sort(),
    comparison: deps.comparison,
  };
  writeJson(join(dir, "loop.json"), made, "wx");
  return made;
}

/**
 * What a loop's records are estimated at so far: its spread, every try decided and one cut short,
 * and every final check. `report --loop` gives it; a command's `--budget` counts only its own.
 */
export function loopEstimates(
  dir: string,
  estimatedIn: LoopDeps["estimatedIn"],
): { spread: number; tries: number; pending?: { n: number; estimate: number }; finals: number } {
  const deps = { estimatedIn } as Pick<LoopDeps, "estimatedIn">;
  const file = join(dir, SPREAD_FILE);
  const spread = existsSync(file) ? readChecked<Spread>(file, SpreadSchema) : undefined;
  const tries = readTries(dir);
  const n = tries.length + 1;
  const pending = tryLedger(join(dir, "tries", String(n)), deps).total();
  return {
    spread:
      spread && "estimate" in spread
        ? spread.estimate
        : tryLedger(join(dir, "spread"), deps).total(),
    tries: tries.reduce((sum, t) => sum + t.estimate.proposer + t.estimate.trials, 0),
    ...(pending > 0 ? { pending: { n, estimate: pending } } : {}),
    finals: readFinals(dir).reduce((sum, f) => sum + f.estimate, 0),
  };
}

/**
 * What a try is estimated at, kept as it goes so a cut loses none of it: the runs it started, in
 * `runs.json`, whose trials and grades the store's records price; and each proposer run's
 * estimate, in `proposer.jsonl`. Both sit outside what the proposer's box may write.
 */
function tryLedger(tryDir: string, deps: Pick<LoopDeps, "estimatedIn">) {
  const runsFile = join(tryDir, "runs.json");
  const proposerFile = join(tryDir, "proposer.jsonl");
  const runs = (): string[] =>
    existsSync(runsFile) ? (JSON.parse(readFileSync(runsFile, "utf8")) as string[]) : [];
  const proposer = () =>
    existsSync(proposerFile)
      ? readFileSync(proposerFile, "utf8")
          .split("\n")
          .filter(Boolean)
          .reduce((sum, line) => sum + (JSON.parse(line) as { usd: number }).usd, 0)
      : 0;
  const estimate = () => ({ proposer: proposer(), trials: deps.estimatedIn(runs()) });
  return {
    started(runId: string) {
      mkdirSync(tryDir, { recursive: true });
      writeJson(runsFile, [...new Set([...runs(), runId])]);
    },
    proposed(usd: number, runId?: string) {
      appendFileSync(proposerFile, `${JSON.stringify({ usd, ...(runId ? { runId } : {}) })}\n`);
    },
    estimate,
    total: () => {
      const { proposer, trials } = estimate();
      return proposer + trials;
    },
  };
}

export const digestOf = (bytes: Uint8Array) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/**
 * Tries until --tries, the cap or a stall. Each try: the best version so far runs on the tuning cases (its
 * trials reused where nothing changed), the proposer changes a copy of it from that feedback, the
 * change's scope is checked, and the copy runs against it case by case until `compare`
 * stops it. Every try is written once, so a loop resumes where it stopped, its estimates summed
 * from its own records.
 */
export async function runLoop(request: LoopRequest, deps: LoopDeps): Promise<LoopOutcome> {
  // A new loop's tuning cases are checked on their known good records before anything is written,
  // so a refused start leaves nothing behind; a resumed loop's, before its next step.
  const fresh = !readLoop(request.dir);
  if (fresh) {
    await checkGood(
      deps,
      request.tuning.map((c) => c.name),
      "tuning",
    );
  }
  const loop = startOrResume(request, deps);
  if (!fresh) await checkGood(deps, loop.tuning, "tuning");
  const { dir } = request;
  const byName = new Map(request.tuning.map((c) => [c.name, c]));
  // Every one is there: startOrResume refuses a loop whose tuning case is gone.
  const tuning = loop.tuning.map((name) => byName.get(name)!);
  const evals = relative(request.top, request.workspace.evals);
  const tries = readTries(dir);
  if (!fresh) deps.log(`loop ${loopIdOf(loop)} goes on`);
  // The budget is this command's: what the loop's records already hold is counted under it, so
  // the sums below run over the loop's whole history.
  const earlier = loopEstimates(dir, deps.estimatedIn);
  const cap = request.budget + earlier.spread + earlier.tries + (earlier.pending?.estimate ?? 0);
  let estimated = tries.reduce((sum, t) => sum + t.estimate.proposer + t.estimate.trials, 0);
  const capped = (what: string): LoopOutcome => ({
    exit: 3,
    why: `this command's estimates reach its --budget of ${usd(request.budget)}${what}: loop run ${loop.name} again goes on`,
  });
  const unready = (ran: TryRun, what: string): LoopOutcome => ({
    exit: 3,
    why: `${what} ${ran.labRun} stopped: ${PRECONDITION_STOP}: ${ran.precondition ?? "no trial says which"}; nothing decided: awf-lab loop run ${loop.name} again once it holds`,
  });
  // A stage never entered is the dataset's, and would be again in every run: nothing decided.
  const misnamed = (ran: TryRun, what: string): LoopOutcome => ({
    exit: 3,
    why: `${what} ${ran.labRun} stopped: ${ran.stage ?? "a stage the case named was never entered"}; nothing decided`,
  });
  const spreadFile = join(dir, SPREAD_FILE);
  const spreadLedger = tryLedger(join(dir, "spread"), deps);
  let spread = existsSync(spreadFile) ? readChecked<Spread>(spreadFile, SpreadSchema) : undefined;
  if (!spread && tries.length === 0) {
    if (!loop.spread) {
      spread = { kind: SPREAD_KIND, at: deps.now().toISOString(), skipped: true };
      writeJson(spreadFile, spread, "wx");
    } else {
      const left = () => cap - estimated - spreadLedger.total();
      if (left() <= 0) return capped(" by the start's spread");
      await deps.waitForAllowance();
      deps.log(`the start twice, on ${tuning.length} tuning cases`);
      // Two columns of the same code: reuse gives each its own trials, and try 1's run of the
      // start reuses them, so the spread costs one more run of the start, once.
      const ran = await deps.runFolders({
        folders: [columnOf(loop, dir, 0), columnOf(loop, dir, 0)],
        order: loop.tuning,
        budget: left(),
        stopOnDecision: false,
        started: spreadLedger.started,
      });
      if (ran.stopped === "budget" || left() <= 0) {
        return capped(` by the start's spread, run ${ran.labRun}`);
      }
      if (ran.stopped === "precondition") return unready(ran, "the start's spread: its run");
      if (ran.stopped === "stage") return misnamed(ran, "the start's spread: its run");
      // A column with no trial of the workflow's measures nothing; unrecorded, a resume measures again.
      if ([0, 1].some((column) => deps.feedback(ran.labRun, column).trials.length === 0)) {
        return {
          exit: 3,
          why: `the start's spread: every trial of a column of run ${ran.labRun} was errored or leaked, so it measures nothing; nothing decided: awf-lab report ${ran.labRun}`,
        };
      }
      const measured = spreadOf(ran, deps.differed(ran.labRun), {
        at: deps.now().toISOString(),
        trials: loop.trials,
        cases: tuning.length,
        estimate: spreadLedger.total(),
      });
      writeJson(spreadFile, measured, "wx");
      deps.log(spreadLine(measured));
      const warning = spreadWarning(measured, loop.name);
      if (warning) deps.log(warning);
      spread = measured;
    }
  }
  // Before the first try: a try is kept only once it wins enough cases, and it can win only one the
  // start doesn't always pass. Too few such, and no try could be kept, however good.
  if (tries.length === 0 && spread && "labRun" in spread) {
    const room = await deps.room(spread.labRun);
    if (room && room.canWin < room.needed) {
      return {
        exit: 3,
        why: `no try could be kept on these cases: ${room.what}; nothing decided: add cases the workflow fails, or lower minWon, then loop run ${loop.name} --new starts another`,
      };
    }
  }
  estimated += spread && "estimate" in spread ? spread.estimate : spreadLedger.total();
  const unsteady = spread && "unsteady" in spread ? spread.unsteady : undefined;
  /** What a try's why says of the start's spread: the cases it moved on that also moved alone. */
  const againstSpread = (runId: string) => {
    if (!unsteady) return " (the start's spread not measured)";
    const moved = new Set(unsteady.map((d) => d.case));
    const k = deps.differed(runId).filter((d) => moved.has(d.case)).length;
    return k > 0
      ? ` (${k} of the cases it won or lost also differed between two runs of the start)`
      : " (none of them differed between two runs of the start)";
  };

  /** One try, decided; or why the loop stops before it is. */
  const oneTry = async (): Promise<LoopOutcome | undefined> => {
    const n = tries.length + 1;
    const parent = bestSoFarOf(tries);
    const tryDir = join(dir, "tries", String(n));
    const code = codeOf(dir, n);
    // What this try is estimated at, from records it keeps across a cut: the runs it started, read from
    // the store, and what each proposer run was estimated at.
    const ledger = tryLedger(tryDir, deps);
    const left = () => cap - estimated - ledger.total();
    if (left() <= 0) return capped("");
    const decide = (fields: Omit<Try, "kind" | "n" | "at" | "parent" | "estimate">) => {
      const record: Try = {
        kind: TRY_KIND,
        n,
        at: deps.now().toISOString(),
        parent,
        ...fields,
        estimate: ledger.estimate(),
      };
      writeJson(join(tryDir, "try.json"), record, "wx");
      tries.push(record);
      estimated += record.estimate.proposer + record.estimate.trials;
      deps.log(`try ${n}: ${record.outcome}: ${record.why}`);
      return record;
    };

    // A try cut short after its proposal resumes with it; before, it is proposed again.
    const proposalFile = join(tryDir, "proposal.json");
    let proposal: Proposal | undefined =
      existsSync(proposalFile) && existsSync(code)
        ? readChecked<Proposal>(proposalFile, ProposalSchema)
        : undefined;
    if (proposal) deps.log(`try ${n}: resumed against try ${parent}, ${usd(left())} left`);
    else {
      for (const part of ["code", "bundle"]) {
        rmSync(join(tryDir, part), { recursive: true, force: true });
      }
      mkdirSync(tryDir, { recursive: true });
      await deps.waitForAllowance();
      deps.log(
        `try ${n}: the best version so far, try ${parent}, on ${tuning.length} tuning cases`,
      );
      const fed = await deps.runFolders({
        folders: [columnOf(loop, dir, parent)],
        order: loop.tuning,
        budget: left(),
        stopOnDecision: false,
        started: ledger.started,
      });
      if (fed.stopped === "budget" || left() <= 0)
        return capped(` by the best version so far's run ${fed.labRun}`);
      if (fed.stopped === "precondition")
        return unready(fed, `try ${n}: the best version so far's run`);
      if (fed.stopped === "stage") return misnamed(fed, `try ${n}: the best version so far's run`);
      const feedback = deps.feedback(fed.labRun, 0);
      const others = feedback.others;
      if (others.length > 0) {
        const shown = others.slice(0, OTHERS_SHOWN);
        const more = others.length - shown.length;
        deps.log(
          `try ${n}: ${others.length} trial${others.length === 1 ? "" : "s"} not the workflow's, left out of the proposer's feedback:`,
        );
        for (const line of shown) deps.log(`  ${line}`);
        if (more > 0) deps.log(`  and ${more} more: awf-lab report ${fed.labRun}`);
      }
      // Nothing of the workflow's to learn from: a proposal would be a guess, at the proposer's cost.
      if (feedback.trials.length === 0) {
        return {
          exit: 3,
          why: `try ${n}: every trial of the best version so far's run ${fed.labRun} was errored or leaked, so the proposer has nothing to read; nothing decided: awf-lab report ${fed.labRun}`,
        };
      }
      branchCode(codeOf(dir, parent), code, request.top);
      const bundle = join(tryDir, "bundle");
      mkdirSync(bundle, { recursive: true });
      copyFileSync(join(dir, BRIEF_FILE), join(bundle, BRIEF_FILE));
      writeJson(join(bundle, "feedback.json"), feedback.trials);
      writeJson(
        join(bundle, "history.json"),
        tries.map(({ n, parent, outcome, why, hypothesis, changed }) => ({
          n,
          parent,
          outcome,
          why,
          ...(hypothesis ? { hypothesis } : {}),
          changed,
        })),
      );
      writeJson(join(bundle, "rules.json"), {
        comparison: loop.comparison,
        cases: tuning.length,
        trials: loop.trials,
        budgetLeft: Number(left().toFixed(2)),
        // The files a try may edit, relative to `code/{root}`: `allow` and not `deny`, and never
        // `alwaysDenied`'s.
        edit: {
          root: request.project,
          allow: loop.edit.allow,
          deny: loop.edit.deny,
          alwaysDenied: [...ALWAYS_DENIED],
        },
        // The cases that came out differently between two runs of the start: noise, not signal.
        ...(unsteady ? { unsteady } : {}),
      });
      await deps.waitForAllowance();
      deps.log(`try ${n}: proposing against try ${parent}`);
      const answer = await deps.propose({ tryDir, code, bundle, proposer: loop.proposer });
      ledger.proposed(answer.estimate, answer.runId);
      if (!answer.hypothesis) {
        decide({
          outcome: "failed",
          why: answer.why ?? "the proposer gave no hypothesis",
          changed: [],
        });
        return undefined;
      }
      commitTry(code, n);
      writeFileSync(join(tryDir, CHANGE_FILE), changeOf(code));
      proposal = {
        kind: PROPOSAL_KIND,
        hypothesis: answer.hypothesis,
        estimate: answer.estimate,
        feedback: fed.estimate,
        ...(answer.runId ? { runId: answer.runId } : {}),
      };
      writeJson(proposalFile, proposal, "wx");
    }
    const { hypothesis } = proposal;
    const changed = changedFiles(code);
    const problems = [
      ...outOfScope(
        code,
        changed,
        { evals, project: request.project, top: request.top, edit: loop.edit },
        tuning,
      ),
      ...outsideGit(code, request.top),
    ];
    if (problems.length > 0) {
      decide({ outcome: "refused", why: problems.join("; "), hypothesis, changed });
      return undefined;
    }
    if (left() <= 0) return capped(` by try ${n}'s proposer`);
    await deps.waitForAllowance();
    const ran = await deps.runFolders({
      folders: [columnOf(loop, dir, parent), columnOf(loop, dir, n)],
      order: loop.tuning,
      budget: left(),
      stopOnDecision: true,
      started: ledger.started,
    });
    if (ran.stopped === "budget") return capped(` during try ${n}'s run ${ran.labRun}`);
    if (ran.stopped === "precondition") return unready(ran, `try ${n}: its run`);
    if (ran.stopped === "stage") return misnamed(ran, `try ${n}: its run`);
    const decided = ran.decision && "decision" in ran.decision ? ran.decision : undefined;
    decide({
      outcome: !decided ? "failed" : decided.decision === "better" ? "kept" : "discarded",
      why: decided
        ? `${decided.decision}${decided.stop ? "" : ", not stopped"}: ${decided.reason}${againstSpread(ran.labRun)}`
        : ran.decision && "error" in ran.decision
          ? `the comparison failed: ${ran.decision.error}`
          : "no comparison: the dataset has no compare",
      hypothesis,
      changed,
      labRun: ran.labRun,
      decision: decided?.decision ?? null,
    });
    return undefined;
  };
  // A stall stops this command, not the loop: run it again, after a look, and it goes on.
  const before = tries.length;
  for (let made = 0; made < request.tries; made++) {
    const stopped = await oneTry();
    if (stopped) return stopped;
    const recent = tries.slice(before).slice(-STALL);
    if (recent.length === STALL && recent.every((t) => t.outcome !== "kept")) {
      return {
        exit: 0,
        why: `${STALL} tries in a row kept nothing: look at them before running more; run the loop again to go on`,
      };
    }
  }
  return { exit: 0, why: `${request.tries} ${request.tries === 1 ? "try" : "tries"} made` };
}

/**
 * The final check: the kept code against the start, on the held-out cases no try saw. Each check
 * is recorded; a second one says it was asked again.
 */
export async function runFinal(
  request: { dir: string; budget: number },
  deps: LoopDeps,
): Promise<LoopOutcome> {
  const loop = readLoop(request.dir);
  if (!loop) throw new Refusal(`no loop at ${request.dir}`);
  if (loop.holdout.length === 0) {
    throw new Refusal(`${loop.dataset} holds out no case: nothing for a final check`);
  }
  const kept = bestSoFarOf(readTries(request.dir));
  if (kept === 0)
    return { exit: 1, why: `loop ${loop.name} kept nothing: there is nothing to check` };
  await checkGood(deps, loop.holdout, "held-out");
  const ran = await deps.runFolders({
    folders: [columnOf(loop, request.dir, 0), columnOf(loop, request.dir, kept)],
    order: loop.holdout,
    budget: request.budget,
    stopOnDecision: false,
    holdout: true,
  });
  // Not a check: nothing recorded, so the next is not counted as asked again.
  if (ran.stopped === "precondition") {
    return {
      exit: 3,
      why: `the final check's run ${ran.labRun} stopped: ${PRECONDITION_STOP}: ${ran.precondition ?? "no trial says which"}; run it again once it holds`,
    };
  }
  if (ran.stopped === "stage") {
    return {
      exit: 3,
      why: `the final check's run ${ran.labRun} stopped: ${ran.stage ?? "a stage the case named was never entered"}`,
    };
  }
  const finals = join(request.dir, "finals");
  mkdirSync(finals, { recursive: true });
  const k = readFinals(request.dir).length + 1;
  const decided = ran.decision && "decision" in ran.decision ? ran.decision : undefined;
  const why = decided
    ? `${decided.decision}: ${decided.reason}`
    : ran.decision && "error" in ran.decision
      ? `the comparison failed: ${ran.decision.error}`
      : "no comparison";
  const record: Final = {
    kind: FINAL_KIND,
    k,
    at: deps.now().toISOString(),
    kept,
    labRun: ran.labRun,
    decision: decided?.decision ?? null,
    why,
    estimate: ran.estimate,
  };
  writeJson(join(finals, `${k}.json`), record, "wx");
  const again = k > 1 ? ` (checked ${k - 1} time${k > 2 ? "s" : ""} before)` : "";
  return {
    exit: ran.stopped === "budget" ? 3 : 0,
    why: `final check ${k}${again}: try ${kept} against the start on ${loop.holdout.length} held-out cases: ${why}`,
  };
}

type MeasuredSpread = Extract<Spread, { labRun: string }>;

/** The spread's record, from its run: the comparison of the start with itself. */
function spreadOf(
  ran: TryRun,
  unsteady: Differed[],
  at: { at: string; trials: number; cases: number; estimate: number },
): MeasuredSpread {
  const decided = ran.decision && "decision" in ran.decision ? ran.decision : undefined;
  const primary = decided?.metrics?.find((m) => m.role === "primary");
  return {
    kind: SPREAD_KIND,
    at: at.at,
    labRun: ran.labRun,
    trials: at.trials,
    cases: at.cases,
    decision: decided?.decision ?? null,
    ...(primary ? { primary: { name: primary.name, difference: primary.difference } } : {}),
    unsteady,
    estimate: at.estimate,
  };
}

/** What the loop says of its spread, measured. */
function spreadLine(spread: MeasuredSpread): string {
  const { primary, unsteady } = spread;
  const by = primary
    ? `${primary.name} ${primary.difference === null ? "no difference" : `${primary.difference >= 0 ? "+" : ""}${primary.difference.toFixed(2)}`}`
    : (spread.decision ?? "no comparison");
  const names = unsteady.length > 0 ? ` (${unsteady.map((d) => d.case).join(", ")})` : "";
  return `the start twice: ${by}, ${unsteady.length} of ${spread.cases} cases differed${names}`;
}

/** The spread's warning, from the loop's record, for the command's closing block. */
export function spreadWarningOf(dir: string): string | undefined {
  const file = join(dir, SPREAD_FILE);
  const name = readLoop(dir)?.name ?? "";
  return existsSync(file)
    ? spreadWarning(readChecked<Spread>(file, SpreadSchema), name)
    : undefined;
}

/** The warning when the comparison told the start from itself; a resume can't change trials. */
function spreadWarning(spread: Spread | undefined, name: string): string | undefined {
  if (!spread || !("labRun" in spread)) return undefined;
  if (spread.decision !== "better" && spread.decision !== "worse") return undefined;
  return `the comparison told the start from itself (${spread.decision}): its decisions are noise-prone at ${spread.trials} trial${spread.trials === 1 ? "" : "s"}; raise the entry's trials, and loop run ${name} --new starts another`;
}

/** Copies a boxed run's records into the store's, where `awf logs` finds them. */
export function keepRuns(from: string, storeRuns: string): void {
  if (existsSync(from)) cpSync(from, storeRuns, { recursive: true });
}
