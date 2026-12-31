import { stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { count, type Row, text } from "../json";
import { agyState, harnessState } from "../state";
import { entries, jsonRows, ownFiles, safeId } from "./files";
import type { SessionRead, UsageRecord } from "./records";

/**
 * A conversation's steps as agy logs them, one JSON row each, written as each step ends (agy
 * 1.5.32). Its `conversations/{id}.db` holds the same in protobuf, which is not read.
 */
export function antigravityTranscript(id: string): string {
  return join("brain", id, ".system_generated", "logs", "transcript_full.jsonl");
}

/**
 * Every request logged in these conversations: a model's response, and a compaction's checkpoint,
 * which logs tokens but no model, and ran at the model of the response before it. `input_tokens`
 * is the uncached part. A fork's transcript holds its own steps only, numbered on from its parent's.
 * A subagent's conversation is not found from its parent's, so what it spent is not read.
 */
export async function readAntigravityUsage(
  sessions: readonly string[],
  home = harnessState().agy,
): Promise<SessionRead | undefined> {
  let found = false;
  const records: UsageRecord[] = [];
  const seen = new Set<string>();
  for (const id of sessions) {
    if (!safeId(id) || seen.has(id)) continue;
    seen.add(id);
    const rows = await jsonRows(join(agyState(home), antigravityTranscript(id)));
    if (rows.length === 0) continue;
    found = true;
    records.push(...antigravityRecords(id, rows));
  }
  return found ? { records, open: false } : undefined;
}

export function antigravityRecords(id: string, rows: readonly Row[]): UsageRecord[] {
  const models = rows.map((row) => text(row.model));
  return rows.flatMap((row, at): UsageRecord[] => {
    if (row.input_tokens === undefined || row.input_tokens === null) return [];
    const created = text(row.created_at);
    const model =
      models[at] ?? models.slice(0, at).findLast(Boolean) ?? models.slice(at + 1).find(Boolean);
    if (!created || !model) return [];
    return [
      {
        key: `${id}:${count(row.step_index)}`,
        at: created,
        model,
        delegated: false,
        tokens: {
          input: count(row.input_tokens),
          cacheRead: count(row.cache_read_tokens),
          cacheWrite: 0,
          output: count(row.output_tokens),
        },
      },
    ];
  });
}

/**
 * Conversation `id`'s transcript, relative to `home`, alone: every file under its `brain` directory
 * names it, and would be read as its activity, the transcript's copies among them. It is not all a
 * conversation is made of, so none is carried into another home (`carriesSession`).
 */
export async function antigravitySessionFiles(
  home: string,
  id: string,
): Promise<string[] | undefined> {
  if (!safeId(id)) return undefined;
  const transcript = antigravityTranscript(id);
  const brain = join("brain", id);
  const state = agyState(home);
  const files = await ownFiles(home, join(state, brain));
  return files.includes(relative(brain, transcript))
    ? [join(relative(home, state), transcript)]
    : undefined;
}

/** Every conversation in an agent's own home, by when each started: its own before its subagents'. */
export async function antigravityHomeSessions(home: string): Promise<string[]> {
  const found: { id: string; at: string }[] = [];
  for (const id of await entries(join(agyState(home), "brain"))) {
    const [file] = (await antigravitySessionFiles(home, id)) ?? [];
    if (!file) continue;
    const [first] = await jsonRows(join(home, file));
    found.push({ id, at: text(first?.created_at) ?? "" });
  }
  return found.sort((a, b) => a.at.localeCompare(b.at)).map(({ id }) => id);
}

/**
 * The conversation whose prompt carried `marker`, among those written since `since`: agy names its
 * conversation to nobody but the agent's own shell. A subagent's conversation may quote the prompt
 * too, later: the one whose operator's prompt carried it first is the agent's.
 */
export async function findAntigravityConversation(
  marker: string,
  since: number,
  home = harnessState().agy,
): Promise<string | undefined> {
  let found: { id: string; at: string } | undefined;
  const state = agyState(home);
  for (const id of await entries(join(state, "brain"))) {
    if (!safeId(id)) continue;
    const file = join(state, antigravityTranscript(id));
    const changed = await stat(file).catch(() => undefined);
    if (!changed || changed.mtimeMs < since) continue;
    const prompt = (await jsonRows(file)).find(
      (row) =>
        row.type === "USER_INPUT" &&
        row.source === "USER_EXPLICIT" &&
        (text(row.content) ?? "").includes(marker),
    );
    const at = prompt ? (text(prompt.created_at) ?? "") : undefined;
    if (at !== undefined && (!found || at < found.at)) found = { id, at };
  }
  return found?.id;
}

/** The summary of a conversation's last compaction: its checkpoint step's content. */
export async function readAntigravityCompactSummary(
  id: string,
  home = harnessState().agy,
): Promise<string | undefined> {
  if (!safeId(id)) return undefined;
  const rows = await jsonRows(join(home, antigravityTranscript(id)));
  return text(rows.findLast((row) => row.type === "CHECKPOINT")?.content);
}
