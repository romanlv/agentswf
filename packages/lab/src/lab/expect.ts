import type { Bound, Expected, Fact } from "../format/settings";

export type ExpectResult =
  | { verdict: "passed" | "failed"; reasons: { about: string; text: string }[] }
  | { errored: "facts-missing" | "fact-type"; reason: string };

const show = (value: Fact) => JSON.stringify(value);

const isBound = (want: Expected): want is Bound => want !== null && typeof want === "object";

/** A bound in words: `at most 3`, `at least 1`, `between 1 and 3`. */
function said({ min, max }: Bound): string {
  if (min !== undefined && max !== undefined) return `between ${min} and ${max}`;
  return min !== undefined ? `at least ${min}` : `at most ${max}`;
}

const within = (got: number, { min, max }: Bound) =>
  (min === undefined || got >= min) && (max === undefined || got <= max);

/** Why a run fact a key names is missing from a trial kept before the lab read them. */
export const BEFORE_RUN_FACTS = "kept before the lab read run facts; run it again";

/**
 * The built-in `expect` grader: every fact the key names equals the key's value exactly, or is a
 * number within the bound the key gives, `{ min, max }`. A name starting `_` is a run fact, read
 * from `runFacts` alone; `runFacts` undefined is a trial kept before the lab read them. A fact the
 * key names that wasn't given, or values of two types neither `null`, is a wiring mistake and the
 * dataset's; `null` against a value or a bound, either way, is the workflow's fail.
 */
export function gradeExpect(
  expected: Readonly<Record<string, Expected>>,
  facts: Readonly<Record<string, Fact>>,
  runFacts?: Readonly<Record<string, number>>,
): ExpectResult {
  const factOf = (name: string): Fact | undefined => {
    const from = name.startsWith("_") ? (runFacts ?? {}) : facts;
    return Object.hasOwn(from, name) ? from[name] : undefined;
  };
  const missing = Object.keys(expected).filter((name) => factOf(name) === undefined);
  if (missing.length > 0) {
    const run = missing.filter((name) => name.startsWith("_"));
    if (run.length > 0 && !runFacts) {
      return { errored: "facts-missing", reason: `${run.join(", ")}: ${BEFORE_RUN_FACTS}` };
    }
    const observed = missing.filter((name) => !name.startsWith("_"));
    const parts = [
      ...(observed.length > 0 ? [`observe returned no ${observed.join(", ")}`] : []),
      ...(run.length > 0 ? [`the run's record gave no ${run.join(", ")}`] : []),
    ];
    return {
      errored: "facts-missing",
      reason: `${parts.join("; ")}, which the key's expect names`,
    };
  }
  const reasons: { about: string; text: string }[] = [];
  for (const [name, want] of Object.entries(expected)) {
    const got = factOf(name) as Fact;
    if (isBound(want)) {
      if (typeof got === "number" && within(got, want)) continue;
      if (got !== null && typeof got !== "number") {
        return {
          errored: "fact-type",
          reason: `${name} is ${typeof got} ${show(got)}, the key wants a number ${said(want)}`,
        };
      }
      reasons.push({ about: name, text: `${name} is ${show(got)}, the key wants ${said(want)}` });
      continue;
    }
    if (got === want) continue;
    if (got !== null && want !== null && typeof got !== typeof want) {
      return {
        errored: "fact-type",
        reason: `${name} is ${typeof got} ${show(got)}, the key wants ${typeof want} ${show(want)}`,
      };
    }
    reasons.push({ about: name, text: `${name} is ${show(got)}, the key wants ${show(want)}` });
  }
  return { verdict: reasons.length === 0 ? "passed" : "failed", reasons };
}
