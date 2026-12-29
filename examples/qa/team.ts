// What the team says to the run, and what it is told.
import type { EventTurn } from "agentswf/definitions";
import { DecisionError, type ParticipantReply, type WorkflowContext } from "agentswf/workflow";
import { linesOf, message, reporter, type Tested } from "./agents";
import { inTurn } from "./in-turn";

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

/**
 * The run's reporter, asked one thing at a time. It keeps what it has been told. A turn that fails or times
 * out closes its agent, so the next thing is asked of a new one.
 */
export function reporterOf(wf: WorkflowContext) {
  const turns = inTurn();
  let number = 1;
  /** What it says; undefined when it can't. */
  return (turn: EventTurn<object>) =>
    turns.add(async () => {
      const key = number === 1 ? "reporter" : `reporter-${number}`;
      const agent = await wf.agents.open({ key, ...reporter.open });
      const { outcome } = await agent.run(turn);
      if (outcome.kind === "failed" || outcome.kind === "timed-out") number++;
      return outcome.answered ? outcome.value : undefined;
    });
}

type Reporter = ReturnType<typeof reporterOf>;

export async function answer(
  ask: Reporter,
  { author = "Someone", text }: ParticipantReply,
  progress: string,
): Promise<string> {
  const turn = reporter.turn("team.question", { author, text, progress });
  return (await ask(turn)) ?? "I can't answer that now.";
}

/** What a round of testing found, in the reporter's words or, without them, as it is. */
export async function report(ask: Reporter, results: Tested[]): Promise<string> {
  return (await ask(reporter.turn("cases.tested", { results }))) ?? linesOf(results);
}
