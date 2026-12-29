import type { Out } from "./command-line";
import { messageOf } from "./errors";
import help from "./help/check.txt" with { type: "text" };
import { NO_JSON, printRefusal } from "./refusals";
import { loadWorkflowFile } from "./workflow-loader";

export const checkUsage = help.trimEnd();

/**
 * `awf check`: loads one workflow file and says what is wrong. One, as a module two workflows share
 * is read once per process, and its problems would be told for the first alone.
 */
export async function checkCommand(
  argv: readonly string[],
  cwd: string,
  out: Out,
  context: { home: string },
): Promise<number> {
  let file: string;
  try {
    file = parse(argv);
  } catch (error) {
    printRefusal(out, NO_JSON, error, "usage", checkUsage);
    return 2;
  }
  try {
    const { workflow } = await loadWorkflowFile(file, cwd, context.home);
    out.stdout(`${workflow.meta.name}: nothing wrong`);
    return 0;
  } catch (error) {
    // The problems alone, each line its file's first, so a terminal links them.
    out.stderr(messageOf(error));
    return 1;
  }
}

function parse(argv: readonly string[]): string {
  const option = argv.find((word) => word.startsWith("-"));
  if (option !== undefined) throw new Error(`check takes no ${option}`);
  const [file, ...more] = argv;
  if (file === undefined) throw new Error("name the workflow file to check");
  if (more.length > 0) throw new Error(`one workflow at a time; also given: ${more.join(" ")}`);
  return file;
}
