import * as fc from "fast-check";
import type { ResolvedSandbox } from "../../packages/sandbox/src/seam";

const DIRECTORIES = ["/w", "/w/a", "/w/a/b", "/w/a/b/c", "/w/ab", "/n", "/n/a"];

/** A path in or under what a spec names, and beside it. */
export const paths = fc
  .tuple(fc.constantFrom(...DIRECTORIES), fc.constantFrom("", "/x"))
  .map(([directory, below]) => `${directory}${below}`);

/** Reads and writes that nest any way, none in both, as a spec resolves to. */
export const reaches: fc.Arbitrary<ResolvedSandbox<unknown>> = fc
  .tuple(
    fc.shuffledSubarray(DIRECTORIES),
    fc.shuffledSubarray(DIRECTORIES),
    fc.constantFrom(...DIRECTORIES),
  )
  .map(([write, read, cwd]) => ({
    key: "box",
    cwd,
    write,
    read: read.filter((path) => !write.includes(path)),
    network: [],
    sockets: [],
    webSearch: false,
    hidden: [],
    gitdirs: [],
    environment: {},
  }));

/** Whether the longest path in the spec that holds `path` is one of `write`. */
export function mostSpecificWrites({ read, write }: ResolvedSandbox<unknown>, path: string) {
  const holding = [...read, ...write].filter((root) => `${path}/`.startsWith(`${root}/`));
  const longest = holding.sort((a, b) => b.length - a.length)[0];
  return longest !== undefined && write.includes(longest);
}
