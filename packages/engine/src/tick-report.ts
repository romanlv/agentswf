import type { TickResultJson } from "@agentswf/contract/records";
import type { Out } from "./command-line";
import { checkName } from "./host-readiness";
import { STUCK_AFTER } from "./run-state";

/** `awf tick --json`'s `"v"`, which its refusals carry too. */
export const TICK_V = 1 satisfies TickResultJson["v"];

type Happened = Required<Omit<TickResultJson, "v">>;

/** What one tick did, and what it couldn't: said as `--json` or as lines, and its exit code. */
export class TickReport {
  private readonly happened: Happened = {
    woke: [],
    failed: [],
    stuck: [],
    unreadable: [],
    notReady: [],
  };
  private troubled = false;

  constructor(private readonly out: Out) {}

  /** Something the tick couldn't do, said at once and in no `--json` document. */
  problem(sentence: string): void {
    this.troubled = true;
    this.out.stderr(`awf: ${sentence}`);
  }

  add(more: Partial<Happened>): void {
    const { happened } = this;
    happened.woke.push(...(more.woke ?? []));
    happened.failed.push(...(more.failed ?? []));
    happened.stuck.push(...(more.stuck ?? []));
    happened.unreadable.push(...(more.unreadable ?? []));
    happened.notReady.push(...(more.notReady ?? []));
  }

  /** Passes on what another engine's tick said on stderr, and that it failed. */
  child(stderr: string, code: number): void {
    for (const line of stderr.trimEnd().split("\n")) if (line) this.out.stderr(line);
    if (code !== 0) this.troubled = true;
  }

  /** Prints the tick, and gives its exit code. */
  print(json: boolean): number {
    const { woke, failed, stuck, unreadable, notReady } = this.happened;
    if (json) {
      const result: TickResultJson = {
        v: TICK_V,
        woke,
        ...(failed.length ? { failed } : {}),
        ...(stuck.length ? { stuck } : {}),
        ...(unreadable.length ? { unreadable } : {}),
        ...(notReady.length ? { notReady } : {}),
      };
      this.out.stdout(JSON.stringify(result));
    } else {
      for (const line of this.unresolved()) this.out.stderr(`awf: ${line}`);
      for (const { did, ref, why } of woke) this.out.stdout(`${did} ${ref}: ${why}`);
    }
    return this.troubled || this.unresolved().length > 0 ? 1 : 0;
  }

  /** A line for each thing left until someone acts; any of them fails the tick. */
  private unresolved(): string[] {
    const { failed, stuck, unreadable, notReady } = this.happened;
    const [runs, are] =
      unreadable.length === 1 ? ["1 run", "is"] : [`${unreadable.length} runs`, "are"];
    return [
      ...failed.map(
        (ref) =>
          `${ref}, the last its schedule started, did not complete and is not retried; awf runs ${ref} says why`,
      ),
      ...stuck.map(
        (ref) =>
          `${ref} failed ${STUCK_AFTER} times in a row and is not woken; awf runs ${ref} says what to run next`,
      ),
      ...notReady.flatMap(({ ref, checks }) =>
        checks.map(
          (check) => `${ref} is not woken, its ${checkName(check)} not ready: ${check.reason}`,
        ),
      ),
      ...(unreadable.length > 0
        ? [`${runs} with events can't be read and ${are} not woken; awf runs says why`]
        : []),
    ];
  }
}
