// Whether this machine can take what a workflow's definition files name. Loaded only for a workflow
// that has something to check.
import type { RuntimeSelection, SkillSource } from "@agentswf/contract/workflow";
import { type Collected, DefinitionError, type OperatorName } from "@agentswf/definitions/collect";
import { findHarness, HARNESS_NAMES } from "@agentswf/harness";
import { timetableProblem } from "./cron";
import { messageOf } from "./errors";
import { resolveExecution, withKnownEffort } from "./execution";
import { DECISION_ALIASES, OPERATOR_ALIASES } from "./operator-aliases";
import { readSkillSources } from "./skills/sources";

/** Refuses a workflow for what the files it read got wrong, every problem of every file at once. */
export function checkDefinitions({ problems, names }: Collected): void {
  const unusable = names.flatMap(({ file, line, name }) => {
    const problem = nameProblem(name);
    return problem === undefined ? [] : [{ file, line, problem }];
  });
  const all = [...problems, ...unusable];
  if (all.length > 0) throw new DefinitionError(all);
}

function nameProblem(name: OperatorName): string | undefined {
  switch (name.kind) {
    case "runtime":
      return runtimeProblem(name.runtime);
    case "skill":
      return skillProblem(name.skill);
    case "model":
      return modelProblem(name.model);
    case "timetable":
      return timetableProblem(name.timetable);
  }
}

function runtimeProblem(runtime: RuntimeSelection): string | undefined {
  return refusalOf(() => {
    const { harness } = withKnownEffort(resolveExecution(runtime, OPERATOR_ALIASES));
    if (!findHarness(harness))
      throw new Error(`unknown harness "${harness}"; there is ${HARNESS_NAMES.join(", ")}`);
  });
}

function skillProblem(skill: SkillSource): string | undefined {
  return refusalOf(() => readSkillSources([skill]));
}

function modelProblem(model: string): string | undefined {
  return Object.hasOwn(DECISION_ALIASES, model)
    ? undefined
    : `unknown decision model "${model}"; there is ${Object.keys(DECISION_ALIASES).join(", ")}`;
}

/** Why `open`, which an agent goes through as it opens, would throw; undefined when it wouldn't. */
function refusalOf(open: () => unknown): string | undefined {
  try {
    open();
    return undefined;
  } catch (error) {
    return messageOf(error);
  }
}
