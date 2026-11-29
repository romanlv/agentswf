import { join } from "node:path";
import { criteriaOf } from "../format/key";
import type { Key } from "../format/settings";
import { JUDGE_VERSION } from "../judge/version";
import type { GraderSpec } from "./dataset";
import { sha256 } from "./dataset";
import { canonical, type LabGrader } from "./grading";
import { graderWorkflow, type WorkflowGraderLab } from "./workflow-graders";

/** The criteria judge's workflow, which this checkout's own `awf` runs. */
const JUDGE_FILE = join(import.meta.dir, "../judge/criteria.workflow.ts");

const hasCriteria = (key: Key) => criteriaOf(key).length > 0;

/**
 * A `sentences` grader of `grading.ts`: the criteria judge, a grader workflow the lab ships. It
 * applies to a case whose key has `must` or `must-not`, its grades are kept against those
 * sentences alone, and it records the agent it judged with, so a change of agent judges every
 * criterion again. Its voters read the trial: the result, facts, stages and saved files.
 */
export function sentencesGrader(
  lab: Pick<WorkflowGraderLab, "runner" | "runRoot" | "now">,
  spec: Extract<GraderSpec, { kind: "sentences" }>,
): LabGrader {
  const { name, agent, version } = spec;
  const run = graderWorkflow(
    { ...lab, awf: async () => undefined },
    {
      name,
      file: JUDGE_FILE,
      reads: "trial",
      manual: spec.manual,
      timeout: "20m",
      argv: [
        "--harness",
        agent.harness,
        "--model",
        agent.model,
        ...(agent.voters ? ["--voters", String(agent.voters)] : []),
      ],
    },
  );
  return {
    ...run,
    version,
    agent,
    // The lab's own judge prompt is a setting of it: a new one judges every criterion again.
    settings: {
      agent: { harness: agent.harness, model: agent.model, voters: agent.voters ?? 3 },
      judge: JUDGE_VERSION,
    },
    appliesTo: hasCriteria,
    keyOf: (info) => sha256(canonical(criteriaOf(info.key).map((c) => `${c.field}: ${c.text}`))),
    async grade(call) {
      // Its grade folder holds the criteria alone: no `expect`, no `key/`. Its voters work beside
      // it, so nothing there may be more than what they are shown anyway.
      const { keyDir: _, ...shown } = call.case;
      const key = {
        ...(call.case.key.must ? { must: call.case.key.must } : {}),
        ...(call.case.key["must-not"] ? { "must-not": call.case.key["must-not"] } : {}),
      };
      try {
        return { ...(await run.grade({ ...call, case: { ...shown, key } })), agent };
      } catch (error) {
        throw Object.assign(error as Error, { version });
      }
    },
  };
}
