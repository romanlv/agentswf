import { type CaseCheck, CaseCheckSchema, CHECK_KIND } from "../format/output";
import { checkSchema, describeProblems } from "../shared/validate";
import {
  type Context,
  countedGraders,
  datasetFacts,
  envOf,
  helperPlace,
  tagged,
  tmpOf,
  workspaceOf,
} from "./command-context";
import {
  type CaseInfo,
  type DatasetInfo,
  judgesSentences,
  readDataset,
  readEachCase,
} from "./dataset";
import { checkGood, type GoodCheck } from "./good";
import { Refusal } from "./refusal";
import { plural } from "./text";
import { type CaseWorkspace, chooseDataset } from "./workspace";

// `case check`: the cases, not the workflow. Every case, held out and drafts too: its key reads
// and carries its marker, its sentences have a grader, and its known good record passes `facts`,
// `expect` and the code graders. No `setup`, workflow or agent runs, so it spends nothing.

export type CasesChecked = {
  dataset: string;
  /** The cases that failed a check, by name. */
  failing: string[];
  /** Each case that failed a check or has a known good record: whether it passed, and a line. */
  cases: { case: string; passed: boolean; partial?: true; line: string }[];
  /** How many cases have a known good record. */
  good: number;
  /** How many cases were checked. */
  checked: number;
};

/** The known good records of these cases, graded: what the loop checks before it runs a try. */
export async function checkGoodRecords(
  context: Context,
  workspace: CaseWorkspace,
  info: DatasetInfo,
  cases: readonly CaseInfo[],
): Promise<GoodCheck[]> {
  const params = Object.fromEntries(
    Object.entries(info.params).flatMap(([name, { value }]) =>
      value === undefined ? [] : [[name, value]],
    ),
  );
  return checkGood({
    info,
    cases,
    graders: await countedGraders(context, workspace, info),
    facts: datasetFacts(context, workspace, info),
    tmp: tmpOf(context),
    env: envOf(context),
    params,
  });
}

/** Each dataset's cases checked: `--dataset`'s, or every dataset's; those `--cases` and `--tags` pick. */
export async function checkCases(context: Context): Promise<CasesChecked[]> {
  const { options } = context;
  const workspace = workspaceOf(context);
  const refs =
    options.dataset !== undefined || workspace.datasets.length <= 1
      ? [chooseDataset(workspace, options.dataset)]
      : workspace.datasets;
  const datasets = refs.map((ref) => {
    const info = readDataset(ref, helperPlace(context, workspace));
    return { info, read: readEachCase(info) };
  });
  for (const name of options.cases ?? []) {
    if (!datasets.some(({ read }) => read.some((c) => c.name === name))) {
      const where = datasets.length === 1 ? datasets[0]!.info.name : "any dataset";
      const known = datasets.flatMap(({ read }) => read.map((c) => c.name));
      throw new Refusal(`no case ${name} in ${where}; known: ${[...new Set(known)].join(", ")}`);
    }
  }
  const checked: CasesChecked[] = [];
  for (const { info, read } of datasets) {
    checked.push(await checkDataset(context, workspace, info, read));
  }
  // Across datasets, one that `--cases` or `--tags` picks nothing of isn't checked.
  const picking = options.cases !== undefined || options.tags !== undefined;
  return datasets.length > 1 && picking ? checked.filter((d) => d.checked > 0) : checked;
}

async function checkDataset(
  context: Context,
  workspace: CaseWorkspace,
  info: DatasetInfo,
  all: ReturnType<typeof readEachCase>,
): Promise<CasesChecked> {
  const { options } = context;
  let read = all;
  if (options.cases) read = read.filter((c) => options.cases!.includes(c.name));
  if (options.tags) {
    // A key that doesn't read has no tags to pick by: it is checked whatever the tags.
    read = read.filter((c) => !("info" in c) || tagged(c.info, options.tags!));
  }
  const lines: CasesChecked["cases"] = [];
  const failing = new Set<string>();
  const fail = (name: string, line: string) => {
    failing.add(name);
    lines.push({ case: name, passed: false, line: `${name}: ${line}` });
  };
  const cases: CaseInfo[] = [];
  const judged = judgesSentences(info);
  for (const each of read) {
    if ("problem" in each) {
      fail(each.name, each.problem);
      continue;
    }
    const { key } = each.info;
    if ((key.must || key["must-not"]) && !judged) {
      fail(
        each.name,
        `its key has must or must-not, and ${info.name}'s grading.ts lists no sentences grader to judge them, other than a manual one`,
      );
    }
    cases.push(each.info);
  }
  const checks = await checkGoodRecords(context, workspace, info, cases);
  for (const check of checks) {
    lines.push({
      case: check.case,
      passed: check.passed,
      ...(check.partial ? { partial: true as const } : {}),
      line: check.line,
    });
    if (!check.passed) failing.add(check.case);
  }
  return {
    dataset: info.name,
    failing: [...failing],
    cases: lines,
    good: checks.length,
    checked: read.length,
  };
}

/**
 * `case check`, printed: a line for each check that failed or left a grader out, under its
 * dataset's name when it checked more than one, then the count; with `--json`, each dataset's
 * cases that failed or have a known good record.
 */
export async function caseCheck(context: Context, names: readonly string[]): Promise<number> {
  if (names.length > 0) {
    throw new Refusal(
      `case check takes no words, only flags; got ${names.join(" ")}: --cases {a,b} picks cases`,
    );
  }
  const checked = await checkCases(context);
  const failed = checked.reduce((n, d) => n + d.failing.length, 0);
  if (context.options.json) {
    const json: CaseCheck = {
      kind: CHECK_KIND,
      datasets: checked.map((d) => ({
        dataset: d.dataset,
        checked: d.checked,
        good: d.good,
        failing: d.failing,
        cases: d.cases.map((c) => ({ case: c.case, passed: c.passed, said: c.line })),
      })),
    };
    const valid = checkSchema(CaseCheckSchema, json);
    if (!valid.ok) throw new Error(describeProblems("case check --json", valid.problems));
    context.stdout(JSON.stringify(json, null, 2));
  } else {
    const n = checked.reduce((sum, d) => sum + d.checked, 0);
    const good = checked.reduce((sum, d) => sum + d.good, 0);
    const several = checked.length > 1;
    const shown = checked.flatMap((d) => {
      const lines = d.cases.filter((c) => !c.passed || c.partial).map((c) => c.line);
      if (!several || lines.length === 0) return lines;
      return [d.dataset, ...lines.map((line) => `  ${line}`)];
    });
    const across = several ? ` in ${checked.length} datasets` : "";
    const closing = `checked ${plural(n, "case")}${across}, ${good} with a known good record: ${failed === 0 ? "every one passed" : `${failed} failed`}`;
    context.stdout([...shown, closing].join("\n"));
  }
  return failed > 0 ? 1 : 0;
}
