import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as workflowSurface from "@agentswf/contract/author";
import {
  type EventSchemas,
  eventWorkflowProblem,
  isJsonValue,
  type JsonValue,
  schedulesProblem,
  WORKFLOW_KIND,
  type Workflow,
} from "@agentswf/contract/workflow";
import {
  type Collected,
  collect,
  DefinitionError,
  type OperatorName,
} from "@agentswf/definitions/collect";
import * as typebox from "typebox";
import * as typeboxValue from "typebox/value";
import * as typeboxSurface from "./author-typebox";
import { timetableProblem } from "./cron";
import { messageOf } from "./errors";
import { realPath } from "./files";
import { DECISION_ALIASES, OPERATOR_ALIASES } from "./operator-aliases";
import { checkProjectEngine, EngineRefused } from "./project-engine";
import { projectOf } from "./projects";
import { idProblem } from "./runs";

/**
 * What a workflow in any folder imports without installing it, served from the engine's own
 * copies, so its schemas are the ones results are checked with. Part of the author surface:
 * adding a name is cheap, removing one breaks workflows.
 */
const AUTHOR_SURFACE: Record<string, Record<string, unknown>> = {
  "agentswf/workflow": workflowSurface,
  "agentswf/typebox": typeboxSurface,
  typebox,
  "typebox/value": typeboxValue,
};

let surfaceServed = false;

/** Whether this process serves the author surface: a program's client never does. */
export function authorSurfaceServed(): boolean {
  return surfaceServed;
}

/** Serves the author surface to whatever this process imports next. */
export function serveAuthorSurface(): void {
  if (surfaceServed) return;
  surfaceServed = true;
  Bun.plugin({
    name: "agentswf author surface",
    setup(build) {
      for (const [name, exports] of Object.entries(AUTHOR_SURFACE)) {
        build.module(name, () => ({ exports, loader: "object" }));
      }
      // Loaded when a workflow asks for it: most read no file, and it brings a YAML parser.
      build.module("agentswf/definitions", async () => ({
        exports: await import("@agentswf/definitions"),
        loader: "object",
      }));
    },
  });
}

const WORKFLOW_EXTENSIONS = new Set([".ts", ".mts", ".js", ".mjs"]);

/** A workflow as the engine takes one from a file, with `events` or without. */
export type AnyWorkflow = Workflow<JsonValue, JsonValue> | EventWorkflow;
export type EventWorkflow = Workflow<JsonValue, JsonValue, EventSchemas>;

export type LoadedWorkflow = { file: string; workflow: AnyWorkflow };

/**
 * Imports the workflow `file` names, once its project is known to run on this engine (ADR 0015),
 * and checks what `tsc` would have checked of it.
 */
export async function loadWorkflowFile(
  file: string,
  cwd: string,
  home: string = homedir(),
): Promise<LoadedWorkflow> {
  try {
    return await load(file, cwd, home);
  } catch (error) {
    if (error instanceof EngineRefused || error instanceof WorkflowFileError) throw error;
    throw new WorkflowFileError(loadProblem(error), { cause: error });
  }
}

/** A file that doesn't parse says where; Bun gives each error's position apart from its message. */
function loadProblem(error: unknown): string {
  if (error instanceof AggregateError) return error.errors.map(loadProblem).join("\n");
  const at = (error as { position?: { file: string; line: number; column: number } | null } | null)
    ?.position;
  return at ? `${at.file}:${at.line}:${at.column}: ${messageOf(error)}` : messageOf(error);
}

/** A workflow file that isn't there, doesn't load, or isn't the workflow it should be. */
export class WorkflowFileError extends Error {
  readonly code = "file";
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "WorkflowFileError";
  }
}

async function load(file: string, cwd: string, home: string): Promise<LoadedWorkflow> {
  if (file.includes("://") || file.startsWith("file:")) {
    throw new Error("workflow must be an explicit local file path");
  }
  const absolute = resolve(cwd, file);
  if (!WORKFLOW_EXTENSIONS.has(extname(absolute))) {
    throw new Error("workflow file must end in .ts, .mts, .js, or .mjs");
  }
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(absolute);
  } catch {
    throw new Error(`workflow file not found: ${absolute}`);
  }
  if (!info.isFile()) throw new Error(`workflow path is not a file: ${absolute}`);
  // Before its import: another engine's workflow would get this one's author surface.
  const project = await projectOf(absolute, home).catch(() => dirname(absolute));
  checkProjectEngine(project, { file: absolute });

  serveAuthorSurface();
  const namespace = await collect(async (collected): Promise<unknown> => {
    try {
      return await import(pathToFileURL(absolute).href);
    } finally {
      // Before any other error: a file that is wrong is what broke the code that uses it.
      await checkDefinitions(collected);
    }
  });
  const given = record(namespace)?.default;
  if (!isWorkflow(given)) throw new Error(`default export must be an ${WORKFLOW_KIND} workflow`);
  const { name, version } = given.meta;
  // The name is a folder its runs are kept in, and the version's major decides which records a
  // continue may reuse.
  const problem = idProblem(name);
  if (problem) throw new Error(`meta.name: ${problem}`);
  if (version !== undefined && (typeof version !== "string" || !SEMVER.test(version))) {
    throw new Error(
      `meta.version: ${JSON.stringify(version)} is not a semver version such as 1.2.0`,
    );
  }
  // As `tsc` would have checked them, and what only the machine can: a cron or a zone it knows.
  const badSchedules = schedulesProblem(given.schedules) ?? scheduleTimesProblem(given.schedules);
  if (badSchedules) throw new Error(badSchedules);
  if (given.events === undefined && given.file !== undefined) {
    // A plain workflow's `file` says where a program finds it and its runs: it must be this one.
    if (typeof given.file !== "string" || realPath(given.file) !== realPath(absolute))
      throw new Error(
        `file is ${JSON.stringify(given.file)}; a workflow gives file: import.meta.path, ${absolute}`,
      );
  }
  if (given.events !== undefined) {
    // As `tsc` would have checked them, for a file it never saw.
    const eventProblem = eventWorkflowProblem(given);
    if (eventProblem) throw new Error(eventProblem);
    if (given.file === undefined)
      // Found by the path it was loaded from, which is all a sender with that path needs.
      return { file: absolute, workflow: { ...given, file: absolute } as AnyWorkflow };
    if (realPath(given.file) !== realPath(absolute))
      throw new Error(
        `file is ${JSON.stringify(given.file)}; a workflow with events gives file: import.meta.path, ${absolute}`,
      );
  }
  return { file: absolute, workflow: given };
}

/** Refuses a workflow for what the files it read got wrong, every problem of every file at once. */
async function checkDefinitions({ problems, names }: Collected): Promise<void> {
  const all = [...problems];
  if (names.length > 0) {
    const { runtimeProblem } = await import("./execution");
    const { skillProblem } = await import("./skills/sources");
    const problemOf = (name: OperatorName) => {
      if ("runtime" in name) return runtimeProblem(name.runtime, OPERATOR_ALIASES);
      if ("skill" in name) return skillProblem(name.skill);
      if ("timetable" in name) return timetableProblem(name.timetable);
      return Object.hasOwn(DECISION_ALIASES, name.model)
        ? undefined
        : `unknown decision model "${name.model}"; there is ${Object.keys(DECISION_ALIASES).join(", ")}`;
    };
    for (const name of names) {
      const problem = problemOf(name);
      if (problem) all.push({ file: name.file, line: name.line, problem });
    }
  }
  if (all.length === 0) return;
  // Each once: two modules may read one file.
  const once = new Map(all.map((each) => [`${each.file} ${each.line} ${each.problem}`, each]));
  throw new DefinitionError(
    [...once.values()].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line),
  );
}

function scheduleTimesProblem(schedules: AnyWorkflow["schedules"]): string | undefined {
  for (const [name, schedule] of Object.entries(schedules ?? {})) {
    const problem = timetableProblem(schedule);
    if (problem) return `schedules: ${name}: ${problem}`;
  }
  return undefined;
}

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export function assertJsonValue(value: unknown, label: string): asserts value is JsonValue {
  if (!isJsonValue(value)) throw new Error(`${label} must contain only JSON values`);
}

function isWorkflow(value: unknown): value is AnyWorkflow {
  const workflow = record(value);
  const meta = record(workflow?.meta);
  return (
    workflow?.kind === WORKFLOW_KIND &&
    typeof workflow.prepare === "function" &&
    (workflow.present === undefined || typeof workflow.present === "function") &&
    (workflow.report === undefined || typeof workflow.report === "function") &&
    (workflow.id === undefined || typeof workflow.id === "function") &&
    typeof workflow.run === "function" &&
    typeof meta?.name === "string" &&
    meta.name.trim() !== "" &&
    typeof meta.description === "string" &&
    meta.description.trim() !== ""
  );
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : undefined;
}
