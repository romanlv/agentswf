import { exists, realPath } from "../files";
import { recordProject } from "../projects";
import type { LoadedWorkflow } from "../workflow-loader";
import { reconcile, SCHEDULE_FORMAT, type ScheduleRecord, withoutRuns } from "./record";
import { ScheduleRefused } from "./refused";
import { nowOf, type ScheduleContext } from "./runs";
import { changeRecord, type ListedRecord, listRecords, recordFile, removeRecord } from "./store";

/**
 * Turns a loaded workflow on, or on again where it was already. A file has one record, whichever
 * project it was in before. `left` are records of its name whose file is gone, which may be where
 * it was moved from.
 */
export async function turnOn(
  loaded: LoadedWorkflow,
  project: string,
  context: ScheduleContext,
): Promise<{ record: ScheduleRecord; left: ScheduleRecord[] }> {
  const { meta, schedules = {} } = loaded.workflow;
  const path = context.environment.PATH;
  if (!path) throw new ScheduleRefused("PATH is empty: its runs would find no agent", "usage");
  // The file by its real path, so a link to it and itself are one file.
  const on = { workflow: meta.name, project, file: realPath(loaded.file) };
  const file = recordFile(context.home, project, on.workflow);
  const { replaced, before, left } = await earlierRecords(on, context.home);
  // Before the new one is written: where names ignore case, an old name may be the new one's file.
  for (const old of replaced) if (old.file !== file) await removeRecord(old.file);
  const record = await changeRecord(file, (present) => {
    const known = present ?? before;
    const names = known?.project === project ? known.names : withoutRuns(known?.names ?? {});
    return {
      v: SCHEDULE_FORMAT,
      ...on,
      path,
      names: reconcile(names, schedules, nowOf(context)),
    };
  });
  await recordProject(context.home, project);
  return { record, left };
}

/**
 * What the records there are mean for the one turned on: the ones it takes the place of, the one of
 * those it goes on from, and the ones it may have been moved from in another project.
 */
async function earlierRecords(
  on: Pick<ScheduleRecord, "workflow" | "project" | "file">,
  home: string,
): Promise<{ replaced: ListedRecord[]; before?: ScheduleRecord; left: ScheduleRecord[] }> {
  const replaced: ListedRecord[] = [];
  const left: ScheduleRecord[] = [];
  let before: ScheduleRecord | undefined;
  for (const other of await listRecords(home)) {
    if (!("record" in other)) continue;
    const { record } = other;
    if (record.file === on.file) {
      replaced.push(other);
      if (record.workflow === on.workflow) before = record;
      continue;
    }
    if (record.workflow.toLowerCase() !== on.workflow.toLowerCase()) continue;
    const here = record.project === on.project;
    const gone = !(await exists(record.file));
    if (here && !gone)
      throw new ScheduleRefused(
        `${record.workflow} is on already in ${on.project}, from ${record.file}: give one another meta.name`,
        "usage",
      );
    if (here) {
      // Moved within its project.
      replaced.push(other);
      before = record;
    } else if (gone) left.push(record);
  }
  return { replaced, ...(before ? { before } : {}), left };
}
