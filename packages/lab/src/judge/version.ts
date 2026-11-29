/**
 * The criteria judge's own version, its workflow's `meta.version`. A dataset's `sentences` grader
 * gives the version its grades are kept under; this one stands in only for a judge `score --judge`
 * names where `grading.ts` lists no `sentences`. It is in every criteria grade's settings too, so
 * a change to the judge's prompt, bumped here, judges every criterion again.
 */
export const JUDGE_VERSION = "1.0.0";
