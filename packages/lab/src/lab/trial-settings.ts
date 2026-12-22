import {
  LIMIT_PHASES,
  type LimitPhase,
  type Limits,
  type ResolvedLimits,
  type ResolvedSandbox,
  type TargetFile,
} from "../format/settings";
import type { TrialSettings } from "../format/trial-env";
import type { DatasetInfo } from "./dataset";
import { Refusal } from "./refusal";

/**
 * The hosts the engine reaches itself from the trial's process: its decision provider,
 * `OPENROUTER_DECISIONS` in `engine/src/decisions/openrouter.ts`. One that falls behind refuses a
 * decision, which errors the trial as the dataset's and names the host.
 */
export const ENGINE_HOSTS = ["openrouter.ai"] as const;

/** Each phase's limit when neither `target.ts` nor `--limit` gives one. */
export const LIMIT_DEFAULTS: ResolvedLimits = { setup: "10m", workflow: "30m", after: "10m" };

/** What shapes a column's trials beyond its parameters: its sandbox and limits, resolved. */
export type ResolvedSettings = { sandbox: ResolvedSandbox; limits: ResolvedLimits };

const UNIT = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 } as const;
const DURATION = /^[1-9][0-9]*(ms|s|m|h)$/;

/** `"30m"` in ms; the schema has already checked its shape. */
export function durationMs(text: string): number {
  const match = /^(\d+)(ms|s|m|h)$/.exec(text);
  if (!match) throw new Error(`not a duration: ${text}`);
  return Number(match[1]) * UNIT[match[2] as keyof typeof UNIT];
}

/** `--limit {phase}={duration}`, each repeatable: a phase once, of setup, workflow and after. */
export function readLimits(given: readonly string[]): Limits {
  const limits: Limits = {};
  for (const each of given) {
    const at = each.indexOf("=");
    const phase = at > 0 ? each.slice(0, at) : "";
    const duration = at > 0 ? each.slice(at + 1) : "";
    if (phase === "run") {
      throw new Refusal(
        `--limit run is now --limit workflow: --limit workflow=${duration || "{duration}"}`,
      );
    }
    if (!(LIMIT_PHASES as readonly string[]).includes(phase)) {
      throw new Refusal(
        `--limit ${each}: give {phase}={duration}, the phase ${LIMIT_PHASES.join(", ")}`,
      );
    }
    if (!DURATION.test(duration)) {
      throw new Refusal(`--limit ${each}: a duration is a number and a unit, such as 30m or 90s`);
    }
    if (limits[phase as LimitPhase] !== undefined) {
      throw new Refusal(`--limit ${each}: ${phase} is given twice`);
    }
    limits[phase as LimitPhase] = duration;
  }
  return limits;
}

/** A `target.ts`'s sandbox and limits, every part given: `--limit` over the file over the defaults. */
export function resolveSettings(target: TargetFile, limits: Limits = {}): ResolvedSettings {
  const given = target.sandbox ?? {};
  const network = {
    agents: [...(given.network?.agents ?? [])],
    code: [...(given.network?.code ?? [])],
    webSearch: given.network?.webSearch === true,
    sockets: [...(given.network?.sockets ?? [])],
  };
  // As written, the same in every checkout; absent when empty, so a target without it keeps the
  // trials it had.
  const read = [...new Set(given.read ?? [])];
  // A provider names the lab's sandbox, so with `by: "workflow"` it shapes nothing.
  const sandbox: ResolvedSandbox =
    given.by === "workflow"
      ? { by: "workflow", network }
      : {
          by: "lab",
          provider: given.provider ?? "srt",
          ...(read.length > 0 ? { read } : {}),
          network,
        };
  return { sandbox, limits: { ...LIMIT_DEFAULTS, ...target.limits, ...limits } };
}

/** What the trial's process is told: the dataset, its limits in ms and the hosts its code may reach. */
export function trialSettingsOf(info: DatasetInfo, settings: ResolvedSettings): TrialSettings {
  return {
    dataset: info.name,
    datasetDir: info.evalDir,
    setupMs: durationMs(settings.limits.setup),
    workflowMs: durationMs(settings.limits.workflow),
    afterMs: durationMs(settings.limits.after),
    codeHosts: [...new Set([...settings.sandbox.network.code, ...ENGINE_HOSTS])],
  };
}

/**
 * The limit of what the lab runs in your checkout's helper after a trial: code graders, `facts`,
 * `compare` and `capture.ts`, under `target.ts`'s `limits.after`.
 */
export function afterMsOf(info: DatasetInfo): number {
  return durationMs(info.target.limits?.after ?? LIMIT_DEFAULTS.after);
}

/** `awf run --timeout`: a backstop the engine records as `timed-out`, past every phase's own. */
export function backstopOf(settings: TrialSettings): string {
  const ms = settings.setupMs + settings.workflowMs + settings.afterMs + 60_000;
  return `${Math.ceil(ms / 1000)}s`;
}
