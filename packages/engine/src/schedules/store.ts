// The records of the workflows turned on, one file each in `~/.awf/schedules/`.
import { createHash } from "node:crypto";
import { mkdir, readFile, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { messageOf } from "../errors";
import { isCode, writeJson } from "../files";
import { claimNow, releaseClaim, withRunLock } from "../run-lock";
import { entries } from "../runs";
import { SCHEDULE_FORMAT, type ScheduleRecord } from "./record";

const directory = (home: string) => join(home, ".awf", "schedules");

const claimFile = (file: string) => `${file}.lock`;

export function recordFile(home: string, project: string, workflow: string): string {
  const hash = createHash("sha256").update(project).digest("hex").slice(0, 12);
  return join(directory(home), `${workflow}.${hash}.json`);
}

export async function readRecord(file: string): Promise<ScheduleRecord | undefined> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (isCode(error, "ENOENT")) return undefined;
    throw error;
  }
  const record = JSON.parse(text) as ScheduleRecord;
  if (record.v !== SCHEDULE_FORMAT)
    throw new Error(
      `${file} is a schedule record of format ${record.v}, which this awf can't read`,
    );
  return record;
}

async function writeRecord(file: string, record: ScheduleRecord): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeJson(file, record);
}

export type ListedRecord = { file: string; record: ScheduleRecord };
type Listed = ListedRecord | { file: string; error: string };

/** Every record there is, in name order; one that can't be read is named, not skipped. */
export async function listRecords(home: string): Promise<Listed[]> {
  const listed: Listed[] = [];
  for (const name of (await entries(directory(home))).filter((each) => each.endsWith(".json"))) {
    const file = join(directory(home), name);
    try {
      const record = await readRecord(file);
      if (record) listed.push({ file, record });
    } catch (error) {
      listed.push({ file, error: messageOf(error) });
    }
  }
  return listed;
}

/** Writes what `change` makes of the record in `file`, waiting for a tick that has it. */
export async function changeRecord(
  file: string,
  change: (known: ScheduleRecord | undefined) => ScheduleRecord,
): Promise<ScheduleRecord> {
  return withRunLock(claimFile(file), async () => {
    const record = change(await readRecord(file));
    await writeRecord(file, record);
    return record;
  });
}

export async function removeRecord(file: string): Promise<void> {
  await withRunLock(claimFile(file), () => unlink(file));
}

/** Runs `work` holding the record's claim, or not at all, without waiting, when another has it. */
export async function whenFree(file: string, work: () => Promise<void>): Promise<void> {
  const claim = await claimNow(claimFile(file));
  if (!("held" in claim)) return;
  try {
    await work();
  } finally {
    await releaseClaim(claimFile(file), claim.held);
  }
}

/** A record whose claim this process has, changed on disk only by a `save` that changes it. */
export type HeldRecord = {
  readonly current: ScheduleRecord;
  save(next: ScheduleRecord): Promise<void>;
};

export async function readHeld(file: string): Promise<HeldRecord | undefined> {
  const read = await readRecord(file);
  if (!read) return undefined;
  let current = read;
  return {
    get current() {
      return current;
    },
    async save(next) {
      if (JSON.stringify(next) !== JSON.stringify(current)) await writeRecord(file, next);
      current = next;
    },
  };
}
