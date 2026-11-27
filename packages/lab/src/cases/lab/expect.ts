import type { Fact } from "../format/settings";

export type ExpectResult =
  | { verdict: "passed" | "failed"; reasons: { about: string; text: string }[] }
  | { errored: "facts-missing" | "fact-type"; reason: string };

const show = (value: Fact) => JSON.stringify(value);

/** A bound a key gives a number fact as a string: `"<= 3"`, `">= 1"`. */
const BOUND = /^\s*(<=|>=)\s*(-?\d+(?:\.\d+)?)\s*$/;

/**
 * The built-in `expect` grader: every fact the key names equals the key's value exactly, or for a
 * number fact, is within a bound the key gives as `"<= n"` or `">= n"`. A name starting `_` is a
 * run fact, read from `runFacts` alone. A fact the key names that wasn't given, or values of two
 * types neither `null`, is a wiring mistake and the dataset's; `null` against a value, either way,
 * is the workflow's fail.
 */
export function gradeExpect(
  expected: Readonly<Record<string, Fact>>,
  facts: Readonly<Record<string, Fact>>,
  runFacts: Readonly<Record<string, number>> = {},
): ExpectResult {
  const factOf = (name: string): Fact | undefined => {
    const from = name.startsWith("_") ? runFacts : facts;
    return Object.hasOwn(from, name) ? from[name] : undefined;
  };
  const missing = Object.keys(expected).filter((name) => factOf(name) === undefined);
  if (missing.length > 0) {
    const observed = missing.filter((name) => !name.startsWith("_"));
    const run = missing.filter((name) => name.startsWith("_"));
    const said = [
      ...(observed.length > 0 ? [`observe returned no ${observed.join(", ")}`] : []),
      ...(run.length > 0 ? [`the run's record gave no ${run.join(", ")}`] : []),
    ];
    return {
      errored: "facts-missing",
      reason: `${said.join("; ")}, which the key's expect names`,
    };
  }
  const reasons: { about: string; text: string }[] = [];
  for (const [name, want] of Object.entries(expected)) {
    const got = factOf(name) as Fact;
    if (got === want) continue;
    const bound = typeof got === "number" && typeof want === "string" ? BOUND.exec(want) : null;
    if (bound && typeof got === "number") {
      const limit = Number(bound[2]);
      if (bound[1] === "<=" ? got <= limit : got >= limit) continue;
      reasons.push({ about: name, text: `${name} is ${got}, the key wants ${bound[1]} ${limit}` });
      continue;
    }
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
