import { antigravityActivity } from "../activity/rows";
import { jsonLines, parseRow, type Row, record, text } from "../json";
import { harnessState } from "../state";
import { readAntigravityAllowance } from "../usage/allowance";
import {
  antigravityHomeSessions,
  antigravitySessionFiles,
  findAntigravityConversation,
  readAntigravityCompactSummary,
  readAntigravityUsage,
} from "../usage/antigravity";
import { readAntigravityBilling } from "../usage/billing";
import {
  defineHarness,
  type HarnessDefinition,
  type LaunchSettings,
  type TurnContext,
  type TurnPlan,
} from "./define";
import { antigravityLogin } from "./login";
import { after, resuming } from "./shared";

/**
 * `--model` takes a model's family, `gemini-4-neon`, with `--effort`, or a variant that names its
 * effort, `gemini-4-neon-low`, without it: agy refuses a variant given another effort, and a level
 * a model lacks, before any turn (agy 1.5.32).
 */
function antigravitySettings({ model, effort }: LaunchSettings): string[] {
  return [...(model ? ["--model", model] : []), ...(effort ? ["--effort", effort] : [])];
}

/** `--dangerously-skip-permissions` runs its tools unasked; its status line still says `auto`. */
function antigravityInteractive(settings: LaunchSettings = {}, launchArgs: readonly string[] = []) {
  return {
    argv: [
      "agy",
      "--dangerously-skip-permissions",
      ...antigravitySettings(settings),
      ...launchArgs,
    ],
  } satisfies TurnPlan;
}

/** The same TUI for a person: agy asks before it runs what its mode does not allow. */
function antigravityOperatorResume(
  sessionId: string,
  settings: LaunchSettings = {},
  launchArgs: readonly string[] = [],
): TurnPlan {
  return {
    argv: ["agy", "--conversation", sessionId, ...antigravitySettings(settings), ...launchArgs],
  };
}

/**
 * `-p` takes its prompt as an argument only; `--input-format stream-json` reads it from stdin, one
 * `user` event per turn, and prints each step and the conversation's `result` as NDJSON.
 */
function antigravityHeadless(
  prompt: string,
  resume: readonly string[],
  context: TurnContext,
): TurnPlan {
  return {
    argv: [
      "agy",
      ...resume,
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--dangerously-skip-permissions",
      ...(context.launchArgs ?? []),
      ...antigravitySettings(context),
    ],
    stdin: antigravityMessage(prompt),
  };
}

function antigravityMessage(prompt: string): string {
  return `${JSON.stringify({ event: "user", message: { content: prompt } })}\n`;
}

function result(stdout: string): Row | undefined {
  return record(jsonLines(stdout).findLast((row) => row.event === "result")?.result);
}

/** A focus is typed after `/compact` on its line; a line break would send the rest apart. */
function compactCommand(focus: string): string {
  return `/compact ${focus.replace(/\s+/g, " ").trim()}`;
}

/** The rule agy draws once it has compacted: a line of its own, which no echoed focus can be. */
const COMPACTED = /^\s*─+ Conversation compacted ─+\s*$/m;

const AGY = {
  sessionEnv: "ANTIGRAVITY_CONVERSATION_ID",
  // What agy 1.5.32 sets in its agent's shell; its local server's address and token among them.
  callingSessionEnv: [
    "ANTIGRAVITY_AGENT",
    "ANTIGRAVITY_AGENTAPI_EXE",
    "ANTIGRAVITY_APP_DATA_DIR",
    "ANTIGRAVITY_CONVERSATION_ID",
    "ANTIGRAVITY_CSRF_TOKEN",
    "ANTIGRAVITY_LS_ADDRESS",
    "ANTIGRAVITY_LS_VERSION",
    "ANTIGRAVITY_PROJECT_ID",
    "ANTIGRAVITY_ROOT_CONVERSATION_ID",
    "ANTIGRAVITY_SOURCE_METADATA",
    "ANTIGRAVITY_TRAJECTORY_ID",
  ],
  settingsEnv: [],
  // A Google login ignores `GEMINI_API_KEY`, which bills only where settings name the Gemini API as
  // agy's provider; withheld from every harness, it would take pi's Gemini login too.
  meteredCredentials: [],
  // Herdr's integration reports the conversation of each invocation, a subagent's among them, which
  // answers its parent later; the one at a turn's end need not be the pane's own (A18).
  herdrSessionIsOwn: false,
  // The levels `--effort` takes; each model takes some of them, and agy refuses one it lacks.
  effort: ["none", "low", "medium", "high", "xhigh", "max"],
  // A resume runs at the `--model` and `--effort` it is given, and keeps the conversation.
  setHeadless: true,
  // A pane relaunched with `--conversation` at another model and effort kept its context.
  setPane: true,
  login: antigravityLogin,
  paneReady: "? for shortcuts",
  interrupted: "Interrupted · What should Antigravity CLI do instead?",
  interactive: antigravityInteractive,
  interactiveResume: (sessionId, settings, launchArgs) =>
    resuming(antigravityInteractive(settings, launchArgs), "--conversation", sessionId),
  operatorResume: antigravityOperatorResume,
  headlessTurn: (prompt, context) => antigravityHeadless(prompt, [], context),
  resumeTurn: (prompt, sessionId, context) =>
    antigravityHeadless(prompt, ["--conversation", sessionId], context),
  readSessionId: (stdout) => {
    const id = text(result(stdout)?.conversation_id);
    if (id) return id;
    return (
      text(jsonLines(stdout).find((row) => row.event === "init")?.conversation_id) || undefined
    );
  },
  readTranscript: (stdout) => text(result(stdout)?.response) ?? stdout,
  // ACP's `session/fork` copies the conversation under a new id with no model call; the CLI's
  // `/fork` is refused headless. The fork's transcript starts empty, its steps numbered on.
  // Its launch arguments are the main command's, which `acp` need not take.
  forkSession: (sessionId) => {
    const answered = (row: Row | undefined) => row?.id === 2;
    return {
      argv: ["agy", "acp"],
      stdin: `${[
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: 1, clientCapabilities: {} },
        }),
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "session/fork",
          params: { sessionId, mcpServers: [] },
        }),
      ].join("\n")}\n`,
      holdStdinUntil: (line) => answered(parseRow(line)),
      read: (stdout) => {
        const response = jsonLines(stdout).find(answered);
        const forked = text(record(response?.result)?.sessionId);
        if (forked && forked !== sessionId) return { sessionId: forked };
        const why = text(record(response?.error)?.message);
        return { error: `agy wrote no fork${why ? `: ${why}` : ""}` };
      },
    };
  },
  // `/compact` takes its focus as the text after it, headless and in a pane. Its summary also
  // quotes every prompt of the conversation, whatever the focus drops (findings/antigravity-harness.md).
  compactHeadless: (focus, sessionId, context) => {
    const plan = antigravityHeadless(compactCommand(focus), ["--conversation", sessionId], context);
    return {
      ...plan,
      read: (stdout) => {
        const steps = jsonLines(stdout).map((row) => record(row.step_update));
        const compacted = steps.some(
          (step) => step?.step_type === "checkpoint" && step.state === "DONE",
        );
        if (compacted) return { summary: "" };
        const why = text(result(stdout)?.error);
        return { error: `agy did not compact${why ? `: ${why}` : ""}` };
      },
    };
  },
  compactPane: {
    prompts: (focus) => [compactCommand(focus)],
    compacted: (screen) => COMPACTED.test(after(screen, "/compact ")),
  },
  readCompactSummary: (session) => readAntigravityCompactSummary(session),
  readSessionUsage: (sessions, _cwd, home) => readAntigravityUsage(sessions, home),
  sessionFiles: (home, session) => antigravitySessionFiles(home, session),
  homeSessions: (home) => antigravityHomeSessions(home),
  activityRow: antigravityActivity,
  findSession: (marker, since, _cwd, home) =>
    findAntigravityConversation(marker, since, home ?? harnessState().agy),
  readAllowance: ({ run }) => readAntigravityAllowance(run),
  billing: ({ run }) => readAntigravityBilling(run),
} satisfies HarnessDefinition;

export const antigravity = defineHarness(AGY, {
  hostLaunch:
    "its launch never asks (`--dangerously-skip-permissions`), and the folder's trust is answered in its pane",
  carriesSession: "agy keeps a conversation in a database beside its transcript",
  heldPrompt: "agy's prompt was never seen held after its paste",
  promptLead: "agy acts on a prompt Herdr pastes, with no words of the operator's beside it",
  launchModel: "agy logs the model it ran, its effort in the id, which `--model` takes as it is",
  keepTurnUsage: "agy logs each request in its transcript",
  readCost: "agy prints no dollars; its tokens are priced from its transcript",
  readCostTotal: "agy prints no dollars; its tokens are priced from its transcript",
  allowancePane: "`agy usage --json` reads its quota with no pane",
  localSockets: "only codex's own sandbox was found blocking local sockets (E8)",
  turnRecord:
    "agy's transcript has no row that ends a turn, and a new conversation's is in a directory of its own, named only once it starts",
});
