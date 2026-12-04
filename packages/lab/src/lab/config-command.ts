import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_KIND, type LabConfig, LabConfigSchema } from "../format/output";
import { LIMIT_PHASES, type TargetFile } from "../format/settings";
import { checkSchema, describeProblems } from "../shared/validate";
import { type Context, helperPlace, shownPath, workspaceOf } from "./command-context";
import { type DatasetInfo, KEY_FILE, readCases, readDataset } from "./dataset";
import {
  CONFIG_FILE,
  checkGradingFile,
  checkTargetFile,
  describeFiles,
  GRADING_FILE,
  TARGET_FILE,
} from "./eval-files";
import { ALWAYS_DENIED } from "./loop-code";
import { Refusal } from "./refusal";
import { resolveSettings } from "./trial-settings";
import { type CaseWorkspace, chooseDataset, chooseLoop, DEFAULT, type LoopRef } from "./workspace";

// `config`: every file the lab reads, loaded and checked, and where each value came from, as
// `git config --show-origin` shows it.

type Row = [name: string, value: string, from: string];

function table(rows: readonly Row[]): string[] {
  const width = (i: 0 | 1) => Math.max(...rows.map((row) => row[i].length));
  const [name, value] = [width(0), width(1)];
  return rows.map(([n, v, f]) => `  ${n.padEnd(name)}  ${v.padEnd(value)}  ${f}`.trimEnd());
}

export function config(context: Context): number {
  const { options } = context;
  const workspace = workspaceOf(context);
  const place = helperPlace(context, workspace);
  const shown = (path: string) => (path === DEFAULT ? DEFAULT : shownPath(context, path));
  if (
    options.case !== undefined &&
    options.dataset === undefined &&
    workspace.datasets.length > 1
  ) {
    throw new Refusal("config --case {name} needs --dataset {name}, of more than one dataset");
  }
  if (options.loop !== undefined && (options.dataset !== undefined || options.case !== undefined)) {
    throw new Refusal("config --loop {name} shows one loop: it takes no --dataset or --case");
  }
  const listing = {
    project: shown(workspace.project),
    config: workspace.configFile ? shown(workspace.configFile) : null,
    local: workspace.localFile ? shown(workspace.localFile) : null,
    datasets: workspace.datasets.map((d) => ({
      name: d.name,
      eval: shown(d.eval.value),
      data: shown(d.data.value),
      definedIn: d.definedIn.map(shown),
    })),
    loops: workspace.loops.map((l) => ({
      name: l.name,
      dataset: l.dataset.value,
      definedIn: l.definedIn.map(shown),
    })),
  };
  const print = (json: LabConfig) => {
    const checked = checkSchema(LabConfigSchema, json);
    if (!checked.ok) throw new Error(describeProblems("config --json", checked.problems));
    context.stdout(JSON.stringify(json, null, 2));
  };
  const rows = (list: readonly Row[]) => list.map(([name, value, from]) => ({ name, value, from }));
  if (options.loop !== undefined) {
    const values = loopValues(chooseLoop(workspace, options.loop), shown);
    if (options.json) {
      print({ kind: CONFIG_KIND, ...listing, loop: { name: options.loop, values: rows(values) } });
      return 0;
    }
    context.stdout([`loop ${options.loop}`, ...table(values)].join("\n"));
    return 0;
  }
  if (options.dataset !== undefined || options.case !== undefined) {
    const info = readDataset(chooseDataset(workspace, options.dataset), place);
    const values = datasetValues(context, workspace, info, shown);
    if (options.json) {
      print({
        kind: CONFIG_KIND,
        ...listing,
        dataset: { name: info.name, values: rows(values.dataset) },
        ...(values.case
          ? { case: { name: values.case.name, values: rows(values.case.rows) } }
          : {}),
      });
      return 0;
    }
    context.stdout(
      [
        `dataset ${info.name}`,
        ...table(values.dataset),
        ...(values.case ? [`case ${values.case.name}`, ...table(values.case.rows)] : []),
      ].join("\n"),
    );
    return 0;
  }
  // Every eval folder is loaded, a dataset's or not, so a mistake in one shows before it is used.
  const used = new Set(workspace.datasets.map((d) => d.eval.value));
  for (const dataset of workspace.datasets) readDataset(dataset, place);
  for (const loop of workspace.loops) loopValues(loop, shown);
  for (const name of existsSync(workspace.evals) ? readdirSync(workspace.evals) : []) {
    const dir = join(workspace.evals, name);
    if (used.has(dir) || !existsSync(join(dir, TARGET_FILE))) continue;
    const files = {
      target: join(dir, TARGET_FILE),
      ...(existsSync(join(dir, GRADING_FILE)) ? { grading: join(dir, GRADING_FILE) } : {}),
    };
    const described = describeFiles(files, place);
    checkTargetFile(files.target, described.target);
    if (files.grading) checkGradingFile(files.grading, described.grading);
  }
  if (options.json) {
    print({ kind: CONFIG_KIND, ...listing });
    return 0;
  }
  const lines = [
    `project ${shown(workspace.project)}`,
    ...table([
      ["config", workspace.configFile ? shown(workspace.configFile) : "none", ""],
      ["local", workspace.localFile ? shown(workspace.localFile) : "none", ""],
    ]),
    "datasets",
    ...(workspace.datasets.length > 0
      ? table(
          workspace.datasets.map((d) => [
            d.name,
            d.eval.value === d.data.value
              ? `eval and data ${shown(d.eval.value)}`
              : `eval ${shown(d.eval.value)} · data ${shown(d.data.value)}`,
            `defined in ${d.definedIn.map(shown).join(", ")}`,
          ]),
        )
      : ["  none: awf-lab case new {dataset}/{case} makes one"]),
    "loops",
    ...(workspace.loops.length > 0
      ? table(
          workspace.loops.map((l) => [
            l.name,
            `dataset ${l.dataset.value}`,
            `defined in ${l.definedIn.map(shown).join(", ")}`,
          ]),
        )
      : [`  none: an entry of loops in evals/${CONFIG_FILE} makes one`]),
  ];
  context.stdout(lines.join("\n"));
  return 0;
}

/**
 * A loop's every value and the file it came from, the edits every loop is denied included; refused
 * when its brief is missing.
 */
function loopValues(loop: LoopRef, shown: (path: string) => string): Row[] {
  const brief = loop.brief.value;
  if (!existsSync(brief) || !statSync(brief).isFile()) {
    throw new Refusal(`${loop.brief.from}: loop ${loop.name}'s brief ${brief} doesn't exist`);
  }
  const list = (xs: readonly string[]) => (xs.length > 0 ? xs.join(", ") : "none");
  const traced = (name: string, value: string, from: string): Row => [name, value, shown(from)];
  return [
    traced("dataset", loop.dataset.value, loop.dataset.from),
    traced("brief", shown(brief), loop.brief.from),
    traced("edit.allow", list(loop.allow.value), loop.allow.from),
    traced("edit.deny", list(loop.deny.value), loop.deny.from),
    ["edit.always-denied", ALWAYS_DENIED.join(", "), "built in"],
    traced("proposer", loop.proposer.value, loop.proposer.from),
    traced("trials", String(loop.trials.value), loop.trials.from),
    ...Object.entries(loop.params).map(([name, p]) => traced(`params.${name}`, p.value, p.from)),
    loop.cases
      ? traced("cases", list(loop.cases.value), loop.cases.from)
      : ["cases", "every case not held out", DEFAULT],
    loop.tags ? traced("tags", list(loop.tags.value), loop.tags.from) : ["tags", "any", DEFAULT],
    traced("spread", String(loop.spread.value), loop.spread.from),
  ];
}

/** `target.ts`'s sandbox and limits, each part resolved, from the file or the lab's default. */
function settingRows(target: TargetFile, file: string): Row[] {
  const resolved = resolveSettings(target);
  const { sandbox, limits } = resolved;
  const given = target.sandbox;
  const list = (xs: readonly string[]) => (xs.length > 0 ? xs.join(", ") : "none");
  const row = (name: string, value: string, set: boolean): Row => [
    name,
    value,
    set ? file : DEFAULT,
  ];
  return [
    row("sandbox.by", sandbox.by, given?.by !== undefined),
    ...(sandbox.by === "lab"
      ? [
          row("sandbox.provider", sandbox.provider, given?.provider !== undefined),
          row("sandbox.read", list(sandbox.read ?? []), given?.read !== undefined),
        ]
      : []),
    row(
      "sandbox.network.agents",
      list(sandbox.network.agents),
      given?.network?.agents !== undefined,
    ),
    row("sandbox.network.code", list(sandbox.network.code), given?.network?.code !== undefined),
    row(
      "sandbox.network.webSearch",
      String(sandbox.network.webSearch),
      given?.network?.webSearch !== undefined,
    ),
    row(
      "sandbox.network.sockets",
      list(sandbox.network.sockets),
      given?.network?.sockets !== undefined,
    ),
    ...LIMIT_PHASES.map((phase) =>
      row(`limits.${phase}`, limits[phase], target.limits?.[phase] !== undefined),
    ),
  ];
}

/** One dataset's every value and the file it came from, and with `--case` one case's from its key. */
function datasetValues(
  context: Context,
  workspace: CaseWorkspace,
  info: DatasetInfo,
  shown: (path: string) => string,
): { dataset: Row[]; case?: { name: string; rows: Row[] } } {
  const { ref, target, grading } = info;
  const targetFile = shown(join(info.evalDir, TARGET_FILE));
  const gradingFile = shown(join(info.evalDir, GRADING_FILE));
  const graders = (grading.graders ?? []).map(
    (g) =>
      `${g.name} (${g.grader === "code" ? "code" : g.grader === "workflow" ? shown(g.file) : `sentences, ${g.agent}`}${"manual" in g && g.manual ? ", manual" : ""})`,
  );
  const rows: Row[] = [
    ["eval", shown(ref.eval.value), shown(ref.eval.from)],
    ["data", shown(ref.data.value), shown(ref.data.from)],
    [
      "records",
      ref.records ? shown(ref.records.value) : "none",
      ref.records ? shown(ref.records.from) : "",
    ],
    ...Object.entries(info.params).map(
      ([name, p]): Row => [`params.${name}`, p.value ?? "required, no value", shown(p.from)],
    ),
    ...settingRows(target, targetFile),
    ["pass", grading.pass ?? "all", grading.pass ? gradingFile : DEFAULT],
    ["graders", graders.join(", ") || "none", gradingFile],
    ["compare", grading.compare ? "set" : "none", gradingFile],
    ["store", shown(workspace.store), shown(workspace.from.store)],
    ["concurrency", String(workspace.concurrency), shown(workspace.from.concurrency)],
    ["allowance", `${workspace.allowance}%`, shown(workspace.from.allowance)],
    ["reuse.days", String(workspace.reuseDays), shown(workspace.from.reuseDays)],
    ["ignore", workspace.ignore.join(", ") || "none", shown(workspace.from.ignore)],
  ];
  const name = context.options.case;
  if (name === undefined) return { dataset: rows };
  const found = readCases(info).find((c) => c.name === name);
  if (!found) throw new Refusal(`no case ${name} in ${info.name}`);
  const key = shown(join(found.dir, KEY_FILE));
  const flag = (value: true | undefined): [string, string] =>
    value ? ["yes", key] : ["no", DEFAULT];
  return {
    dataset: rows,
    case: {
      name,
      rows: [
        [
          "pass",
          found.key.pass ?? grading.pass ?? "all",
          found.key.pass ? key : grading.pass ? gradingFile : DEFAULT,
        ],
        ["holdout", ...flag(found.key.holdout)],
        ["draft", ...flag(found.key.draft)],
        ["known-failing", ...flag(found.key["known-failing"])],
        ["tags", found.key.tags?.join(", ") ?? "none", found.key.tags ? key : DEFAULT],
        [
          "shared",
          found.key.shared ? found.key.shared.join(", ") || "none" : "all",
          found.key.shared ? key : DEFAULT,
        ],
      ],
    },
  };
}
