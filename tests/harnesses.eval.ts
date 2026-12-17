import { join } from "node:path";
import type { QuickCheckResult } from "../examples/quick-check/workflow";
import type { OutputRecord } from "../packages/contract/src/records";
import { assertLiveOptIn, recorded, report, runLive } from "./live";

/**
 * Every harness awf runs, live, on its cheapest model: each headless, and claude, pi, cursor and agy in a
 * Herdr pane, each answering a follow-up in the same session. Each must answer right through
 * `wfa result`, and each agent's spend must be read on its subscription, but cursor's: what it bills
 * is unknown, and in a pane it prints no usage. One run of nine agents, about 40 s and $0.26 at
 * list prices.
 */
const QUICK_CHECK = join(import.meta.dir, "../examples/quick-check/workflow.ts");
const HARNESSES = [
  "codex",
  "pi",
  "pi-tui",
  "claude",
  "claude-headless",
  "cursor",
  "cursor-tui",
  "agy",
  "agy-tui",
] as const;

export function problems(exitCode: number, record: OutputRecord | undefined): string[] {
  if (exitCode !== 0 || record?.outcome !== "completed") {
    return [`run did not succeed: exit ${exitCode}, outcome ${record?.outcome ?? "missing"}`];
  }
  const { checks } = record.value as QuickCheckResult;
  const found: string[] = [];
  for (const harness of HARNESSES) {
    const check = checks.find((candidate) => candidate.runtime === harness);
    const expectedAnswers = 2;
    const right = check?.answers.filter((answer) => answer.answer === answer.expected).length ?? 0;
    if (right !== expectedAnswers) {
      found.push(`${harness}: ${right} of ${expectedAnswers} answers right`);
    }
  }
  for (const agent of record.accounting.byAgent) {
    const cursor = agent.execution.harness === "cursor";
    if (agent.known !== agent.agents && !(cursor && agent.execution.placement !== "headless")) {
      found.push(`${agent.agent}: usage unknown`);
    }
    if (agent.billing !== (cursor ? "unknown" : "subscription")) {
      found.push(`${agent.agent}: billing ${agent.billing}`);
    }
  }
  if (record.accounting.byAgent.length !== HARNESSES.length) {
    found.push(
      `${record.accounting.byAgent.length} agents accounted, expected ${HARNESSES.length}`,
    );
  }
  return found;
}

if (import.meta.main) {
  assertLiveOptIn();
  const { exitCode, record } = await runLive("harnesses", QUICK_CHECK, HARNESSES, {
    timeout: "5m",
  });
  report(problems(exitCode, record), recorded(record));
}
