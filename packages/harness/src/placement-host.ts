import { type AgentExecution, type AgentPlacement, placementOf } from "@agentswf/contract/workflow";
import type {
  AgentRunHost,
  AgentRunHostFactory,
  CallingSession,
  HarnessRunSnapshot,
} from "./adapter";
import { runHostCleanup } from "./run-host-cleanup";
import type { SessionAccounting } from "./usage/accounting";

type Side = AgentPlacement | "caller";

function sideOf(execution: AgentExecution): Side {
  return execution.caller ? "caller" : placementOf(execution);
}

/**
 * One run host over a pane host and a headless one. Each agent goes to the host its placement
 * names, and each side opens only when an agent first needs it, so a run that is all headless
 * never starts a terminal workspace. The engine still sees one host with one cleanup.
 */
export function createPlacementHostFactory(
  hosts: Readonly<Record<AgentPlacement, AgentRunHostFactory>> & {
    /** The calling session's host, for the agent whose execution says `caller` (ADR 0010). */
    caller?: AgentRunHostFactory;
    /**
     * The session the run was started from, where the caller's host does not give it: one waiting
     * on `awf run`, or why there is none to fork; see `AgentRunHostFactory.calling`.
     */
    calling?: CallingSession | string;
  },
): AgentRunHostFactory {
  const accounting = placedAccounting(hosts);
  const caller = hosts.caller?.caller;
  const calling = hosts.caller?.calling ?? hosts.calling;
  return {
    ...(accounting ? { accounting } : {}),
    ...(caller ? { caller } : {}),
    ...(calling ? { calling } : {}),
    async openRun(spec) {
      const opening = new Map<Side, Promise<AgentRunHost>>();
      const opened: AgentRunHost[] = [];
      const cleanup = runHostCleanup(async (reason) => {
        // A side still opening is closed once it is up; one that failed to open holds nothing.
        const sides = await Promise.allSettled(opening.values());
        return Promise.allSettled(
          sides.flatMap((side) => (side.status === "fulfilled" ? [side.value.close(reason)] : [])),
        );
      });
      const side = (placement: Side): Promise<AgentRunHost> => {
        let host = opening.get(placement);
        if (!host) {
          const factory = hosts[placement];
          if (!factory) return Promise.reject(new Error("this run has no calling session"));
          host = factory.openRun(spec);
          opening.set(placement, host);
          void host.then(
            (ready) => opened.push(ready),
            () => undefined,
          );
        }
        return host;
      };
      const host: AgentRunHost = {
        async openAgent(request) {
          if (cleanup.state !== "running") throw new Error("run host is closed");
          return (await side(sideOf(request.execution))).openAgent(request);
        },
        inspect(): HarnessRunSnapshot {
          return { state: cleanup.state, agents: opened.flatMap((side) => side.inspect().agents) };
        },
        close: cleanup.close,
      };
      return host;
    },
  };
}

/**
 * Each agent is read and billed by the side that ran it, since how it ran decides who pays. Both
 * sides build theirs with `createSessionAccounting`, so either one's pacing is the other's.
 */
function placedAccounting(
  hosts: Readonly<Record<AgentPlacement, AgentRunHostFactory>> & { caller?: AgentRunHostFactory },
): SessionAccounting | undefined {
  const paced = hosts.tui.accounting ?? hosts.headless.accounting;
  if (!paced) return undefined;
  const of = (execution: AgentExecution) => hosts[sideOf(execution)]?.accounting;
  return {
    pollMs: paced.pollMs,
    stalledMs: paced.stalledMs,
    statusMs: paced.statusMs,
    async read(execution, sessions, cwd, home) {
      return of(execution)?.read(execution, sessions, cwd, home);
    },
    async billing(execution, records) {
      return (await of(execution)?.billing(execution, records)) ?? "unknown";
    },
  };
}
