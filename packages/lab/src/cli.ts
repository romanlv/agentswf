#!/usr/bin/env -S bun --no-env-file
import { runCases } from "./lab/cli";
import { envFolder, loadProjectEnv } from "./lab/project-env";

if (import.meta.main) {
  const argv = Bun.argv.slice(2);
  loadProjectEnv(envFolder(process.cwd(), argv));
  process.exit(await runCases(argv));
}
