import { typed } from "agentswf/typebox";
import {
  defineWorkflow,
  type ExecutionConfig,
  type JsonValue,
  type TurnOutcome,
  type WorkflowInvocation,
} from "agentswf/workflow";
import Type from "typebox";

/**
 * A cheap model for each, so a check costs cents. Each runs headless, and claude, pi, cursor and agy
 * in their TUI as well.
 */
export const RUNTIMES = {
  codex: { harness: "codex", model: "gpt-6-luna", placement: "headless" },
  pi: {
    harness: "pi",
    model: "openrouter/deepseek/deepseek-v4.1-flash-1017",
    placement: "headless",
  },
  "pi-tui": { harness: "pi", model: "openrouter/deepseek/deepseek-v4.1-flash-1017" },
  claude: { harness: "claude", model: "claude-sonnet-5-6" },
  "claude-headless": { harness: "claude", model: "claude-haiku-5-5", placement: "headless" },
  cursor: { harness: "cursor", model: "composer-2.5", placement: "headless" },
  "cursor-tui": { harness: "cursor", model: "composer-2.5" },
  agy: { harness: "agy", model: "gemini-4-neon-medium", placement: "headless" },
  "agy-tui": { harness: "agy", model: "gemini-4-neon-medium" },
} as const satisfies Record<string, ExecutionConfig>;

type RuntimeName = keyof typeof RUNTIMES;

const ANSWER_SCHEMA = typed(
  Type.Object({ answer: Type.Integer() }, { additionalProperties: false }),
);
/**
 * The follow-up names no number, so only an agent that kept the first question's context can get it
 * right: a headless agent's resumed session, or a TUI agent's same pane.
 */
const QUESTIONS = [
  {
    prompt: "What is 17 multiplied by 23? Work it out yourself; do not run any code.",
    expected: 17 * 23,
  },
  {
    prompt: "Add 9 to the number you gave in your last answer. Do not run any code.",
    expected: 17 * 23 + 9,
  },
] as const;

export type QuickCheckArgs = { runtimes: RuntimeName[] };

export type QuickAnswer = {
  outcome: TurnOutcome<JsonValue>["kind"];
  expected: number;
  answer?: number;
  reason?: string;
};

export type QuickCheck = { runtime: RuntimeName; answers: QuickAnswer[] };

export type QuickCheckResult = { checks: QuickCheck[] };

export const quickCheck = defineWorkflow<QuickCheckArgs, QuickCheckResult>({
  meta: {
    name: "quick-check",
    description: "Ask one agent per runtime questions with known answers.",
  },
  async run(wf, args) {
    const checks = await wf.parallel(
      args.runtimes,
      async (runtime): Promise<QuickCheck> => {
        const execution: ExecutionConfig = RUNTIMES[runtime];
        const agent = await wf.agents.open({ key: `check-${runtime}`, runtime: execution });
        const answers: QuickAnswer[] = [];
        for (const { prompt, expected } of QUESTIONS) {
          const { outcome } = await agent.run({
            prompt,
            schema: ANSWER_SCHEMA,
            timeout: "3m",
          });
          if (!outcome.answered) {
            answers.push({ outcome: outcome.kind, expected, reason: outcome.reason });
            break;
          }
          answers.push({ outcome: outcome.kind, expected, answer: outcome.value.answer });
        }
        return { runtime, answers };
      },
      { label: "Quick check" },
    );
    return { checks };
  },
  prepare: parseRuntimes,
  present: ({ checks }) =>
    checks
      .map(
        ({ runtime, answers }) =>
          `${runtime}: ${answers
            .map((step) =>
              step.answer === undefined
                ? `${step.outcome}: ${step.reason}`
                : `${step.answer === step.expected ? "right" : "wrong"} (${step.answer})`,
            )
            .join(", then ")}`,
      )
      .join("\n"),
});

function parseRuntimes(invocation: WorkflowInvocation): QuickCheckArgs {
  const names = invocation.argv.length === 0 ? ["codex"] : invocation.argv;
  for (const name of names) {
    if (!Object.hasOwn(RUNTIMES, name)) {
      throw new Error(`unknown runtime ${name}; expected ${Object.keys(RUNTIMES).join(", ")}`);
    }
  }
  if (new Set(names).size !== names.length) throw new Error("name each runtime once");
  return { runtimes: names as RuntimeName[] };
}

export default quickCheck;
