#!/usr/bin/env -S bun --no-env-file
import { runCases } from "./cases/lab/cli";
import { loadProjectEnv } from "./cases/lab/project-env";

if (import.meta.main) {
  loadProjectEnv(process.cwd());
  process.exit(await runCases(Bun.argv.slice(2)));
}
