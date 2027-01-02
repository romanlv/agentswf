import type { HostLaunch } from "../harnesses/define";
import { sandboxedArgs } from "../sandbox-needs";
import { harnessSpec } from "../spec";
import type { Harness } from "../types";
import { type AgentSkills, skillsLaunch } from "./skills";

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * What an agent's launch adds to its harness's own, in `placement`: its sandbox's arguments, where
 * it has one or runs in its run's box, or what the host's launch needs; then its skills'. A fork is
 * a headless launch, wherever its agent runs.
 */
export async function agentLaunch(
  harness: Harness,
  agent: {
    cwd: string;
    occupant?: unknown;
    boxed?: boolean;
    webSearch?: boolean;
    skills?: AgentSkills;
    wfa?: string | Promise<string>;
  },
  placement: "tui" | "headless",
  environment: Environment = process.env,
): Promise<{ args: string[]; env: Record<string, string> }> {
  const { cwd } = agent;
  const held = agent.occupant !== undefined || agent.boxed === true;
  const hostLaunch = held ? undefined : harnessSpec(harness).hostLaunch;
  let host: HostLaunch | undefined;
  if (hostLaunch) {
    const wfa = await agent.wfa;
    host = await hostLaunch({ cwd, ...(wfa ? { wfa } : {}), placement, environment });
  }
  const skills = agent.skills && (await skillsLaunch(harness, agent.skills, environment));
  return {
    args: [
      ...(held ? sandboxedArgs(harness, agent.webSearch === true) : []),
      ...(host?.args ?? []),
      ...(skills?.args ?? []),
    ],
    env: { ...host?.env, ...skills?.env },
  };
}
