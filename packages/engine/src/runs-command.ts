import { homedir } from "node:os";
import type { RunJson, RunsJson } from "@agentswf/contract/records";
import type { JsonValue } from "@agentswf/contract/workflow";
import type { SessionAccounting } from "@agentswf/harness";
import { duration } from "./accounting/format";
import { command, type Out, parsePlace, type ReadPlace, shellLine } from "./command-line";
import { messageOf } from "./errors";
import help from "./help/runs.txt" with { type: "text" };
import { asksJson, printRefusal } from "./refusals";
import {
  continueOf,
  estimateOf,
  failed,
  type LiveSpend,
  nextLogs,
  shownState,
  span,
  stateWord,
} from "./run-commands";
import { encodeCursor } from "./run-read";
import { findRunByRef, listRunEntries, type RunStatus, runStatus, statusOf } from "./run-state";
import { clockTime, masked, money, said } from "./run-text";
import { type AgentView, describeActivity, type RunView, viewRun } from "./run-view";
import { isClaimed, type Run, RunUnreadable, readAttemptFiles } from "./runs";

/** `awf runs --json`'s `"v"`, the list's, and `awf runs {run} --json`'s. */
export const RUNS_V = 1 satisfies RunsJson["v"];
export const RUNS_ONE_V = 2 satisfies RunJson["v"];

export const runsUsage = help.trimEnd();

const LISTED = 20;

export async function runsCommand(
  argv: readonly string[],
  shellCwd: string,
  out: Out,
  now: number = Date.now(),
  home: string = homedir(),
  accounting?: SessionAccounting,
): Promise<number> {
  let parsed: ReturnType<typeof parsePlace>;
  let limit: number | undefined;
  let ref: string | undefined;
  try {
    parsed = parsePlace(argv, shellCwd);
    for (let index = 0; index < parsed.rest.length; index++) {
      const arg = parsed.rest[index]!;
      if (arg === "--limit") {
        limit = Number(parsed.rest[++index]);
        if (!Number.isSafeInteger(limit) || limit < 1)
          throw new Error("--limit needs a whole number");
      } else if (arg.startsWith("-")) throw new Error(`unknown option: ${arg}`);
      else if (ref === undefined) ref = arg;
      else throw new Error(`one run at a time: ${ref} and ${arg}`);
    }
    if (ref !== undefined && limit !== undefined)
      throw new Error("--limit lists runs; it takes no run");
  } catch (error) {
    printRefusal(out, { json: asksJson(argv), v: runsVersion(argv) }, error, "usage", runsUsage);
    return 2;
  }
  const { place, json } = parsed;
  const live = accounting ? { accounting, now } : undefined;
  try {
    if (ref === undefined) return await list(place, limit ?? LISTED, json, out, now, live);
    const view = await viewRun(await findRunByRef(ref, place, home), live);
    out.stdout(
      json ? JSON.stringify(runJson(view, place, now), null, 2) : describe(view, place, now),
    );
    return 0;
  } catch (error) {
    return failed(error, place, out, messageOf(error), { json, v: runsVersion(argv) });
  }
}

/**
 * `awf runs {run} --json`'s `"v"` is 2, the list's 1: by whether a word names a run, read before
 * any parse, so a usage error after it or before it carries the same.
 */
function runsVersion(argv: readonly string[]): typeof RUNS_V | typeof RUNS_ONE_V {
  for (let index = 0; index < argv.length; index++) {
    const word = argv[index]!;
    if (word === "--cwd" || word === "--run-root" || word === "--limit") index++;
    else if (!word.startsWith("-")) return RUNS_ONE_V;
  }
  return RUNS_V;
}

/** A run listed, or why it could not be read: one bad run does not hide the others. */
type Listed =
  | { status: RunStatus; estimate?: number; unknown: number }
  | { ref: string; unreadable: string };

/** How many runs past the limit are read at once for whether they run. */
const LIVE_READS = 16;

async function list(
  place: ReadPlace,
  limit: number,
  json: boolean,
  out: Out,
  now: number,
  soFar: LiveSpend | undefined,
) {
  const runs = await listRunEntries(place.runRoot);
  // A run working now is listed however long ago it started, after the newest: its attempts read
  // alone, a few runs at a time, as a project can hold thousands.
  const live: Run[] = [];
  const past = runs.slice(limit);
  for (let start = 0; start < past.length; start += LIVE_READS) {
    const found = await Promise.all(
      past.slice(start, start + LIVE_READS).map(async (run) => {
        if (run instanceof RunUnreadable) return undefined;
        const files = await readAttemptFiles(run).catch(() => undefined);
        return files && statusOf(run, files, undefined, now).state === "running" ? run : undefined;
      }),
    );
    live.push(...found.filter((run) => run !== undefined));
  }
  const shown = [...runs.slice(0, limit), ...live];
  const listed: Listed[] = await Promise.all(
    shown.map((run) =>
      run instanceof RunUnreadable
        ? { ref: run.ref, unreadable: run.why }
        : runStatus(run, undefined, now).then(
            async (status) => {
              return { status, ...(await estimateOf(status, soFar)) };
            },
            (error: unknown) => ({
              ref: `${run.record.workflow}/${run.record.id}`,
              unreadable: said(messageOf(error), 400),
            }),
          ),
    ),
  );
  const older = runs.length - shown.length;
  if (json) {
    const runsJson: RunsJson["runs"] = listed.map((each) => {
      if (!("status" in each)) return each;
      const { status, estimate } = each;
      const { started, ended } = span(status, now);
      return {
        ref: status.ref,
        state: shownState(status),
        checked: status.checked,
        started: new Date(started).toISOString(),
        ...(ended === undefined ? {} : { duration: ended - started }),
        ...(estimate === undefined ? {} : { estimate }),
        ...(status.waiting ? { waiting: status.waiting } : {}),
        ...(status.warm ? { warm: status.warm } : {}),
      };
    });
    const document: RunsJson = {
      v: RUNS_V,
      runs: runsJson,
      ...(older > 0 ? { more: { older: true } } : {}),
    };
    out.stdout(JSON.stringify(document, null, 2));
    return 0;
  }
  if (listed.length === 0) {
    out.stdout(`no runs under ${place.runRoot}; started elsewhere? awf runs --cwd {dir}`);
    return 0;
  }
  const refOf = (each: Listed) => ("status" in each ? each.status.ref : each.ref);
  const width = Math.max(...listed.map((each) => refOf(each).length)) + 2;
  const states = listed.map((each) => ("status" in each ? stateWord(each.status) : ""));
  const stateWidth = Math.max(13, ...states.map((each) => each.length + 2));
  const lines = listed.map((each, index) => {
    if (!("status" in each)) return `${each.ref.padEnd(width)}unreadable: ${each.unreadable}`;
    const { status, estimate, unknown } = each;
    const { started, ms } = span(status, now);
    const waiting = waitingText(status);
    return [
      status.ref.padEnd(width),
      states[index]!.padEnd(stateWidth),
      dayTime(started).padEnd(13),
      duration(ms).padEnd(9),
      money(estimate, unknown)
        .join("")
        .concat(waiting ? "  " : ""),
      waiting,
    ]
      .join("")
      .trimEnd();
  });
  if (older > 0) lines.push(`… ${older} older (--limit ${runs.length})`);
  out.stdout(lines.join("\n"));
  return 0;
}

/** A run at its wait: its label, and until when; a returned one, what it left. */
function waitingText(status: RunStatus): string {
  const { waiting } = status;
  if (!waiting) {
    const left = (count: number | undefined, what: string, never: string) =>
      count ? `${count} ${what}${count === 1 ? "" : "s"} never ${never}` : "";
    return [
      left(status.unacknowledged, "event", "taken"),
      left(status.unanswered, "message", "answered"),
    ]
      .filter(Boolean)
      .join(" · ");
  }
  const until = waiting.until ? `until ${dayTime(Date.parse(waiting.until))}` : "";
  const warm = (status.warm ?? []).map(
    (each) => `${each.agent} warm until ${clockTime(each.until).slice(0, 5)}`,
  );
  return [waiting.label, until, ...warm].filter(Boolean).join(" · ") || "waiting";
}

function dayTime(at: number): string {
  const date = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(date.getMonth() + 1)}-${two(date.getDate())} ${clockTime(at).slice(0, 5)}`;
}

const inTurn = (agent: AgentView) =>
  agent.state === "working" || agent.state === "waiting" || agent.state === "awaiting-reply";
const busy = (agent: AgentView) => inTurn(agent) || agent.state === "interrupted";

function agentLine(agent: AgentView, indent: string, now: number, width: number): string {
  const { live } = agent;
  const parts = [
    said(agent.key, 60).padEnd(width),
    agent.state.padEnd(14),
    busy(agent) ? `turn ${agent.turns + 1}` : `${agent.turns} turn${agent.turns === 1 ? "" : "s"}`,
    ...(live?.phase === "waiting"
      ? [
          [
            live.reason ? `"${said(live.reason)}"` : "",
            live.until ? `(check-in due ${clockTime(live.until).slice(0, 5)})` : "",
          ]
            .filter(Boolean)
            .join(" "),
        ]
      : live
        ? [
            `from ${said(live.peer, 60)}${live.until ? ` (until ${clockTime(live.until).slice(0, 5)})` : ""}`,
          ]
        : []),
    ...(agent.since && inTurn(agent) ? [duration(now - agent.since)] : []),
    ...(agent.last
      ? [`last: ${describeActivity(agent.last.activity)} (${clockTime(agent.last.at)})`]
      : []),
  ];
  return `${indent}    ${parts.filter(Boolean).join("  ")}`;
}

/** Past this many, agents numbered alike, `fix:lens-1` to `fix:lens-8`, take one line. */
const GROUPED = 4;

function agentLines(agents: readonly AgentView[], indent: string, now: number): string[] {
  const prefix = (agent: AgentView) => (/\d$/.test(agent.key) ? agent.key.replace(/\d+$/, "") : "");
  const width = Math.max(16, ...agents.map((agent) => said(agent.key, 60).length + 1));
  const groups = new Map<string, AgentView[]>();
  for (const agent of agents) {
    if (prefix(agent)) groups.set(prefix(agent), [...(groups.get(prefix(agent)) ?? []), agent]);
  }
  const lines: string[] = [];
  const done = new Set<string>();
  for (const agent of agents) {
    const group = groups.get(prefix(agent)) ?? [agent];
    if (group.length <= GROUPED) {
      lines.push(agentLine(agent, indent, now, width));
      continue;
    }
    if (done.has(prefix(agent))) continue;
    done.add(prefix(agent));
    const states = new Map<string, number>();
    for (const each of group) states.set(each.state, (states.get(each.state) ?? 0) + 1);
    const counts = [...states].map(([state, n]) => `${n} ${state}`).join(", ");
    lines.push(
      `${indent}    ${said(group[0]!.key, 60)} … ${said(group.at(-1)!.key, 60)}   ${group.length} agents: ${counts}`,
    );
  }
  return lines;
}

function describe(view: RunView, place: ReadPlace, now: number): string {
  const { status, attempt } = view;
  const lines: string[] = [
    [
      status.ref,
      stateWord(status, view.lastEventAt),
      ...(attempt && status.files.length > 1
        ? [
            `attempt ${attempt.attempt}${attempt.flags.fromStage ? ` (from stage ${attempt.flags.fromStage})` : ""}`,
          ]
        : []),
      ...(view.stage ? [`stage ${view.stage}`] : []),
      status.state === "interrupted" && view.lastEventAt
        ? `last event ${clockTime(view.lastEventAt)}`
        : duration(span(status, now).ms),
      ...money(view.estimate, view.unknownCost),
      ...(status.run.record.boxed ? ["in a box"] : []),
    ].join("  "),
  ];
  // Every other attempt file, a launch that never claimed its number included.
  for (const earlier of status.files) {
    if (earlier.attempt === attempt?.attempt) continue;
    const took = earlier.ended
      ? `  ${duration(Date.parse(earlier.ended) - Date.parse(earlier.started))}`
      : "";
    const stage = isClaimed(earlier) ? earlier.stage : undefined;
    const how = isClaimed(earlier)
      ? `${earlier.outcome ?? "interrupted"}${stage ? ` in ${stage}` : ""}`
      : "failed to launch";
    lines.push(`  attempt ${earlier.attempt}  ${how}${took}`);
  }
  const indent = status.files.length > 1 ? "  " : "";
  if (indent && attempt) lines.push(`  attempt ${attempt.attempt}`);
  const shown = new Set<string>();
  for (const stage of view.stages) {
    const took =
      stage.state === "reused" || stage.state === "provided" || stage.startedAt === undefined
        ? ""
        : duration((stage.endedAt ?? now) - stage.startedAt);
    lines.push(
      `${indent}  stage ${stage.stage.padEnd(8)} ${stage.state.padEnd(10)} ${took}`.trimEnd(),
    );
    const own = view.agents.filter((each) => each.stage === stage.stage);
    for (const agent of own) shown.add(agent.key);
    lines.push(...agentLines(own, indent, now));
  }
  if (view.unread) lines.push(`${indent}  awf: ${view.unread}`);
  lines.push(
    ...agentLines(
      view.agents.filter((each) => !shown.has(each.key)),
      indent,
      now,
    ),
  );
  for (const decision of view.decisions) {
    lines.push(
      `${indent}    decision "${said(decision.key)}"  asked ${clockTime(decision.askedAt).slice(0, 5)}, ${decision.outcome ?? "open"}`,
    );
  }
  lines.push(...trailer(view, place));
  return lines.join("\n");
}

function trailer(view: RunView, place: ReadPlace): string[] {
  const { status } = view;
  if (status.state === "running") {
    return [`next: ${shellLine(nextLogs(status, place, view.cursor))}`];
  }
  const go = status.state === "completed" ? undefined : continueOf(status, view.lines, place);
  if (status.state === "interrupted") return go ? [`continue: ${go}`] : [];
  const lines: string[] = [];
  if (view.attempt?.reason) lines.push(`reason: ${said(view.attempt.reason, 400)}`);
  lines.push(`records: ${status.run.dir} (run.jsonl, log.jsonl, ops/, out.json, report.md)`);
  if (status.state === "failed") {
    const stuck = view.agents.find((each) => each.state === "failed" || each.state === "timed-out");
    const look = command(place, "awf", "logs", status.ref);
    lines.push(
      // A key a shell line cannot carry on one line is left out.
      `see: ${shellLine([...look, ...(stuck && !/[\r\n]/.test(stuck.key) ? ["--agent", stuck.key] : []), "--limit", "30"])}`,
    );
  }
  if (go) lines.push(`continue: ${go}`);
  return lines;
}

/** `awf runs {ref} --json`: durable fields at the top, best-effort ones under `live`. */
function runJson(view: RunView, place: ReadPlace, now: number): RunJson {
  const { status } = view;
  const { ended, started } = span(status, now);
  const go =
    status.state === "completed" || status.state === "running"
      ? undefined
      : continueOf(status, view.lines, place);
  return {
    v: RUNS_ONE_V,
    run: {
      ref: status.ref,
      state: shownState(status),
      checked: status.checked,
      ...(view.stage ? { stage: view.stage } : {}),
      ...(status.state !== "running" && ended !== undefined ? { duration: ended - started } : {}),
      ...(view.estimate === undefined ? {} : { estimate: view.estimate }),
      ...(status.run.record.boxed ? { boxed: true as const } : {}),
      ...(status.waiting ? { waiting: status.waiting } : {}),
      ...(status.warm ? { warm: status.warm } : {}),
      dir: status.run.dir,
    },
    // Every attempt file, a launch that never claimed its number included, `failed` with its reason.
    attempts: status.files.map((each) => {
      const { attempt, started, ended, outcome, reason } = each;
      const stage = isClaimed(each) ? each.stage : undefined;
      return {
        attempt,
        started,
        ...(ended ? { ended } : {}),
        state:
          outcome ?? (attempt === status.attempts.at(-1)?.attempt ? status.state : "interrupted"),
        ...(stage ? { stage } : {}),
        ...(reason ? { reason: masked(reason, 1_000) as string } : {}),
      };
    }),
    stages: view.stages.map(({ stage, state, startedAt, endedAt, value }) => ({
      stage,
      state,
      ...(startedAt ? { started: new Date(startedAt).toISOString() } : {}),
      ...(endedAt ? { ended: new Date(endedAt).toISOString() } : {}),
      ...(value === undefined ? {} : { value: masked(value) as JsonValue }),
    })),
    ...(view.saved ? { saved: masked(view.saved) as Record<string, JsonValue> } : {}),
    agents: view.agents.map((agent) => ({
      key: agent.key,
      ...(agent.harness ? { harness: agent.harness } : {}),
      ...(agent.caller ? { caller: true } : {}),
      ...(agent.stage ? { stage: agent.stage } : {}),
      state: agent.state,
      turns: agent.turns,
      sessions: agent.sessions,
      live: {
        ...(agent.live
          ? {
              phase: agent.live.phase,
              ...(agent.live.phase === "awaiting-reply"
                ? { peer: agent.live.peer }
                : agent.live.reason === undefined
                  ? {}
                  : { reason: masked(agent.live.reason, 1_000) as string }),
              ...(agent.live.until === undefined
                ? {}
                : { until: new Date(agent.live.until).toISOString() }),
            }
          : {}),
        ...(agent.last ? { lastActivity: agent.last } : {}),
        observedAt: new Date(now).toISOString(),
      },
    })),
    decisions: view.decisions.map(({ decision, key, askedAt, outcome }) => ({
      decision,
      key,
      asked: new Date(askedAt).toISOString(),
      ...(outcome ? { outcome } : {}),
    })),
    cursor: encodeCursor(view.cursor),
    ...(status.state === "running" ? { next: nextLogs(status, place, view.cursor) } : {}),
    ...(go ? { continue: go } : {}),
  };
}
