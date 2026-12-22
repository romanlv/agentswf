import { expect, test } from "bun:test";
import { RUN_IDS } from "@agentswf/contract/testing";
import { AWF_ID_PREFIX, nameProblem } from "@agentswf/contract/workflow";
import { isEventId, isRunId } from "./ids";

test("a run's id is what the engine takes, by the table its own test checks too", () => {
  for (const id of RUN_IDS.valid) expect(isRunId(id)).toBe(true);
  for (const id of RUN_IDS.invalid) expect(isRunId(id)).toBe(false);
});

test("an event's id is what the contract's name rule takes, short of awf's own prefix", () => {
  const ids = [...RUN_IDS.valid, ...RUN_IDS.invalid, "seen-1", "Seen", "awf.x", "awf-x"];
  for (const id of ids) {
    expect(isEventId(id)).toBe(nameProblem(id) === undefined && !id.startsWith(AWF_ID_PREFIX));
  }
});
