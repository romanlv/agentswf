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

/** Every case of the dataset, or those `--cases` and `--tags` pick, checked. */
export async function checkCases(context: Context): Promise<CasesChecked> {
  const { options } = context;
  const workspace = workspaceOf(context);
  const info = readDataset(
    chooseDataset(workspace, options.dataset),
    helperPlace(context, workspace),
  );
  let read = readEachCase(info);
  for (const name of options.cases ?? []) {
    if (!read.some((c) => c.name === name)) {
      throw new Refusal(
        `no case ${name} in ${info.name}; known: ${read.map((c) => c.name).join(", ")}`,
      );
    }
  }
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
 * `case check`, printed: a line for each check that failed or left a grader out, then the count;
 * with `--json`, every case that failed or has a known good record.
 */
export async function caseCheck(context: Context, names: readonly string[]): Promise<number> {
  if (names.length > 0) {
    throw new Refusal(
      `case check takes no words, only flags; got ${names.join(" ")}: --cases {a,b} picks cases`,
    );
  }
  const checked = await checkCases(context);
  const { failing, cases, good, checked: n } = checked;
  if (context.options.json) {
    const json: CaseCheck = {
      kind: CHECK_KIND,
      dataset: checked.dataset,
      checked: n,
      good,
      failing,
      cases: cases.map((c) => ({ case: c.case, passed: c.passed, said: c.line })),
    };
    const valid = checkSchema(CaseCheckSchema, json);
    if (!valid.ok) throw new Error(describeProblems("case check --json", valid.problems));
    context.stdout(JSON.stringify(json, null, 2));
  } else {
    const closing = `checked ${plural(n, "case")}, ${good} with a known good record: ${failing.length === 0 ? "every one passed" : `${failing.length} failed`}`;
    const shown = cases.filter((c) => !c.passed || c.partial).map((c) => c.line);
    context.stdout([...shown, closing].join("\n"));
  }
  return failing.length > 0 ? 1 : 0;
}
