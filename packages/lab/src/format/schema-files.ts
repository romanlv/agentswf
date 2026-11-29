import { FinalSchema, LoopSchema, ProposalSchema, SpreadSchema, TrySchema } from "./loop";
import {
  CaseCheckSchema,
  CaseConfigSchema,
  CasePlanSchema,
  CaseReportSchema,
  CaseRunsSchema,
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

/** The case kind's published JSON Schemas, by file name under `packages/lab/schema/`. */
export const CASE_SCHEMA_FILES = {
  "local.json": { title: "awf-lab's evals/awf-lab.local.json", schema: LocalFileSchema },
  "case-key.schema.json": { title: "awf-lab case key, its frontmatter", schema: KeySchema },
  "case-run.schema.json": { title: "awf-lab run of cases", schema: RunRecordSchema },
  "case-trial.schema.json": { title: "awf-lab case trial", schema: TrialRecordSchema },
  "case-score.schema.json": { title: "awf-lab case score", schema: ScoreRecordSchema },
  "case-good-record.schema.json": {
    title: "awf-lab case's known good record, key/good/record.json",
    schema: GoodRecordSchema,
  },
  "case-grade.schema.json": { title: "awf-lab grade folder's grade.json", schema: GradeFileSchema },
  "case-previous.schema.json": {
    title: "awf-lab grade folder's previous.json",
    schema: PreviousSchema,
  },
  "case-report.schema.json": {
    title: "awf-lab run, score and report --json",
    schema: CaseReportSchema,
  },
  "case-plan.schema.json": { title: "awf-lab --dry-run --json", schema: CasePlanSchema },
  "case-check.schema.json": { title: "awf-lab case check --json", schema: CaseCheckSchema },
  "case-runs.schema.json": { title: "awf-lab runs --json", schema: CaseRunsSchema },
  "case-config.schema.json": { title: "awf-lab config --json", schema: CaseConfigSchema },
  "case-loop-report.schema.json": {
    title: "awf-lab report --loop --json",
    schema: LoopReportSchema,
  },
  "case-label.schema.json": { title: "awf-lab label", schema: LabelRecordSchema },
  "case-loop.schema.json": { title: "awf-lab loop's loop.json", schema: LoopSchema },
  "case-try.schema.json": { title: "awf-lab loop's try.json", schema: TrySchema },
  "case-proposal.schema.json": { title: "awf-lab loop's proposal.json", schema: ProposalSchema },
  "case-final.schema.json": { title: "awf-lab loop's final check", schema: FinalSchema },
  "case-spread.schema.json": { title: "awf-lab loop's spread.json", schema: SpreadSchema },
} as const;

export type CaseSchemaName = keyof typeof CASE_SCHEMA_FILES;

export function renderCaseSchemaFile(name: CaseSchemaName): string {
  const { title, schema } = CASE_SCHEMA_FILES[name];
  return `${JSON.stringify({ $schema: DRAFT, title, ...schema }, null, 2)}\n`;
}
