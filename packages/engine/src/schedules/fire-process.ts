// A tick of one workflow turned on runs in a child: `awf schedule fire {record}`, in the workflow's
// project, on the project's engine, so the project's `.env` is read and two workflows sharing an
// agent file each read it. The child says what it did on one marked line, as the workflow's own
// module may print too.

import { messageOf } from "../errors";
import { exists } from "../files";
import { ENGINE_VARIABLE } from "../hand-over";
import { chooseEngine, ENGINE_VERSION } from "../project-engine";
import { attemptEnvironment, CLI } from "../wake";
import type { Fired } from "./fire";
import type { ScheduleRecord } from "./record";
import type { ScheduleContext } from "./runs";

const FIRED = "awf-fired: ";
/** Of the line a child says, which the engine reading it may not share a version with. */
const FIRE_V = 1;

/** Past this a child is stuck in its workflow's own code, and is killed. */
const FIRE_MILLISECONDS = 300_000;

export function firedLine(what: Fired): string {
  return `\n${FIRED}${JSON.stringify({ v: FIRE_V, ...what })}`;
}

function readFired(stdout: string): Fired | undefined {
  const said = stdout.split("\n").findLast((each) => each.startsWith(FIRED));
  if (said === undefined) return undefined;
  try {
    const { v, started, failed, errors } = JSON.parse(
      said.slice(FIRED.length),
    ) as Partial<Fired> & {
      v?: number;
    };
    if (v !== FIRE_V || !Array.isArray(started)) return undefined;
    return { started, failed: failed ?? [], errors: errors ?? [] };
  } catch {
    return undefined;
  }
}

export async function fireOnItsEngine(
  file: string,
  record: ScheduleRecord,
  context: ScheduleContext,
): Promise<Fired> {
  const failed = (why: string): Fired => ({
    started: [],
    failed: [],
    errors: [`${record.workflow} in ${record.project}: ${why}`],
  });
  if (!(await exists(record.project))) return failed("the project is gone");
  let engine: { bin: string; dir?: string };
  try {
    engine = engineToFire(record);
  } catch (error) {
    return failed(messageOf(error));
  }
  const child = Bun.spawn({
    // Without --no-env-file: the project's .env is the workflow's, as at every attempt.
    cmd: [process.execPath, engine.bin, "schedule", "fire", file],
    cwd: record.project,
    env: {
      ...attemptEnvironment(context.environment, record.path),
      ...(engine.dir ? { [ENGINE_VARIABLE]: engine.dir } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: FIRE_MILLISECONDS,
    killSignal: "SIGKILL",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const said = readFired(stdout);
  if (said) return said;
  const tail = stderr.trim().split("\n").slice(-3).join(" / ");
  return failed(`its awf did not say what it started (exit ${code}): ${tail}`);
}

/** The awf that runs the record's project, and its folder where it is installed; throws for none. */
function engineToFire(record: ScheduleRecord): { bin: string; dir?: string } {
  const choice = chooseEngine(record.project, [record.file]);
  switch (choice.use) {
    case "this":
      return { bin: CLI, ...(choice.dir ? { dir: choice.dir } : {}) };
    case "other":
      return choice.engine;
    case "not-installed":
      throw new Error(`it declares agentswf in ${choice.manifest} and has none installed`);
    case "mismatched":
      throw new Error(`its agentswf is ${choice.version} and its engine ${ENGINE_VERSION}`);
  }
}
