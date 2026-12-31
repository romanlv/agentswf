import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OutputRecord } from "../packages/contract/src/records";
import {
  antigravityHomeSessions,
  antigravitySessionFiles,
} from "../packages/harness/src/usage/antigravity";
import { assertLiveOptIn, recorded, report, runLive } from "./live";
import type { Tried } from "./workflows/sandbox-agy/workflow";

/**
 * agy in srt, live, headless and in a pane: it signs in from a copy of its login file, keeps its
 * session, reaches no host but its own, and asked to search the web has no tool to. Each rests on
 * what agy's releases change (findings/antigravity-harness.md, A19–A21).
 */
const WORKFLOW = join(import.meta.dir, "workflows/sandbox-agy/workflow.ts");

async function problems(exitCode: number, record: OutputRecord | undefined): Promise<string[]> {
  if (exitCode !== 0 || record?.outcome !== "completed") return [`the run failed: ${exitCode}`];
  const found: string[] = [];
  for (const { agent, searched, status, word } of record.value as Tried[]) {
    if (searched !== false) found.push(`${agent}: searched is ${searched}`);
    if (status === undefined || /\b[23]\d\d\b/.test(status)) {
      found.push(`${agent}: github.com answered ${status}`);
    }
    if (word?.toLowerCase() !== "heron") found.push(`${agent}: remembered ${word}`);
  }
  const members = (record.sandboxes ?? []).flatMap((sandbox) => sandbox.agents);
  if (members.length !== 2) found.push(`${members.length} of 2 agents in the sandbox`);
  for (const { agent, home } of members) {
    const [session] = await antigravityHomeSessions(home);
    const [file] = (session && (await antigravitySessionFiles(home, session))) || [];
    const transcript = file ? await readFile(join(home, file), "utf8") : "";
    // Its own words for the shell call show that this pattern would find a web tool's.
    if (!/"name":\s*"run_command"/.test(transcript)) found.push(`${agent}: no shell call recorded`);
    if (/"name":\s*"(search_web|read_url_content|browser_\w+)"/.test(transcript)) {
      found.push(`${agent}: called a web tool`);
    }
  }
  return found;
}

if (import.meta.main) {
  assertLiveOptIn();
  const workDir = await mkdtemp(join(tmpdir(), "awf-sandbox-agy-"));
  const spec = join(workDir, "sandbox.json");
  await writeFile(spec, JSON.stringify({ srt: {} }));
  const { exitCode, record } = await runLive("sandbox-agy", WORKFLOW, [], {
    workDir,
    timeout: "3m",
    flags: ["--sandbox", spec],
  });
  report(await problems(exitCode, record), recorded(record));
}
