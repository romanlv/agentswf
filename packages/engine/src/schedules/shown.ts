// A schedule as `awf schedule` shows it: its `--json` form, and its line.
import type { ScheduleJson } from "@agentswf/contract/records";
import { shownState } from "../run-commands";
import { scheduleText } from "../run-policy/schedule-times";
import { runStatus } from "../run-state";
import { entriesOn, entryDue, type ScheduleRecord } from "./record";
import { heldBy, latestRun, nowOf, openRuns, refOf, type ScheduleContext } from "./runs";

/** Each schedule of a record as the last tick, or `add`, read it. */
export async function shownSchedules(
  record: ScheduleRecord,
  context: ScheduleContext,
): Promise<ScheduleJson[]> {
  const now = nowOf(context);
  const shown: ScheduleJson[] = [];
  for (const [name, entry] of entriesOn(record)) {
    const last = await latestRun(record, entry);
    const runs = await openRuns(record, entry, now);
    const parked = runs.filter(({ standing }) => standing.kind === "parked").length;
    const held = heldBy(runs);
    shown.push({
      workflow: record.workflow,
      project: record.project,
      name,
      timetable: entry.timetable,
      next: new Date(entryDue(entry, now)).toISOString(),
      ...(last
        ? { last: { ref: refOf(last), state: shownState(await runStatus(last, undefined, now)) } }
        : {}),
      ...(held ? { held } : {}),
      ...(parked ? { parked } : {}),
    });
  }
  return shown;
}

/** `  team-morning  0 9 * * MON-FRI  next 2026-12-21 09:00`, the time in this machine's clock. */
export function scheduleLine(each: ScheduleJson, context: ScheduleContext): string {
  const due = Date.parse(each.next) <= nowOf(context);
  const next = due ? "due now" : `next ${new Date(each.next).toLocaleString("sv-SE").slice(0, 16)}`;
  const held = each.held ? `  held: the last is ${each.held}` : "";
  const last = each.last ? `  last ${each.last.ref} ${each.last.state}` : "";
  const parked = each.parked ? `  ${each.parked} parked` : "";
  return `  ${each.name}  ${scheduleText(each.timetable)}  ${next}${held}${last}${parked}`;
}
