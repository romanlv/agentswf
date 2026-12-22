// A tick of one workflow turned on runs in a child: `awf schedule fire {record}`, in the workflow's
// project, on the project's engine, so the project's `.env` is read and two workflows sharing an
// agent file each read it. The child says what it did on one marked line, as the workflow's own
// module may print too.

import { messageOf } from "./errors";
import { exists } from "./files";
import { ENGINE_VARIABLE } from "./hand-over";
import { chooseEngine, ENGINE_VERSION } from "./project-engine";
import type { Fired, ScheduleContext, ScheduleRecord } from "./schedules";
import { attemptEnvironment, CLI } from "./wake";

const FIRED = "awf-fired: ";
/** Of the line a child says, which the engine reading it may not share a version with. */
const FIRE_V = 1;

/** Past this a child is stuck in its workflow's own code, and is killed. */
const FIRE_MILLISECONDS = 300_000;

export function firedLine(fired: Fired): string {
  return `\n${FIRED}${JSON.stringify({ v: FIRE_V, ...fired })}`;
}

function readFired(stdout: string): Fired | undefined {
  const said = stdout.split("\n").findLast((each) => each.startsWith(FIRED));
  if (said === undefined) return undefined;
  try {
    const fired = JSON.parse(said.slice(FIRED.length)) as Partial<Fired> & { v?: number };
    if (fired.v !== FIRE_V || !Array.isArray(fired.started)) return undefined;
    return { started: fired.started, failed: fired.failed ?? [], errors: fired.errors ?? [] };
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
  let bin = CLI;
  let engineDir: string | undefined;
  try {
    const choice = chooseEngine(record.project, [record.file]);
    if (choice.use === "none")
      return failed(
        "declared" in choice
          ? `it declares agentswf in ${choice.declared} and has none installed`
          : `its agentswf is ${choice.mismatched} and its engine ${ENGINE_VERSION}`,
      );
    if (choice.use === "other") ({ bin, dir: engineDir } = choice.engine);
    else engineDir = choice.dir;
  } catch (error) {
    return failed(messageOf(error));
  }
  const child = Bun.spawn({
    // Without --no-env-file: the project's .env is the workflow's, as at every attempt.
    cmd: [process.execPath, bin, "schedule", "fire", file],
    cwd: record.project,
    env: {
      ...attemptEnvironment(context.environment, record.path),
      ...(engineDir ? { [ENGINE_VARIABLE]: engineDir } : {}),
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
  const fired = readFired(stdout);
  if (fired) return fired;
  const tail = stderr.trim().split("\n").slice(-3).join(" / ");
  return failed(`its awf did not say what it started (exit ${code}): ${tail}`);
}
