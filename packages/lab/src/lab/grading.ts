import { cpSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import type { Reads } from "../env/grader";
import type { Errored, GraderEntry, Previous } from "../format/records";
import type { Agent, Fact, Key } from "../format/settings";
import { versionKey } from "../shared/version";
import type { Answer } from "./answer";
import { type CaseInfo, sha256 } from "./dataset";
import { gradeExpect } from "./expect";

/** `expect`'s version: its minor goes up when a kept grade would change. */
export const EXPECT_VERSION = "1.1.0";

/** What a grader is called with, during a trial or under `score`. */
export type GradeCall = {
  case: {
    name: string;
    /** The built case folder: the trial's, or the copy kept in its `input/`. */
    dir: string;
    input: unknown;
    key: Omit<Key, "marker">;
    /** The case's `key/` folder, when it has one. */
    keyDir?: string;
  };
  facts: Record<string, Fact>;
  stages: Record<string, unknown>;
  result: unknown;
  /** The trial's working folder; null under `score`. */
  scratch: string | null;
  /** Where the files `evidence` named were saved. */
  kept: string;
  /** A folder of the lab's, outside the case and scratch folders, for the grader's own files. */
  work: string;
  env: Record<string, string>;
  /** The trial's parameters. */
  params: Record<string, string>;
  /** This grader's earlier parts, when they still count. */
  previous?: Previous;
};

/** What a grader gives back: its answer, and what its own run took. */
export type Graded = Answer &
  Pick<GraderEntry, "version" | "runId" | "models" | "estimate" | "ms" | "agent">;

/** A grader the lab runs after `expect`, in `grading.ts`'s order: a dataset's own, or one a test adds. */
export type LabGrader = {
  name: string;
  /** Its declared version, semver: grades belong to its major, minor and pre-release tag. Absent: unknown. */
  version?: string;
  /** It runs agents: a grader workflow or a `sentences`, priced and stopped before by a budget. */
  costly?: boolean;
  /** Run only by `score --grader`; never decides a verdict. */
  manual?: boolean;
  /** The part of the key it reads, as a digest; absent, the whole key with `key/`. */
  keyOf?: (info: Pick<CaseInfo, "dir" | "key" | "keyFiles">) => string;
  /** Whether it grades a case with this key at all; absent, every case. */
  appliesTo?: (key: Key) => boolean;
  /** The agent it judges with, when that is a setting: a `sentences` grader's. */
  agent?: Agent;
  /** `"trial"`: it is given the record's values and the saved files too, beside the facts. */
  reads?: Reads;
  /** Its settings, as values: a grade of it stands only while they are the same. */
  settings?: unknown;
  /** Throws grading's error, with the grader's `version` on the error when it was read. */
  grade(call: GradeCall): Promise<Graded>;
};

/** JSON with its keys in order, for a digest that is the same however the value was built. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** The part of the key `expect` reads: its values. */
export const expectDigestOf = (key: Key) => sha256(canonical(key.expect ?? {}));

/**
 * The part of the key a dataset's grader reads: the whole key but its marker and tags, and each
 * `key/` file by its digest. A marker or tag change grades nothing again; a `key/` edit does.
 */
function keyDigestOf(info: Pick<CaseInfo, "dir" | "key" | "keyFiles">): string {
  const { marker: _, tags: __, ...key } = info.key;
  const files = Object.fromEntries(
    info.keyFiles.map((f) => [relative(join(info.dir, "key"), f.path), f.digest]),
  );
  return sha256(canonical({ key, files }));
}

const hasExpect = (key: Key) => Object.keys(key.expect ?? {}).length > 0;

/**
 * The graders whose grades decide a case's trials now: `expect` when its key has values, and
 * every grader of `grading.ts` not marked `manual`. A grade by any other (a grader removed, made
 * manual, an `expect` taken out of the key) is shown, never decisive.
 */
export function decidersOf(
  key: Key,
  graders: readonly Pick<LabGrader, "name" | "manual" | "appliesTo">[],
) {
  return new Set([
    ...(hasExpect(key) ? ["expect"] : []),
    ...graders.filter((g) => !g.manual && (g.appliesTo?.(key) ?? true)).map((g) => g.name),
  ]);
}

/**
 * What a grader was given beside the key, as the digest its grades are kept against: its settings
 * and the facts, which every grader is given. The rest of the record and the saved files are the
 * trial's, the same for as long as it is kept.
 */
export const givenFor = (grader: Pick<LabGrader, "settings">, facts: Record<string, Fact>) =>
  sha256(canonical({ settings: grader.settings ?? null, facts }));

/** What `expect` was given: the facts and the run facts. */
export const expectGivenOf = (facts: Record<string, Fact>, runFacts?: Record<string, number>) =>
  sha256(canonical({ facts, runFacts: runFacts ?? {} }));

/** The key digest a grader's grades are kept against. */
export const keyFor = (grader: LabGrader, info: Pick<CaseInfo, "dir" | "key" | "keyFiles">) =>
  grader.keyOf ? grader.keyOf(info) : keyDigestOf(info);

const sameAgent = (a: Agent | undefined, b: Agent | undefined) =>
  a?.harness === b?.harness && a?.model === b?.model && (a?.voters ?? 3) === (b?.voters ?? 3);

/** Whether these entries fail the trial: a deciding grader's `failed`. */
export function failsIn(entries: readonly GraderEntry[], deciders: ReadonlySet<string>): boolean {
  return entries.some(
    (e) =>
      deciders.has(e.grader) && !e.skipped && !e.errored && !e.notApplies && e.verdict === "failed",
  );
}

/**
 * Why a grader's newest grade no longer stands, so `score` grades it again: none yet, it errored,
 * the part of the key it reads changed, its major, minor or pre-release tag did, or what it was
 * given beside the key, its settings and the facts it read. Undefined: it stands. A skipped grade
 * is the caller's to weigh, as it depends on the graders before it.
 */
export function staleBecause(
  entry: GraderEntry | undefined,
  key: string,
  version: string | undefined,
  agent?: Agent,
  given?: string,
): string | undefined {
  if (!entry) return "not graded";
  if (entry.errored) return "errored";
  if (entry.key !== key) return "key changed";
  if (version !== undefined && versionKey(entry.version) !== versionKey(version)) return "version";
  if (agent && !sameAgent(entry.agent, agent)) return "agent changed";
  if (given !== undefined && entry.given !== given) return "facts or settings changed";
  return undefined;
}

/**
 * A grader's earlier parts, given as `previous.json`: from its newest grade when that one did not
 * error and has the grader's major, minor and pre-release tag, so the grader judges only what the key's change
 * touched.
 */
export function previousFrom(
  entry: GraderEntry | undefined,
  version: string | undefined,
  agent?: Agent,
  /** What the grader is given now: parts judged on other facts or settings don't count. */
  given?: string,
): Previous | undefined {
  if (!entry?.parts || entry.errored || entry.skipped) return undefined;
  if (version !== undefined && versionKey(entry.version) !== versionKey(version)) return undefined;
  if (agent && !sameAgent(entry.agent, agent)) return undefined;
  if (given !== undefined && entry.given !== given) return undefined;
  return { key: entry.key, parts: entry.parts };
}

/**
 * The `key/` a grader is given: the case's own, or with a known good record a copy in `work`
 * without `key/good/`, which no grader reads, so adding one grades nothing again.
 */
function gradersKeyDir(info: Pick<CaseInfo, "dir" | "good">, work: string): string | undefined {
  const keyDir = join(info.dir, "key");
  if (!existsSync(keyDir)) return undefined;
  if (!info.good) return keyDir;
  const good = info.good.dir;
  const copy = join(work, "key");
  rmSync(copy, { recursive: true, force: true });
  cpSync(keyDir, copy, {
    recursive: true,
    filter: (from) => from !== good && !from.startsWith(`${good}/`),
  });
  return readdirSync(copy).length > 0 ? copy : undefined;
}

export type GradeTrial = {
  info: CaseInfo;
  facts: Record<string, Fact>;
  /** The run facts, which only `expect` reads. */
  runFacts?: Record<string, number>;
  stages: Record<string, unknown>;
  result: unknown;
  caseDir: string;
  scratch: string | null;
  kept: string;
  work: string;
  env: Record<string, string>;
  params: Record<string, string>;
  /** Grade `expect` too. */
  expect: boolean;
  /** A known good record: `expect` leaves out the key's run facts, which only a trial's run has. */
  good?: boolean;
  /** The graders to run, in `grading.ts`'s order. */
  graders: readonly LabGrader[];
  /** Whose grades decide this case's verdict. */
  deciders: ReadonlySet<string>;
  /**
   * The trial's newest grades left as they are: a grader is skipped when one of a grader listed
   * before it, or `expect`'s, fails the trial.
   */
  standing?: readonly GraderEntry[];
  /** Every grader's name in `grading.ts`'s order, which `standing` is read in; `graders`' unless given. */
  order?: readonly string[];
  previousOf?: (grader: string) => Previous | undefined;
  /**
   * Asked before each costly grader, with the grades made so far on this trial: false stops
   * grading there, for a budget.
   */
  mayContinue?: (made: readonly GraderEntry[]) => boolean;
};

export type TrialGrades =
  | { entries: GraderEntry[]; stopped?: true }
  | { errored: Pick<Errored, "code" | "reason"> };

/**
 * `expect`, then the graders in `grading.ts`'s order, each skipped once one before it failed the
 * trial; a `manual` grader decides nothing, so never stops the rest. An `expect` that can't
 * compare a fact errors the trial as the dataset's.
 */
export async function gradeTrial(trial: GradeTrial): Promise<TrialGrades> {
  const { info } = trial;
  const entries: GraderEntry[] = [];
  const expected = trial.good
    ? Object.fromEntries(
        Object.entries(info.key.expect ?? {}).filter(([name]) => !name.startsWith("_")),
      )
    : (info.key.expect ?? {});
  // A good record's `expect` naming only run facts checks nothing of it: no entry, not a pass.
  if (trial.expect && (!trial.good || Object.keys(expected).length > 0)) {
    const started = Date.now();
    const result = gradeExpect(expected, trial.facts, trial.runFacts);
    if ("errored" in result) return { errored: { code: result.errored, reason: result.reason } };
    entries.push({
      grader: "expect",
      version: EXPECT_VERSION,
      key: expectDigestOf(info.key),
      given: expectGivenOf(trial.facts, trial.runFacts),
      verdict: result.verdict,
      reasons: result.reasons,
      ms: Date.now() - started,
    });
  }
  const { marker: _, ...bare } = info.key;
  const inputFile = join(trial.caseDir, "input.json");
  const keyDir = gradersKeyDir(info, trial.work);
  const order = trial.order ?? trial.graders.map((g) => g.name);
  /** The standing grades of `expect` and of the graders listed before this one. */
  const standingBefore = (name: string) =>
    (trial.standing ?? []).filter((e) => {
      if (e.grader === "expect") return true;
      const at = order.indexOf(e.grader);
      return at >= 0 && at < order.indexOf(name);
    });
  for (const grader of trial.graders) {
    if (grader.appliesTo && !grader.appliesTo(info.key)) continue;
    const base = {
      grader: grader.name,
      key: keyFor(grader, info),
      given: givenFor(grader, trial.facts),
    };
    if (failsIn([...standingBefore(grader.name), ...entries], trial.deciders)) {
      entries.push({ ...base, reasons: [], skipped: true });
      continue;
    }
    if (grader.costly && trial.mayContinue && !trial.mayContinue(entries)) {
      return { entries, stopped: true };
    }
    const started = Date.now();
    try {
      const previous = trial.previousOf?.(grader.name);
      const out = await grader.grade({
        case: {
          name: info.name,
          dir: trial.caseDir,
          input: existsSync(inputFile) ? JSON.parse(readFileSync(inputFile, "utf8")) : {},
          key: bare,
          ...(keyDir ? { keyDir } : {}),
        },
        facts: trial.facts,
        stages: trial.stages,
        result: trial.result ?? null,
        scratch: trial.scratch,
        kept: trial.kept,
        work: trial.work,
        env: trial.env,
        params: trial.params,
        ...(previous ? { previous } : {}),
      });
      const version = out.version ?? grader.version;
      entries.push({
        ...base,
        ...out,
        ...(version ? { version } : {}),
        ms: out.ms ?? Date.now() - started,
      });
    } catch (error) {
      const extra = error as { version?: unknown; runId?: unknown; estimate?: unknown };
      const version = typeof extra.version === "string" ? extra.version : grader.version;
      entries.push({
        ...base,
        ...(version ? { version } : {}),
        ...(typeof extra.runId === "string" ? { runId: extra.runId } : {}),
        ...(typeof extra.estimate === "number" ? { estimate: extra.estimate } : {}),
        reasons: [],
        errored: { reason: (error as Error).message },
        ms: Date.now() - started,
      });
    }
  }
  return { entries };
}
