import * as fc from "fast-check";
import {
  type AccountingFigures,
  type ModelSpend,
  OP_FILE_VERSIONS,
  type TokenUsage,
} from "../../packages/contract/src/records";
import { costOf, type PriceTable } from "../../packages/engine/src/accounting/prices";
import {
  attemptsSpent,
  type RecordedOp,
  runEstimate,
} from "../../packages/engine/src/accounting/spent";
import { attemptAccounting, sumAttempts } from "../../packages/engine/src/accounting/summary";
import { addTokens } from "../../packages/engine/src/accounting/tokens";
import { property } from "./property";

const AT = "2026-10-11T09:00:00.000Z";
const later = (ms: number) => new Date(Date.parse(AT) + ms).toISOString();
const NONE: TokenUsage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };

const RATE = { input: 4, output: 20, cacheRead: 0.5, cacheWrite5m: 5, cacheWrite1h: 8 };
const prices: PriceTable = {
  basis: "test",
  rate: (model) => ({ big: RATE, small: { ...RATE, output: 2 } })[model],
};

const amount = fc.nat({ max: 1_000_000 });
const tokens: fc.Arbitrary<TokenUsage> = fc
  .record({ input: amount, cacheRead: amount, cacheWrite: amount, output: amount })
  .chain((all) =>
    fc
      .record(
        { cacheWrite1h: fc.nat({ max: all.cacheWrite }), reasoning: fc.nat({ max: all.output }) },
        { requiredKeys: [] },
      )
      .map((parts) => ({ ...all, ...parts })),
  );
const spend: fc.Arbitrary<ModelSpend> = fc.record({
  model: fc.constantFrom("big", "small", "unpriced"),
  delegated: fc.boolean(),
  tokens,
});
const stage = fc.option(fc.constantFrom("plan", "build"), { nil: undefined });

const agentOp = fc.record({
  attempt: fc.integer({ min: 1, max: 3 }),
  stage,
  agent: fc.constantFrom("author", "reviewer"),
  /** Undefined: its sessions could not be read. */
  spend: fc.option(fc.array(spend, { maxLength: 3 }), { nil: undefined }),
  took: fc.nat({ max: 60_000 }),
  reported: fc.option(fc.nat({ max: 100 }), { nil: undefined }),
});

const recorded = (op: typeof agentOp extends fc.Arbitrary<infer T> ? T : never, n: number) =>
  ({
    op: {
      version: OP_FILE_VERSIONS.op,
      kind: "turn",
      id: `op-${n}`,
      attempt: op.attempt,
      at: AT,
      question: "?",
      agent: op.agent,
      execution: { harness: "claude", model: "big" },
      cwd: "/repo",
      ...(op.stage === undefined ? {} : { stage: op.stage }),
    },
    spend: {
      version: OP_FILE_VERSIONS.spend,
      billing: op.reported === undefined ? "subscription" : "metered",
      deliveredAt: AT,
      settledAt: later(op.took),
      ...(op.spend === undefined ? {} : { spend: op.spend }),
      ...(op.reported === undefined
        ? {}
        : { reportedCost: { amount: op.reported, currency: "USD" } }),
    },
  }) satisfies RecordedOp;

/** What the operations' own records add up to. */
function added(ops: readonly ReturnType<typeof recorded>[]) {
  let total = NONE;
  let delegated = NONE;
  let cost = 0;
  let reported = 0;
  let agentMs = 0;
  for (const { spend: record } of ops) {
    agentMs += Date.parse(record.settledAt) - Date.parse(AT);
    reported += "reportedCost" in record ? record.reportedCost!.amount : 0;
    for (const { model, tokens: used, delegated: byOther } of record.spend ?? []) {
      total = addTokens(total, used);
      if (byOther) delegated = addTokens(delegated, used);
      const rate = prices.rate(model);
      if (rate) cost += costOf(used, rate);
    }
  }
  return { tokens: total, delegated, cost, reported, agentMs };
}

function same(what: string, figures: AccountingFigures, expected: ReturnType<typeof added>) {
  const near = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));
  const whole = ({ cacheWrite1h = 0, reasoning = 0, ...rest }: TokenUsage) => ({
    ...rest,
    cacheWrite1h,
    reasoning,
  });
  if (
    !Bun.deepEquals(whole(figures.tokens), whole(expected.tokens)) ||
    !Bun.deepEquals(whole(figures.delegated), whole(expected.delegated)) ||
    figures.agentMs !== expected.agentMs ||
    (figures.reportedCost ?? 0) !== expected.reported ||
    !near(figures.estimate ?? 0, expected.cost)
  )
    throw new Error(`${what}: ${JSON.stringify(figures)}, not ${JSON.stringify(expected)}`);
}

property(
  "a run's totals, and each stage's and attempt's, are its operations' records added up",
  fc.array(agentOp, { maxLength: 8 }),
  (given) => {
    const ops = given.map(recorded);
    const attempts = [1, 2, 3].map((attempt) => ({ attempt, started: AT, ended: later(60_000) }));
    const spent = attemptsSpent(ops, attempts, prices);
    const run = sumAttempts(spent.map(({ accounting }) => attemptAccounting(accounting)));
    same("the run", run.totals, added(ops));
    if ((runEstimate(spent) ?? 0) !== (run.totals.estimate ?? 0)) throw new Error("runEstimate");
    const stages = [...new Set(ops.map(({ op }) => op.stage ?? "(no stage)"))];
    if (run.grouping === "stages") {
      if (stages.length !== run.byStage.length) throw new Error(`stages ${stages}`);
      for (const row of run.byStage)
        same(
          row.stage,
          row,
          added(ops.filter(({ op }) => (op.stage ?? "(no stage)") === row.stage)),
        );
    }
    for (const { attempt, accounting } of spent) {
      const own = added(ops.filter(({ op }) => op.attempt === attempt));
      same(`attempt ${attempt}`, accounting.totals, own);
      const byModel = accounting.byModel.reduce((sum, { estimate = 0 }) => sum + estimate, 0);
      if (Math.abs(byModel - own.cost) > 1e-9 * Math.max(1, own.cost))
        throw new Error(`by model ${byModel}, not ${own.cost}`);
    }
  },
);
