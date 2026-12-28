import * as fc from "fast-check";
import { type RunLine, readRun, type StageLine } from "../../packages/contract/src/records";
import type { JsonSchema } from "../../packages/contract/src/schema";
import { crashedRedo } from "../../packages/engine/src/run-policy/stages";
import { StageLedger } from "../../packages/engine/src/stage-ledger";
import { WorkflowStopped } from "../../packages/engine/src/stopped";
import { property } from "./property";

const STAGES = ["plan", "build", "qa", "ship"];

/** What a stage returns: its own name for the value, and the value of the stage before it. */
type Made = { made: string; from: string };
const MADE: JsonSchema = {
  type: "object",
  properties: { made: { type: "string" }, from: { type: "string" } },
  required: ["made", "from"],
};

type Attempt = {
  fromStage: string | undefined;
  /** Stages this attempt's branches don't enter. */
  skips: string[];
  ends: { at: string; how: "fails" | "crashes inside" | "crashes after" } | undefined;
};

const attempts = (skippable: string[]): fc.Arbitrary<Attempt[]> =>
  fc.array(
    fc.record({
      fromStage: fc.option(fc.constantFrom(...STAGES), { nil: undefined }),
      skips: fc.subarray(skippable),
      ends: fc.option(
        fc.record({
          at: fc.constantFrom(...STAGES),
          how: fc.constantFrom(
            "fails" as const,
            "crashes inside" as const,
            "crashes after" as const,
          ),
        }),
        { nil: undefined },
      ),
    }),
    { minLength: 1, maxLength: 7 },
  );

/** Runs each attempt over the lines the ones before it left, as `awf run --continue` does. */
async function continued(list: Attempt[], byContent: boolean): Promise<void> {
  const lines: RunLine[] = [];
  const claimed: { attempt: number; ended?: string; flags: { fromStage?: string } }[] = [];
  const madeBy = new Map<string, string>();
  let clock = Date.parse("2026-01-01T00:00:00Z");
  const now = () => {
    clock += 1000;
    return new Date(clock);
  };

  for (const [index, { fromStage: asked, skips, ends }] of list.entries()) {
    const attempt = index + 1;
    lines.push({ kind: "claimed", attempt, at: now().toISOString() });
    const run = readRun(lines);
    const fromStage = asked ?? (byContent ? undefined : crashedRedo(claimed, run));
    const flags = fromStage === undefined ? {} : { fromStage };
    const claim: (typeof claimed)[number] = { attempt, flags };
    claimed.push(claim);
    const append = async (line: RunLine) => void lines.push(line);
    const ledger = new StageLedger({ lines: { attempt, append }, run, now, byContent, ...flags });
    /** Each stage entered so far, with the value it has. */
    const entered = new Map<string, string>();
    let before = "args";
    let crashed = false;

    try {
      for (const name of STAGES.filter((stage) => !skips.includes(stage))) {
        const stage = await ledger.enter(name, { result: MADE, summary: () => undefined });
        if (stage.kind === "reuse") {
          const value = stage.value as Made;
          stage.release();
          // A stand-in, handed back while the attempt looks for values it needs.
          if (value.made === "") {
            before = "";
            continue;
          }
          refuseStale(name, value, entered, lines, madeBy);
          before = value.made;
        } else {
          if (before === "") throw new Error(`${name} ran on a stand-in`);
          const end = ends?.at === name ? ends.how : undefined;
          crashed = end === "crashes inside" || end === "crashes after";
          if (end === "crashes inside") break;
          if (end === "fails") {
            await stage.stage.fail("broke");
            break;
          }
          const made = `${name} ${attempt}`;
          madeBy.set(made, name);
          await stage.stage.succeed({ made, from: before });
          before = made;
          if (end === "crashes after") break;
        }
        entered.set(name, before);
      }
    } catch (error) {
      if (!(error instanceof WorkflowStopped)) throw error;
    }
    if (crashed) continue;
    await ledger.close();
    claim.ended = now().toISOString();
  }
}

/**
 * Reused, a stage must not be made from a value that an attempt's start stage, entered before it,
 * has replaced. One made from a stage that only ran after the start stage is not the rule's: where
 * this attempt skips the start stage, it is reused.
 */
function refuseStale(
  name: string,
  value: Made,
  entered: ReadonlyMap<string, string>,
  lines: readonly RunLine[],
  madeBy: ReadonlyMap<string, string>,
): void {
  const source = madeBy.get(value.from);
  const current = source === undefined ? undefined : entered.get(source);
  if (current === undefined || current === value.from) return;
  const redone = lines.some(
    (line) =>
      line.kind === "stage" &&
      line.redo &&
      (line as StageLine & { value?: Made }).value?.made === current,
  );
  if (redone) throw new Error(`${name} is reused, made from ${value.from}, now ${current}`);
}

for (const [run, byContent] of [
  ["a run", false],
  ["a run with events", true],
] as const) {
  property(
    `${run} never reuses a stage made from a start stage's old value, once it enters the new one`,
    attempts(["build", "qa"]),
    (list) => continued(list, byContent),
    { runs: 5_000 },
  );
}
