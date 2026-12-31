import type { SandboxRecord } from "@agentswf/contract/records";
import type { TrialRecord } from "../format/records";
import type { ResolvedNetwork } from "../format/settings";

export type Reach = NonNullable<TrialRecord["reach"]>;

/** An agent as its `agent-opened` line has it. */
export type OpenedAgent = {
  agent: string;
  harness: string;
  sandbox?: string;
  /** The model domains its harness added to its sandbox. */
  domains?: readonly string[];
};

export type ReachInput = {
  opened: readonly OpenedAgent[];
  /** Every agent the run's sessions and turns name. */
  named: readonly string[];
  /** Each sandbox the run opened: the run record's, else its `sandbox-opened` lines. */
  sandboxes: readonly Pick<SandboxRecord, "key" | "provider" | "spec">[];
  /** `sandbox.network`, resolved. */
  network: ResolvedNetwork;
};

/** Harnesses that keep their web tools whatever a sandbox says. */
const KEEPS_WEB = new Set(["cursor"]);

/** What each agent whose harness keeps its web tools does against a `sandbox.network` without them. */
export function keptWeb(agents: readonly OpenedAgent[], webSearch: boolean): string[] {
  if (webSearch) return [];
  return agents
    .filter((a) => KEEPS_WEB.has(a.harness))
    .map(
      (a) =>
        `agent ${a.agent} runs ${a.harness}, which keeps its web tools, and sandbox.network.webSearch doesn't allow web search`,
    );
}

/**
 * Whether `domain` is within `allowed`: the same name, or `*.x` covering `a.x` and `*.a.x`, never
 * `x` itself.
 */
export function covers(allowed: string, domain: string): boolean {
  if (allowed === domain) return true;
  if (!allowed.startsWith("*.")) return false;
  const suffix = allowed.slice(1);
  return domain.endsWith(suffix) && domain.length > suffix.length;
}

/** Whether a socket is one `allowed` names, or inside a folder it names. */
function socketCovered(allowed: readonly string[], socket: string): boolean {
  const path = socket.replace(/\/+$/, "");
  return allowed.some((each) => {
    const listed = each.replace(/\/+$/, "");
    return path === listed || path.startsWith(`${listed}/`);
  });
}

/**
 * Every agent of a trial ran in a sandbox reaching no more than `sandbox.network`: checked after
 * the run from its own records. A check after the fact, not a wall.
 */
export function checkReach({ opened, named, sandboxes, network: allowed }: ReachInput): Reach {
  const problems: string[] = [];
  const known = new Set(opened.map((a) => a.agent));
  const keys = new Set(sandboxes.map((sandbox) => sandbox.key));
  for (const agent of opened) {
    if (!agent.sandbox) problems.push(`agent ${agent.agent} ran with no sandbox`);
    else if (!keys.has(agent.sandbox)) {
      problems.push(
        `agent ${agent.agent} ran in sandbox ${agent.sandbox}, which the run's records never open, so its reach is unknown`,
      );
    }
  }
  for (const agent of new Set(named)) {
    if (!known.has(agent)) {
      problems.push(`agent ${agent} has no agent-opened line, so its reach is unknown`);
    }
  }
  const sockets: string[] = [];
  const seen = sandboxes.map((sandbox) => {
    const admitted = opened.filter((a) => a.sandbox === sandbox.key);
    const models = new Set(admitted.flatMap((a) => a.domains ?? []));
    const network = [...(sandbox.spec.network ?? [])];
    for (const domain of network) {
      if (models.has(domain) || allowed.agents.some((each) => covers(each, domain))) continue;
      problems.push(
        `sandbox ${sandbox.key} reaches ${domain}, which sandbox.network.agents doesn't list`,
      );
    }
    const webSearch = sandbox.spec.webSearch === true;
    if (webSearch && !allowed.webSearch) {
      problems.push(
        `sandbox ${sandbox.key} keeps web search, which sandbox.network.webSearch doesn't allow`,
      );
    }
    problems.push(...keptWeb(admitted, allowed.webSearch));
    const own = [...(sandbox.spec.sockets ?? [])];
    sockets.push(...own);
    const outside = own.filter((socket) => !socketCovered(allowed.sockets, socket));
    if (outside.length > 0) {
      problems.push(
        `sandbox ${sandbox.key} opens sockets ${outside.join(", ")}, which sandbox.network.sockets doesn't list`,
      );
    }
    return {
      key: sandbox.key,
      provider: sandbox.provider,
      network,
      webSearch,
      agents: admitted.map((a) => a.agent),
    };
  });
  return { ok: problems.length === 0, problems, sockets, sandboxes: seen };
}
