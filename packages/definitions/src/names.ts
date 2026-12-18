import type { At } from "./front";
import type { Tell } from "./problems";

/** `unknown event "mr.pusshed"; did you mean "mr.pushed"?` */
export function unknownName(
  kind: string,
  name: string,
  known: readonly string[],
  near = nearest(name, known),
): string {
  if (near !== undefined) return `unknown ${kind} "${name}"; did you mean "${near}"?`;
  const all = [...new Set(known)].map((each) => `"${each}"`).join(", ");
  return `unknown ${kind} "${name}"; there is ${all || "none"}`;
}

/** The known name a typo was most likely meant as. */
export function nearest(name: string, known: readonly string[]): string | undefined {
  const [best] = known
    .map((each) => ({ each, distance: editDistance(name, each) }))
    .sort((a, b) => a.distance - b.distance);
  return best && best.distance <= Math.max(2, name.length / 3) ? best.each : undefined;
}

/**
 * The name of the code's that each in a file was meant as: itself or, for a typo, the nearest, one the file
 * lacks before one it has.
 */
export function meantAs(
  name: string,
  inFile: readonly string[],
  inCode: readonly string[],
): string | undefined {
  if (inCode.includes(name)) return name;
  const lacking = inCode.filter((each) => !inFile.includes(each));
  return nearest(name, lacking) ?? nearest(name, inCode);
}

/**
 * Holds a file's events to the code's: each in both, and once. `missing` says what to do about one the file
 * lacks, unless a typo in the file explains it.
 */
export function sameEvents(
  inFile: readonly At<string>[],
  inCode: readonly string[],
  tell: Tell,
  missing: { line: number; says(event: string): string },
): void {
  const names = inFile.map(({ value }) => value);
  for (const [nth, { value: name, line }] of inFile.entries()) {
    const first = names.indexOf(name);
    if (first < nth)
      tell(line, `event "${name}" is here twice; first at line ${inFile[first]!.line}`);
    else if (!inCode.includes(name))
      tell(line, unknownName("event", name, inCode, meantAs(name, names, inCode)));
  }
  const meant = names.map((name) => meantAs(name, names, inCode));
  for (const event of inCode) if (!meant.includes(event)) tell(missing.line, missing.says(event));
}

/** Edits between the two; two letters swapped, the likeliest typo, are one. */
function editDistance(a: string, b: string): number {
  let before: number[] = [];
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const swapped = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1];
      next[j] = Math.min(
        row[j]! + 1,
        next[j - 1]! + 1,
        row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
        swapped ? before[j - 2]! + 1 : Number.POSITIVE_INFINITY,
      );
    }
    before = row;
    row = next;
  }
  return row[b.length]!;
}
