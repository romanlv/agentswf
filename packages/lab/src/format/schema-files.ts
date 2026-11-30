import { FinalSchema, LoopSchema, ProposalSchema, SpreadSchema, TrySchema } from "./loop";
import {
  LabCheckSchema,
  LabConfigSchema,
  LabPlanSchema,
  LabReportSchema,
  LabRunsSchema,
  LoopReportSchema,
} from "./output";
import {
  GoodRecordSchema,
  GradeFileSchema,
  LabelRecordSchema,
  PreviousSchema,
  RunRecordSchema,
  ScoreRecordSchema,
  TrialRecordSchema,
} from "./records";
import { KeySchema, LocalFileSchema } from "./settings";

const DRAFT = "https://json-schema.org/draft/2020-12/schema";

/** The lab's published JSON Schemas, by file name under `packages/lab/schema/`. */
export const LAB_SCHEMA_FILES = {
  "local.json": { title: "awf-lab's evals/awf-lab.local.json", schema: LocalFileSchema },
  "lab-key.schema.json": { title: "awf-lab case key, its frontmatter", schema: KeySchema },
  "lab-run.schema.json": { title: "awf-lab lab run", schema: RunRecordSchema },
  "lab-trial.schema.json": { title: "awf-lab trial", schema: TrialRecordSchema },
  "lab-score.schema.json": { title: "awf-lab trial score", schema: ScoreRecordSchema },
  "lab-good-record.schema.json": {
    title: "awf-lab case's known good record, key/good/record.json",
    schema: GoodRecordSchema,
  },
  "lab-grade.schema.json": { title: "awf-lab grade folder's grade.json", schema: GradeFileSchema },
  "lab-previous.schema.json": {
    title: "awf-lab grade folder's previous.json",
    schema: PreviousSchema,
  },
  "lab-report.schema.json": {
    title: "awf-lab run, score and report --json",
    schema: LabReportSchema,
  },
  "lab-plan.schema.json": { title: "awf-lab --dry-run --json", schema: LabPlanSchema },
  "lab-check.schema.json": { title: "awf-lab case check --json", schema: LabCheckSchema },
  "lab-runs.schema.json": { title: "awf-lab runs --json", schema: LabRunsSchema },
  "lab-config.schema.json": { title: "awf-lab config --json", schema: LabConfigSchema },
  "lab-loop-report.schema.json": {
    title: "awf-lab report --loop --json",
    schema: LoopReportSchema,
  },
  "lab-label.schema.json": { title: "awf-lab label", schema: LabelRecordSchema },
  "lab-loop.schema.json": { title: "awf-lab loop's loop.json", schema: LoopSchema },
  "lab-try.schema.json": { title: "awf-lab loop's try.json", schema: TrySchema },
  "lab-proposal.schema.json": { title: "awf-lab loop's proposal.json", schema: ProposalSchema },
  "lab-final.schema.json": { title: "awf-lab loop's final check", schema: FinalSchema },
  "lab-spread.schema.json": { title: "awf-lab loop's spread.json", schema: SpreadSchema },
} as const;

export type LabSchemaName = keyof typeof LAB_SCHEMA_FILES;

export function renderLabSchemaFile(name: LabSchemaName): string {
  const { title, schema } = LAB_SCHEMA_FILES[name];
  return `${JSON.stringify({ $schema: DRAFT, title, ...schema }, null, 2)}\n`;
}
