import * as fc from "fast-check";
import {
  type CaseScore,
  type Decision,
  type MetricSpec,
  type PairedOptions,
  pairedComparison,
} from "../../packages/lab/src/shared/compare";
import type { ComparisonInput } from "../../packages/lab/src/shared/compare/types";
import { property } from "./property";

const NAMES = ["recall", "precision", "noise"] as const;

/** Eighths, one or two trials a case: their sums are exact, so two orders of adding them agree. */
const eighth = fc.integer({ min: 0, max: 8 }).map((n) => n / 8);
const score = fc.record({
  outcome: fc.oneof(
    { weight: 18, arbitrary: fc.constant("scored" as const) },
    { weight: 1, arbitrary: fc.constantFrom("workflow-failed" as const, "missing" as const) },
  ),
  metrics: fc.record({
    recall: eighth,
    precision: fc.option(eighth, { freq: 9 }),
    noise: eighth,
  }),
}) satisfies fc.Arbitrary<Pick<CaseScore, "outcome" | "metrics">>;

/** One column's trials: `lift` moves its recall, so that columns often do differ. */
const column = (cases: number) =>
  fc
    .tuple(
      fc.constantFrom(-2, -1, 0, 0, 1, 2),
      fc.array(fc.array(score, { minLength: 1, maxLength: 2 }), {
        minLength: cases,
        maxLength: cases,
      }),
    )
    .map(([lift, all]) =>
      all.flatMap((trials, n) =>
        trials.map(
          ({ outcome, metrics }, trial): CaseScore => ({
            case: `case-${n}`,
            trial,
            outcome,
            metrics: { ...metrics, recall: metrics.recall + lift },
          }),
        ),
      ),
    );

const margin = fc.constantFrom(0, 0.125, 0.5);
const options: fc.Arbitrary<PairedOptions> = fc
  .record(
    {
      guards: fc.record({ metric: fc.constant("precision"), margin }).map((guard) => [guard]),
      equivalence: margin,
      looks: fc.constant([5]),
      minGain: margin,
      minWon: fc.integer({ min: 0, max: 6 }),
    },
    { requiredKeys: [] },
  )
  .chain((rule) =>
    (rule.equivalence === undefined
      ? fc.constant({})
      : fc.record(
          { tiebreak: fc.record({ metric: fc.constant("noise"), margin }).map((one) => [one]) },
          { requiredKeys: [] },
        )
    ).map((tiebreak) => ({ primary: "recall", ...rule, ...tiebreak })),
  );
const specs: fc.Arbitrary<MetricSpec[]> = fc
  .tuple(...NAMES.map(() => fc.constantFrom<MetricSpec["onFailure"]>(0, "missing")))
  .map((onFailure) =>
    NAMES.map((name, n) => ({
      name,
      direction: name === "noise" ? "lower" : "higher",
      onFailure: onFailure[n]!,
    })),
  );

const compared = fc.constantFrom(5, 6, 8).chain((cases) =>
  fc.record({
    options,
    input: fc.record({
      reference: column(cases),
      column: column(cases),
      metrics: specs,
      planned: fc.constantFrom(cases, cases, cases, 8),
    }) satisfies fc.Arbitrary<ComparisonInput>,
  }),
);

const verdict = ({ decision, stop }: Decision) => `${decision}${stop ? ", stop" : ""}`;

property(
  "a column is never better or worse than itself, nor better than one that is better than it",
  compared,
  ({ options, input }) => {
    const { compare } = pairedComparison(options);
    const itself = compare({ ...input, reference: input.column.toReversed() });
    if (itself.decision === "better" || itself.decision === "worse")
      throw new Error(`itself: ${itself.reason}`);
    const swapped = { ...input, reference: input.column, column: input.reference };
    const [one, other] = [compare(input), compare(swapped)];
    if (one.decision === "better" && other.decision === "better")
      throw new Error(`${one.reason}; ${other.reason}`);
    for (const [n, { won, tied, lost, difference, interval }] of one.metrics.entries()) {
      const back = other.metrics[n]!;
      const mirrored = interval && [-interval[1], -interval[0]];
      if (
        !Bun.deepEquals([won, tied, lost], [back.lost, back.tied, back.won]) ||
        (difference ?? 0) + (back.difference ?? 0) !== 0 ||
        !(mirrored ?? []).every((end, side) => Math.abs(end - back.interval![side]!) < 1e-9)
      )
        throw new Error(`${JSON.stringify(one.metrics[n])}, back ${JSON.stringify(back)}`);
    }
  },
);

property(
  "a verdict doesn't turn on the order trials came in, or on a metric being counted down instead of up",
  compared,
  ({ options, input }) => {
    const { compare } = pairedComparison(options);
    const given = verdict(compare(input));
    const reordered = verdict(
      compare({
        ...input,
        reference: input.reference.toReversed(),
        column: input.column.toSorted((a, b) => a.trial - b.trial),
      }),
    );
    const negate = (trials: readonly CaseScore[]) =>
      trials.map((trial) => ({
        ...trial,
        metrics: Object.fromEntries(
          Object.entries(trial.metrics).map(([name, value]) => [
            name,
            value === null ? null : -value,
          ]),
        ),
      }));
    const negated = verdict(
      compare({
        ...input,
        reference: negate(input.reference),
        column: negate(input.column),
        metrics: input.metrics.map((metric) => ({
          ...metric,
          direction: metric.direction === "higher" ? "lower" : "higher",
        })),
      }),
    );
    if (given !== reordered || given !== negated)
      throw new Error(`${given}; reordered ${reordered}; negated ${negated}`);
  },
);
