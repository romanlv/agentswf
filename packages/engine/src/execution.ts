// What an agent runs as: its `runtime` resolved and checked, a fork's taken from its parent's, and a
// reopen held to how the agent was opened.
import { isDeepStrictEqual } from "node:util";
import {
  type AgentExecution,
  type AgentKey,
  type AgentOpenSpec,
  type CallerForkSpec,
  type ForkRuntime,
  type PaneSpec,
  type PlacementChoice,
  placementOf,
  type RuntimeAliases,
  type RuntimeSelection,
  type SkillSource,
} from "@agentswf/contract/workflow";
import { effortRefusal } from "@agentswf/harness";
import type { PaneAsked } from "./pane-layout";

export function resolveExecution(
  selection: RuntimeSelection,
  aliases: RuntimeAliases,
): AgentExecution {
  if (typeof selection === "string") return resolveAlias(selection, aliases);
  if (typeof selection !== "object" || selection === null)
    throw new Error(
      `not a runtime: ${JSON.stringify(selection)}; use an alias's name, { harness, model } or { alias }`,
    );
  if ("alias" in selection) {
    const resolved = resolveAlias(selection.alias, aliases);
    for (const field of ["harness", "model"] as const) {
      const required = selection[field];
      if (required !== undefined && required !== resolved[field]) {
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

export type AgentIdentity = {
  execution: AgentExecution;
  cwd: string;
  /** As the agent was first opened with it: a ref, an inline spec, or absent. */
  sandbox?: unknown;
  /** Its skills' sources, checked; absent when it has the operator's. */
  skills?: SkillSource[];
  instructions?: string;
  /** The agent it was forked from, and the spec it was forked with. */
  forkedFrom?: { parent: AgentKey; spec: CallerForkSpec };
  /** As written; a reopen compares it so, never where the pane ended up. */
  pane?: PaneSpec;
  /** What its host is asked for its pane: it, with the operator's flags applied. */
  asked?: PaneAsked;
};

/**
 * The parent's harness, model and effort, in the placement and at the effort the fork names, else
 * its parent's.
 */
export function forkExecution(parent: AgentExecution, runtime: ForkRuntime = {}): AgentExecution {
  const { placement: _placement, ...target } = parent;
  const choice = runtime.placement === undefined ? parent : runtime;
  return {
    ...target,
    ...(runtime.effort === undefined ? {} : { effort: runtime.effort }),
    ...storedPlacement(choice),
  };
}

const FORK_RUNTIME_FIELDS = ["placement", "effort"] as const;

/** A fork's spec, its `runtime` checked: what a typed caller can't get wrong, a plain one can. */
export function forkSpecOf(spec: CallerForkSpec): CallerForkSpec {
  const { runtime, ...rest } = spec;
  // Removed in 0.1.0-beta.6; refused, as the fork would run otherwise than written.
  const flat = FORK_RUNTIME_FIELDS.filter(
    (field) => (rest as Record<string, unknown>)[field] !== undefined,
  );
  if (flat.length > 0)
    throw new Error(
      `agent ${spec.key}: a fork's ${flat.join(", ")} ${flat.length === 1 ? "goes" : "go"} in its runtime: fork({ key, runtime: { ${flat.join(", ")} } })`,
    );
  if (runtime === undefined) return rest;
  if (typeof runtime !== "object" || runtime === null || Array.isArray(runtime)) {
    throw new Error(
      `agent ${spec.key}: a fork's runtime is { placement?, effort? }, not ${JSON.stringify(runtime)}`,
    );
  }
  // A workflow is untyped JavaScript at run time; a harness or model asked for must not be dropped.
  const others = Object.keys(runtime).filter(
    (field) =>
      !(FORK_RUNTIME_FIELDS as readonly string[]).includes(field) &&
      (runtime as Record<string, unknown>)[field] !== undefined,
  );
  if (others.length > 0) {
    throw new Error(
      `agent ${spec.key}: a fork continues its parent's session on its harness and model; its runtime takes placement and effort, not ${others.join(", ")}`,
    );
  }
  const given = definedFields({
    placement: runtime.placement,
    effort: runtime.effort,
  });
  return Object.keys(given).length === 0 ? rest : { ...rest, runtime: given };
}

function definedFields<T extends object>(fields: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

export function constrainExistingExecution(
  selection: RuntimeSelection,
  existing: AgentExecution,
): AgentExecution {
  if (typeof selection === "string") {
    return constrainExistingExecution({ alias: selection }, existing);
  }
  if ("alias" in selection) {
    if (existing.alias !== selection.alias) {
      throw new Error(`existing agent does not use runtime alias ${selection.alias}`);
    }
    for (const field of ["harness", "model"] as const) {
      const required = selection[field];
      if (required !== undefined && !isDeepStrictEqual(required, existing[field])) {
        throw new Error(`existing agent does not satisfy required ${field}`);
      }
    }
  } else if (selection.harness !== existing.harness || selection.model !== existing.model) {
    throw new Error("existing agent uses a different runtime configuration");
  }
  // As opened: a `set` since does not change what reopening it compares with.
  if (selection.effort !== undefined && selection.effort !== existing.effort) {
    throw new Error("existing agent was opened at a different effort");
  }
  knownPlacement(selection);
  const placed = placementOf(existing);
  if (selection.placement !== undefined && placementOf(selection) !== placed) {
    throw new Error("existing agent uses a different placement");
  }
  return existing;
}

export function assertCompatibleAgent(
  key: string,
  existing: AgentIdentity,
  requested: AgentIdentity,
  spec: AgentOpenSpec,
): void {
  if (!isDeepStrictEqual(existing.execution, requested.execution)) conflict(key, "runtime");
  if (spec.cwd !== undefined && existing.cwd !== requested.cwd) conflict(key, "cwd");
  if (spec.skills !== undefined && !isDeepStrictEqual(existing.skills, requested.skills)) {
    conflict(key, "skills");
  }
  for (const field of ["instructions", "pane"] as const) {
    if (spec[field] !== undefined && !isDeepStrictEqual(existing[field], requested[field])) {
      conflict(key, field);
    }
  }
}

export function conflict(key: string, field: string): never {
  throw new Error(`agent ${key} is already open with different ${field}`);
}
