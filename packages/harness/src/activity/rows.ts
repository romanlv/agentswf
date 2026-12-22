import type { Activity } from "@agentswf/contract/records";
import { parseRow, type Row, record, text } from "../json";
import { cut } from "./mask";
import { type ActivityItem, type ActivityLine, argumentOf, contentText } from "./read";

/** A tool call, its argument cut for the line and kept whole for `--full`. */
function tool(name: string, input: unknown, call?: string, background?: boolean): ActivityItem {
  const argument = argumentOf(input);
  return {
    activity: {
      type: "tool",
      tool: name,
      ...(argument ? { input: cut(argument) } : {}),
      ...(call ? { call } : {}),
      ...(background ? { background: true } : {}),
    },
    ...(argument === undefined ? {} : { text: argument }),
  };
}

function message(from: "agent" | "user", said: string): ActivityItem {
  return { activity: { type: "message", from, chars: said.length }, text: said };
}

function result(call: string | undefined, output: string, error: boolean, exit?: number) {
  const activity: Activity = {
    type: "tool-result",
    ...(call ? { call } : {}),
    ...(error ? { error: true } : {}),
    ...(exit === undefined ? {} : { exit }),
  };
  return { activity, text: output };
}

const COMPACTION: ActivityItem = { activity: { type: "compaction" } };

/** What claude writes as a user row that nobody typed: a slash command and its output. */
const CLAUDE_INJECTED = ["<command-name>", "<command-message>", "<local-command-"];

/** What codex puts in a user message beside the prompt: instructions and its environment. */
const CODEX_INJECTED = [
  "# AGENTS.md instructions",
  "<environment_context>",
  "<user_instructions>",
  "<permissions instructions>",
];

/**
 * A claude transcript row. The prompt awf sends is a user row too, and shown as one; a row claude
 * marks as meta is its own bookkeeping.
 */
export function claudeActivity(row: Row): ActivityLine {
  const at = text(row.timestamp);
  if (row.type === "system" && row.subtype === "compact_boundary") {
    return { ...(at ? { at } : {}), items: [COMPACTION] };
  }
  const content = record(row.message)?.content;
  const items: ActivityItem[] = [];
  if (row.type === "assistant" && Array.isArray(content)) {
    for (const block of content.map(record)) {
      if (block?.type === "text" && typeof block.text === "string" && block.text.trim()) {
        items.push(message("agent", block.text));
      } else if (block?.type === "tool_use") {
        const input = record(block.input);
        items.push(
          tool(
            text(block.name) ?? "tool",
            block.input,
            text(block.id),
            input?.run_in_background === true,
          ),
        );
      }
    }
  } else if (row.type === "user" && row.isMeta !== true && row.isCompactSummary !== true) {
    const results = Array.isArray(content)
      ? content.map(record).filter((block) => block?.type === "tool_result")
      : [];
    for (const block of results) {
      items.push(
        result(text(block!.tool_use_id), contentText(block!.content), block!.is_error === true),
      );
    }
    const said = Array.isArray(content)
      ? contentText(content.filter((block) => record(block)?.type === "text"))
      : contentText(content);
    if (results.length === 0 && said.trim()) {
      if (said.trimStart().startsWith("<task-notification>")) {
        items.push({ activity: { type: "background-ended" }, text: said });
      } else if (!CLAUDE_INJECTED.some((tag) => said.trimStart().startsWith(tag))) {
        items.push(message("user", said));
      }
    }
  }
  return { ...(at ? { at } : {}), items };
}

/**
 * A codex rollout row. The context codex injects into a user message is tagged, `<environment_…>`,
 * and passed over; a call's output names its exit code where the shell gave one.
 */
export function codexActivity(row: Row): ActivityLine {
  const at = text(row.timestamp);
  const payload = record(row.payload);
  const items: ActivityItem[] = [];
  if (row.type === "compacted" || payload?.type === "compaction") items.push(COMPACTION);
  else if (row.type === "response_item" && payload) {
    switch (payload.type) {
      case "message": {
        const said = contentText(payload.content);
        if (payload.role === "assistant" && said.trim()) items.push(message("agent", said));
        if (
          payload.role === "user" &&
          said.trim() &&
          !CODEX_INJECTED.some((prefix) => said.trimStart().startsWith(prefix))
        ) {
          items.push(message("user", said));
        }
        break;
      }
      case "function_call": {
        const raw = text(payload.arguments);
        items.push(
          tool(text(payload.name) ?? "tool", (raw && parseRow(raw)) ?? raw, text(payload.call_id)),
        );
        break;
      }
      case "custom_tool_call": {
        const input = text(payload.input) ?? "";
        // Codex's code mode runs a script; the command it runs is the argument worth showing.
        const quoted = /\bcmd\s*:\s*(["'`])((?:\\.|(?!\1).)*)\1/.exec(input)?.[2];
        const command = quoted === undefined ? undefined : unescaped(quoted);
        items.push(tool(text(payload.name) ?? "tool", command ?? input, text(payload.call_id)));
        break;
      }
      case "function_call_output":
      case "custom_tool_call_output": {
        const output =
          typeof payload.output === "string" ? payload.output : contentText(payload.output);
        // Only a structured exit is taken: a script's output may print anything.
        const exit = record(parseRow(output)?.metadata)?.exit_code;
        const known = typeof exit === "number" ? exit : undefined;
        const failed = (known !== undefined && known !== 0) || output.startsWith("Script failed");
        items.push(result(text(payload.call_id), output, failed, known));
        break;
      }
    }
  }
  return { ...(at ? { at } : {}), items };
}

/** A pi session row. */
export function piActivity(row: Row): ActivityLine {
  const at = text(row.timestamp);
  if (row.type === "compaction") return { ...(at ? { at } : {}), items: [COMPACTION] };
  const entry = record(row.message);
  const items: ActivityItem[] = [];
  if (row.type === "message" && entry) {
    if (entry.role === "assistant" && Array.isArray(entry.content)) {
      for (const block of entry.content.map(record)) {
        if (block?.type === "text" && typeof block.text === "string" && block.text.trim()) {
          items.push(message("agent", block.text));
        } else if (block?.type === "toolCall") {
          items.push(tool(text(block.name) ?? "tool", block.arguments, text(block.id)));
        }
      }
    } else if (entry.role === "toolResult") {
      items.push(
        result(text(entry.toolCallId), contentText(entry.content), entry.isError === true),
      );
    } else if (entry.role === "user") {
      const said = contentText(entry.content);
      if (said.trim()) items.push(message("user", said));
    }
  }
  return { ...(at ? { at } : {}), items };
}

/** A script's string literal as the command it holds: its escapes read. */
function unescaped(literal: string): string {
  return literal.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_, code: string) => {
    if (code.length > 1) return String.fromCharCode(Number.parseInt(code.slice(1), 16));
    return { n: "\n", t: "\t", r: "\r" }[code] ?? code;
  });
}

/** The fields of an agy tool call worth showing, in order: a command, a path, a search. */
const AGY_ARGUMENTS = [
  "CommandLine",
  "Path",
  "AbsolutePath",
  "TargetFile",
  "Query",
  "Url",
  "Prompt",
];

/** The prompt itself, out of the request and metadata agy wraps every one in. */
function antigravityRequest(content: string): string {
  return /<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(content)?.[1] ?? content;
}

/**
 * A row of agy's `transcript_full.jsonl`, one per step: a prompt, a model response with its tool
 * calls, a tool's output, a compaction's checkpoint. Its calls carry no id to pair a result with.
 */
export function antigravityActivity(row: Row): ActivityLine {
  const at = text(row.created_at);
  const content = text(row.content) ?? "";
  const items: ActivityItem[] = [];
  switch (row.type) {
    case "USER_INPUT": {
      const said = antigravityRequest(content);
      if (said.trim()) items.push(message("user", said));
      break;
    }
    case "PLANNER_RESPONSE": {
      if (content.trim()) items.push(message("agent", content));
      for (const call of Array.isArray(row.tool_calls) ? row.tool_calls.map(record) : []) {
        const args = record(call?.args);
        const shown = AGY_ARGUMENTS.map((key) => args?.[key]).find((v) => typeof v === "string");
        items.push(tool(text(call?.name) ?? "tool", shown ?? args));
      }
      break;
    }
    case "GENERIC": {
      const exit = typeof row.exit_code === "number" ? row.exit_code : undefined;
      items.push(result(undefined, content, row.status === "ERROR", exit));
      break;
    }
    case "CHECKPOINT":
      items.push(COMPACTION);
      break;
  }
  return { ...(at ? { at } : {}), items };
}
