#!/usr/bin/env -S bun --no-env-file
import { runCases } from "./lab/cli";
import { loadProjectEnv } from "./lab/project-env";

if (import.meta.main) {
  loadProjectEnv(process.cwd());
  process.exit(await runCases(Bun.argv.slice(2)));
}
