// The names a file and the code have in common, and what a misspelt one was meant as.
import type { Named } from "./spot";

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
 * Holds a file's events to the code's, each in both and once, and gives the one of the code's that each was
 * meant as: itself or, for a typo, the nearest, one the file lacks before one it has. `missing` tells of an
 * event the file lacks, unless a typo in the file explains it.
 */
export function matchEvents(
  inFile: readonly Named[],
  inCode: readonly string[],
  missing: (event: string) => void,
): (string | undefined)[] {
  const names = inFile.map(({ value }) => value);
  const lacking = inCode.filter((each) => !names.includes(each));
  const meant = names.map((name) =>
    inCode.includes(name) ? name : (nearest(name, lacking) ?? nearest(name, inCode)),
  );
  for (const [nth, event] of inFile.entries()) {
    const first = names.indexOf(event.value);
    if (first < nth)
      event.tell(`event "${event.value}" is here twice; first at line ${inFile[first]!.line}`);
    else if (meant[nth] !== event.value)
      event.tell(unknownName("event", event.value, inCode, meant[nth]));
  }
  for (const event of lacking) if (!meant.includes(event)) missing(event);
  return meant;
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
