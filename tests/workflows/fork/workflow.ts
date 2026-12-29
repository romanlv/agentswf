import { typed } from "agentswf/typebox";
import {
  type AgentPlacement,
  defineWorkflow,
  type ExecutionConfig,
  type WorkflowInvocation,
} from "agentswf/workflow";
import Type from "typebox";

/**
 * Each harness and placement that forks (story 016). A runtime named with `:compact` compacts its
 * worker before the fork, and one named with `>tui` or `>headless` forks into that placement
 * instead of its worker's; with `+sandbox` its worker runs in a private sandbox, its fork too. pi
 * summarizes only what is older than its last 20k tokens, so its worker skims an inventory before
 * compacting, as in `tests/workflows/compaction`. Cursor compacts in its TUI only.
 */
export const RUNTIMES = {
  claude: { execution: { harness: "claude", model: "claude-sonnet-5-6" } },
  "claude-headless": {
    execution: {
      harness: "claude",
      model: "claude-sonnet-5-6",
      placement: "headless",
    },
  },
  codex: { execution: { harness: "codex", model: "gpt-6-luna" } },
  "codex-headless": {
    execution: { harness: "codex", model: "gpt-6-luna", placement: "headless" },
  },
  pi: {
    execution: {
      harness: "pi",
      model: "openrouter/deepseek/deepseek-v4.1-flash-1017",
      placement: "headless",
    },
    inventoryLines: 2_000,
  },
  "pi-tui": {
    execution: { harness: "pi", model: "openrouter/deepseek/deepseek-v4.1-flash-1017" },
    inventoryLines: 2_000,
  },
  cursor: { execution: { harness: "cursor", model: "composer-2.5" } },
  "cursor-headless": {
    execution: { harness: "cursor", model: "composer-2.5", placement: "headless" },
  },
  agy: { execution: { harness: "agy", model: "gemini-4-neon-low" } },
  "agy-headless": {
    execution: { harness: "agy", model: "gemini-4-neon-low", placement: "headless" },
  },
} as const satisfies Record<string, { execution: ExecutionConfig; inventoryLines?: number }>;

type RuntimeName = keyof typeof RUNTIMES;

export type ForkCase = {
  runtime: RuntimeName;
  compact: boolean;
  into?: AgentPlacement;
  /** Its worker runs in a private sandbox, which its fork shares. */
  sandbox?: true;
};

export type ForkArgs = { cases: ForkCase[]; codename: string; release: string };

const NOTED = typed(Type.Object({ noted: Type.Boolean() }, { additionalProperties: false }));
const RECALLED = typed(
  Type.Object({ codename: Type.String(), release: Type.String() }, { additionalProperties: false }),
);

type Recalled = { codename: string; release: string };

export type ForkCheck = {
  name: string;
  /** What the fork recalled: the codename from its parent, and not the release told after. */
  fork?: Recalled;
  /** What the worker recalled: both. */
  worker?: Recalled;
  problem?: string;
};

/** Claude would save a note to its folder's memory, where every other agent there reads it. */
const IN_SESSION = "Keep it in this conversation only: save it to no file or memory.";

const RECALL =
  "Without running any command or reading any file: what is this project's codename, and what is its next release? Answer unknown for what you do not know.";

/** The codename and release the agents were checked against, beside their checks. */
export type ForkResult = { codename: string; release: string; checks: ForkCheck[] };

export const fork = defineWorkflow<ForkArgs, ForkResult>({
  meta: {
    name: "fork",
    description: "Fork one worker per harness and placement, then ask each what it knows.",
  },
  run: async (wf, args) => ({
    codename: args.codename,
    release: args.release,
    checks: await wf.parallel(
      args.cases,
      async (item): Promise<ForkCheck> => {
        const name = caseName(item);
        const key = keyOf(name);
        const worker = await wf.agents.open({
          key: `worker-${key}`,
          runtime: RUNTIMES[item.runtime].execution,
          ...(item.sandbox ? { sandbox: { srt: {} } } : {}),
        });
        const note = async (prompt: string) => {
          const { outcome } = await worker.run({ prompt, schema: NOTED, timeout: "4m" });
          return outcome.answered ? undefined : `${outcome.kind}: ${outcome.reason}`;
        };
        const recall = async (agent: typeof worker) => {
          const { outcome } = await agent.run({
            prompt: RECALL,
            schema: RECALLED,
            timeout: "4m",
          });
          return outcome.answered ? outcome.value : `${outcome.kind}: ${outcome.reason}`;
        };
        const problem = await note(
          `For later: this project's codename is ${args.codename}. ${IN_SESSION} Answer noted: true.`,
        );
        if (problem) return { name, problem };
        const runtime = RUNTIMES[item.runtime];
        if (item.compact && "inventoryLines" in runtime) {
          const skimmed = await note(inventory(runtime.inventoryLines));
          if (skimmed) return { name, problem: skimmed };
        }
        if (item.compact) {
          const compacted = await worker.compact({
            prompt: "Keep the project's codename.",
            timeout: "5m",
          });
          if (!compacted.answered) {
            return { name, problem: `compaction ${compacted.kind}: ${compacted.reason}` };
          }
        }
        // A fork its host refuses rejects, as an agent that will not open does, and fails the run.
        const fork = await worker.fork({
          key: `fork-${key}`,
          ...(item.into ? { runtime: { placement: item.into } } : {}),
        });
        const later = await note(
          `Also for later: its next release is ${args.release}. ${IN_SESSION} Answer noted: true.`,
        );
        if (later) return { name, problem: later };
        const [forked, worked] = await Promise.all([recall(fork), recall(worker)]);
        return {
          name,
          ...(typeof forked === "string" ? {} : { fork: forked }),
          ...(typeof worked === "string" ? {} : { worker: worked }),
          ...(typeof forked === "string"
            ? { problem: `fork: ${forked}` }
            : typeof worked === "string"
              ? { problem: `worker: ${worked}` }
              : {}),
        };
      },
      { label: "Forks" },
    ),
  }),
  prepare: parseArgs,
  present: ({ checks }) =>
    checks
      .map((check) =>
        check.problem
          ? `${check.name}: ${check.problem}`
          : `${check.name}: the fork recalled ${check.fork?.codename} and ${check.fork?.release}, the worker ${check.worker?.codename} and ${check.worker?.release}`,
      )
      .join("\n"),
});

/** Filler the agent reads and forgets, so pi has history older than its last 20k tokens. */
function inventory(lines: number): string {
  const rows = Array.from(
    { length: lines },
    (_, i) => `inventory line ${i + 1}: a clay pot, a rake, a bag of soil`,
  );
  return `Skim this inventory; nothing in it matters later. Answer noted: true.\n\n${rows.join("\n")}`;
}

/** A case's name as a key: `claude>headless` and `claude-headless` must stay apart. */
export function keyOf(name: string): string {
  return name.replace(":", ".").replace(">", ".to-").replace("+", ".");
}

function caseName(item: ForkCase): string {
  return `${item.runtime}${item.compact ? ":compact" : ""}${item.into ? `>${item.into}` : ""}${item.sandbox ? "+sandbox" : ""}`;
}

function parseArgs(invocation: WorkflowInvocation): ForkArgs {
  const names = invocation.argv.length === 0 ? Object.keys(RUNTIMES) : invocation.argv;
  const cases = names.map((name): ForkCase => {
    const match = /^([^:>+]+)(:compact)?(?:>(tui|headless))?(\+sandbox)?$/.exec(name);
    if (!match || !Object.hasOwn(RUNTIMES, match[1]!)) {
      throw new Error(
        `unknown case ${name}; expected a runtime, ${Object.keys(RUNTIMES).join(", ")}, with :compact, >tui or >headless, and +sandbox`,
      );
    }
    return {
      runtime: match[1] as RuntimeName,
      compact: match[2] !== undefined,
      ...(match[3] ? { into: match[3] as AgentPlacement } : {}),
      ...(match[4] ? { sandbox: true as const } : {}),
    };
  });
  if (new Set(cases.map(caseName)).size !== cases.length) throw new Error("name each case once");
  const code = () => `${Math.floor(1000 + Math.random() * 9000)}`;
  return { cases, codename: `HERON-${code()}`, release: `R${code()}` };
}

export default fork;
