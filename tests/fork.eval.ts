import { join } from "node:path";
import { type ForkResult, keyOf } from "../examples/fork/workflow";
import type { OutputRecord, SettledOperation } from "../packages/contract/src/records";
import { assertLiveOptIn, recorded, report, runLive } from "./live";

/**
 * Forks on every harness and placement, with and without compaction, live (story 016): a worker
 * notes a codename, may compact, is forked, then notes a release. Each fork must answer the codename
 * through its own channel and not know the release, and the worker both. Each fork's first operation
 * must read most of its prompt from its parent's cache, but where cursor runs in a pane, and agy's. One run of 44 agents, about two minutes and ~$2.80 at list prices, its headless claude
 * metered, the rest on subscriptions.
 */
const FORK = join(import.meta.dir, "../examples/fork/workflow.ts");

export const CASES = [
  "claude",
  "claude:compact",
  "claude>headless",
  "claude-headless",
  "claude-headless:compact",
  "claude-headless>tui",
  "codex",
  "codex:compact",
  "codex-headless",
  "codex-headless:compact",
  "pi",
  "pi:compact",
  "cursor",
  "cursor:compact",
  "cursor-headless",
  "cursor-headless>tui",
  "agy",
  "agy:compact",
  "agy>headless",
  "agy-headless",
  "agy-headless:compact",
  "agy-headless>tui",
];

/**
 * A TUI cursor prints no usage, so its fork's cache cannot be read (story 019). An agy fork's first
 * request reads none of its parent's cache, which its later ones within the turn do read: agy's
 * prompt names its conversation, which a fork changes (findings/antigravity-harness.md).
 */
function unread(name: string): boolean {
  if (name.startsWith("agy")) return true;
  const into = /[>](tui|headless)/.exec(name)?.[1];
  return (
    name.startsWith("cursor") &&
    (into ?? (name.startsWith("cursor-headless") ? "headless" : "tui")) === "tui"
  );
}

/** A fork reads at least this share of its first operation's prompt from the cache. */
const CACHED = 0.5;

/** The share of an operation's prompt read from the cache; undefined where none was read. */
export function cachedShare(operation: SettledOperation | undefined): number | undefined {
  const tokens = operation?.spend?.map((spend) => spend.tokens);
  if (!tokens?.length) return undefined;
  const read = tokens.reduce((sum, t) => sum + t.cacheRead, 0);
  const all = tokens.reduce((sum, t) => sum + t.input + t.cacheRead + t.cacheWrite, 0);
  return all === 0 ? undefined : read / all;
}

export function problems(exitCode: number, record: OutputRecord | undefined): string[] {
  if (exitCode !== 0 || record?.outcome !== "completed") {
    return [`run did not succeed: exit ${exitCode}, outcome ${record?.outcome ?? "missing"}`];
  }
  const { checks, ...args } = record.value as ForkResult;
  const found: string[] = [];
  for (const check of checks) {
    if (check.problem) found.push(`${check.name}: ${check.problem}`);
    const fork = check.fork;
    const worker = check.worker;
    if (fork && fork.codename !== args.codename) {
      found.push(`${check.name}: the fork recalled ${fork.codename}, not ${args.codename}`);
    }
    if (fork && fork.release === args.release) {
      found.push(`${check.name}: the fork knew the release told after it`);
    }
    if (worker && (worker.codename !== args.codename || worker.release !== args.release)) {
      found.push(`${check.name}: the worker recalled ${worker.codename} and ${worker.release}`);
    }
    if (unread(check.name)) continue;
    const first = record.usage.find((usage) => usage.agent === `fork-${keyOf(check.name)}`);
    const share = cachedShare(first);
    if (share === undefined || share < CACHED) {
      found.push(`${check.name}: the fork's first turn read ${share ?? "nothing"} from the cache`);
    }
  }
  return found;
}

if (import.meta.main) {
  assertLiveOptIn();
  const cases = process.argv.slice(2);
  const { exitCode, record } = await runLive("fork", FORK, cases.length > 0 ? cases : CASES, {
    timeout: "20m",
  });
  const succeeded = record?.outcome === "completed" ? (record.value as ForkResult).checks : [];
  report(problems(exitCode, record), {
    checks: succeeded.map((check) => ({
      ...check,
      cached: cachedShare(
        record?.usage.find((usage) => usage.agent === `fork-${keyOf(check.name)}`),
      ),
    })),
    ...recorded(record),
  });
}
