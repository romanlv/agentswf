// What the team says to the run, and what it is told.
import {
  type AgentRef,
  DecisionError,
  type ParticipantReply,
  type WorkflowContext,
} from "agentswf/workflow";
import { linesOf, message, reporter, type Tested } from "./agents";

/** The events the router may emit, as its `emits` declares them. */
type Meaning = Awaited<ReturnType<typeof message.route>>["events"];

/** What a message asks for, if anything. */
export async function meaningOf(
  wf: WorkflowContext,
  text: string,
  ticket: string,
): Promise<Meaning> {
  try {
    const { events } = await message.route(wf, { key: "message", input: { text, ticket } });
    return events;
  } catch (error) {
    if (!(error instanceof DecisionError)) throw error;
    // Better an answer nobody asked for than a question nobody answers.
    wf.log("the decision model failed; taken as a question", { error: error.message });
    return ["team.question"];
  }
}

export async function answer(
  agent: AgentRef,
  { author = "Someone", text }: ParticipantReply,
  progress: string,
): Promise<string> {
  const { outcome } = await agent.run(reporter.turn("team.question", { author, text, progress }));
  return outcome.answered ? outcome.value : "I can't answer that now.";
}

/** What a round of testing found, in the reporter's words or, without them, as it is. */
export async function report(agent: AgentRef, results: Tested[]): Promise<string> {
  const { outcome } = await agent.run(reporter.turn("cases.tested", { results }));
  return outcome.answered ? outcome.value : linesOf(results);
}
