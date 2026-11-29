import type { DatasetError } from "../format/trial-file";

/** Why what `grading.ts`'s `facts` returned is no facts: the dataset's to fix, by its code. */
export type FactsProblem = {
  code: Extract<DatasetError, "facts-missing" | "fact-type">;
  reason: string;
};

/**
 * What is wrong with what `facts` returned, if anything: no object, a fact `undefined`, a name the
 * lab's run facts take, or a value that isn't flat.
 */
export function factsProblem(facts: unknown): FactsProblem | undefined {
  if (typeof facts !== "object" || facts === null || Array.isArray(facts)) {
    return { code: "fact-type", reason: "facts returned no object of facts" };
  }
  const entries = Object.entries(facts);
  const missing = entries.filter(([, value]) => value === undefined).map(([name]) => name);
  if (missing.length > 0) {
    return {
      code: "facts-missing",
      reason: `fact ${missing.join(", ")} is undefined: return null where the workflow gave nothing`,
    };
  }
  const reserved = entries.find(([name]) => name.startsWith("_"));
  if (reserved) {
    return {
      code: "fact-type",
      reason: `fact ${reserved[0]} starts with _, which names a run fact: the lab reads those from the run's record, so give the fact another name`,
    };
  }
  for (const [name, value] of entries) {
    const flat =
      value === null ||
      typeof value === "string" ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value));
    if (!flat) {
      const kind = Array.isArray(value)
        ? "an array"
        : value instanceof Date
          ? "a Date"
          : typeof value;
      return {
        code: "fact-type",
        reason: `fact ${name} is ${kind}: a fact is a string, a number, a boolean or null`,
      };
    }
  }
  return undefined;
}
