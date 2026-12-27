import { afterAll } from "bun:test";
import * as fc from "fast-check";
import { cleanup, inOrder, pagesOf, runs } from "./logged-runs";
import { property } from "./property";

afterAll(cleanup);

property(
  "a run read a page at a time shows what one page of it all does, in its order",
  fc.tuple(runs.map(inOrder), fc.integer({ min: 1, max: 7 })),
  async ([run, limit]) => {
    const { whole, paged } = await pagesOf(run, limit);
    if (!Bun.deepEquals(paged, whole)) throw new Error(`paged ${paged}, whole ${whole}`);
  },
  { runs: 60 },
);

property(
  "a page shows nothing an earlier page did, whatever order the lines were written in",
  fc.tuple(runs, fc.integer({ min: 1, max: 7 })),
  async ([run, limit]) => {
    const { whole, paged } = await pagesOf(run, limit);
    if (!Bun.deepEquals(paged.toSorted(), whole.toSorted()))
      throw new Error(`paged ${paged}, whole ${whole}`);
  },
  { runs: 60 },
);
