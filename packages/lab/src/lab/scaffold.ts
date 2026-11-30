import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KEY_FILE } from "./dataset";
import { GRADING_FILE, LOCAL_FILE, STUB_LINE, TARGET_FILE } from "./eval-files";
import GRADING_STUB from "./grading-stub.txt" with { type: "text" };
import { newMarker } from "./marker";
import { Refusal } from "./refusal";
import STUB_BODY from "./target-stub.txt" with { type: "text" };
import { type CaseWorkspace, folderDatasets } from "./workspace";

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// A draft, so the empty stub is never graded as a case until its key is written.
const key = (marker: string) => `---
marker: ${marker}
draft: true
# expect:
#   done: true
# must:
#   - a sentence a good result makes true
# must-not:
#   - a sentence a good result never makes true
---

Why this case exists.
`;

export type Made = { written: string[]; made: string[]; caseDir: string };

/**
 * `case new {dataset}/{case}`: the case folder, its `input/` and its key's marker, in the
 * dataset's data folder, the key a draft; for a dataset not yet there, the folder
 * `evals/{dataset}/` with stub `target.ts` and `grading.ts`, and the line in `evals/.gitignore`
 * that keeps the local file out of git.
 */
export function newCase(
  evals: string,
  address: string,
  /** The project, when `evals/` is one: its datasets, wherever their data is. */
  workspace?: CaseWorkspace,
): Made {
  const known =
    workspace?.datasets.map((d) => ({ name: d.name, data: d.data.value })) ??
    folderDatasets(evals).map((d) => ({ name: d.name, data: d.dir }));
  const parts = address.split("/");
  let datasetName: string;
  let caseName: string;
  if (parts.length === 2) [datasetName, caseName] = parts as [string, string];
  else if (parts.length === 1) {
    if (known.length !== 1) {
      throw new Refusal(
        known.length === 0
          ? "case new takes {dataset}/{case} for the first case of a dataset"
          : `more than one dataset: case new takes {dataset}/{case} (${known.map((d) => d.name).join(", ")})`,
      );
    }
    datasetName = known[0]!.name;
    caseName = parts[0]!;
  } else throw new Refusal(`case new takes {dataset}/{case}, not ${address}`);
  for (const name of [datasetName, caseName]) {
    if (!NAME.test(name)) {
      throw new Refusal(
        `${name} is not a name: letters, digits, '.', '_' and '-', starting with a letter or digit`,
      );
    }
  }
  const dataDir = known.find((d) => d.name === datasetName)?.data ?? join(evals, datasetName);
  const caseDir = join(dataDir, "cases", caseName);
  if (existsSync(caseDir))
    throw new Refusal(`case ${datasetName}/${caseName} is already there: ${caseDir}`);
  const written: string[] = [];
  const write = (file: string, text: string) => {
    writeFileSync(file, text, { flag: "wx" });
    written.push(file);
  };
  if (!known.some((d) => d.name === datasetName)) {
    mkdirSync(dataDir, { recursive: true });
    const trialFile = join(dataDir, TARGET_FILE);
    if (!existsSync(trialFile)) write(trialFile, `${STUB_LINE} ${STUB_BODY}`);
    const gradingFile = join(dataDir, GRADING_FILE);
    if (!existsSync(gradingFile)) write(gradingFile, GRADING_STUB);
    const ignore = join(evals, ".gitignore");
    const lines = existsSync(ignore) ? readFileSync(ignore, "utf8").split("\n") : [];
    if (!lines.some((line) => line.trim() === LOCAL_FILE || line.trim() === `/${LOCAL_FILE}`)) {
      const before = lines.length > 0 && lines.at(-1) !== "" ? "\n" : "";
      appendFileSync(ignore, `${before}${LOCAL_FILE}\n`);
      written.push(ignore);
    }
  }
  const input = join(caseDir, "input");
  mkdirSync(input, { recursive: true });
  write(join(caseDir, KEY_FILE), key(newMarker()));
  return { written, made: [input], caseDir };
}
