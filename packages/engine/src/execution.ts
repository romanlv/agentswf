// What an agent's `runtime` selects: its alias resolved, its effort and placement checked.
import { isDeepStrictEqual } from "node:util";
import {
  type AgentExecution,
  type PlacementChoice,
  placementOf,
  type RuntimeAliases,
  type RuntimeSelection,
} from "@agentswf/contract/workflow";
import { effortRefusal, findHarness, HARNESS_NAMES } from "@agentswf/harness";
import { messageOf } from "./errors";

/** Why an agent with this runtime would be refused as it opens; undefined when it wouldn't be. */
export function runtimeProblem(
  selection: RuntimeSelection,
  aliases: RuntimeAliases,
): string | undefined {
  try {
    const { harness } = withKnownEffort(resolveExecution(selection, aliases));
    return findHarness(harness)
      ? undefined
      : `unknown harness "${harness}"; there is ${HARNESS_NAMES.join(", ")}`;
  } catch (error) {
    return messageOf(error);
  }
}

export function resolveExecution(
  selection: RuntimeSelection,
  aliases: RuntimeAliases,
): AgentExecution {
  if (typeof selection === "string") return resolveAlias(selection, aliases);
  if ("alias" in selection) {
    const resolved = resolveAlias(selection.alias, aliases);
    for (const field of ["harness", "model"] as const) {
      const required = selection[field];
      if (required !== undefined && !isDeepStrictEqual(required, resolved[field])) {
        throw new Error(`runtime alias ${selection.alias} does not satisfy required ${field}`);
      }
    }
    return {
      ...resolved,
      ...(selection.effort === undefined ? {} : { effort: selection.effort }),
      ...storedPlacement(selection),
    };
  }
  const { harness, model, effort } = selection;
  return {
    harness,
    model,
    ...(effort === undefined ? {} : { effort }),
    ...storedPlacement(selection),
  };
}

/** An agent at an effort its harness does not list is refused before anything runs. */
export function withKnownEffort(execution: AgentExecution): AgentExecution {
  if (execution.effort === undefined) return execution;
  if (typeof execution.effort !== "string") {
    throw new Error(`an effort is a level's name, not ${JSON.stringify(execution.effort)}`);
  }
  const refused = effortRefusal(execution.harness, execution.effort);
  if (refused) throw new Error(refused);
  return execution;
}

/** A TUI is the default and is left unsaid, so the same agent always has one identity. */
export function storedPlacement(choice: PlacementChoice): PlacementChoice {
  knownPlacement(choice);
  return placementOf(choice) === "headless" ? { placement: "headless" } : {};
}

/** A workflow is untyped JavaScript at run time; a misspelt placement must not become a TUI. */
export function knownPlacement(choice: PlacementChoice): void {
  if (
    choice.placement !== undefined &&
    choice.placement !== "tui" &&
    choice.placement !== "headless"
  ) {
    const renamed = (choice.placement as string) === "pane" ? ` ("pane" is now "tui")` : "";
    throw new Error(
      `unknown placement ${JSON.stringify(choice.placement)}; expected tui or headless${renamed}`,
    );
  }
}

function resolveAlias(alias: string, aliases: RuntimeAliases): AgentExecution {
  const selected = aliases[alias];
  if (!selected) {
    const known = Object.keys(aliases).join(", ") || "none";
    throw new Error(`unknown runtime alias: ${alias}; there is ${known}`);
  }
  // Placement is the agent's to choose, never the operator's, so only the target is copied.
  return {
    harness: selected.harness,
    model: selected.model,
    ...(selected.effort === undefined ? {} : { effort: selected.effort }),
    alias,
  };
}
