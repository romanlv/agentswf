import { test } from "bun:test";
import * as fc from "fast-check";

/** `AWF_PROPERTY_SEED` and `AWF_PROPERTY_RUNS`, a multiplier: `bun run test:properties` gives both. */
const SEED = whole("AWF_PROPERTY_SEED") ?? 1;
const TIMES = whole("AWF_PROPERTY_RUNS") ?? 1;

function whole(name: string): number | undefined {
  const given = process.env[name];
  if (given === undefined) return undefined;
  if (!/^\d+$/.test(given)) throw new Error(`${name} is a whole number, not ${given}`);
  return Number(given);
}

/**
 * A test that `holds` for every value of `of`: it fails by throwing. The seed is fixed, so a run of
 * `bun test` checks the same values each time and a failure is the change's.
 */
export function property<T>(
  name: string,
  of: fc.Arbitrary<T>,
  holds: (value: T) => void | Promise<void>,
  { runs = 1_000 }: { runs?: number } = {},
): void {
  test(
    name,
    async () => {
      await fc.assert(fc.property(of, holds), { seed: SEED, numRuns: runs * TIMES });
    },
    { timeout: 30_000 * TIMES },
  );
}
