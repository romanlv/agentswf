// Checked by `tsc --noEmit`, never run: what the code's side of a file holds the workflow to.
import type {
  AgentRef,
  Duration,
  JsonValue,
  OutputSchema,
  WorkflowContext,
} from "@agentswf/contract/workflow";
import Type, { type Static, type TSchema } from "typebox";
import { readAgent, readRouter } from "./index";

/** As `agentswf/typebox` has it, which this package doesn't import. */
const typed = <Schema extends TSchema>(schema: Schema) =>
  schema as Schema & OutputSchema<Extract<Static<Schema>, JsonValue>>;

const Case = typed(Type.Object({ title: Type.String() }));
const Result = typed(Type.Object({ passed: Type.Boolean() }));
const file = new URL("./tester.md", import.meta.url);
const tester = readAgent(file, {
  fields: typed(Type.Object({ account: Type.String(), tries: Type.Optional(Type.Integer()) })),
  events: {
    "case.ready": { input: Case, schema: Result },
    "case.retry": { input: Case, schema: Result },
    "chat.question": { input: typed(Type.Object({ text: Type.String() })) },
    "run.over": {},
  },
});
const router = readRouter(file, {
  on: "slack.message",
  input: typed(Type.Object({ text: Type.String() })),
  emits: ["slack.question", "slack.request"],
});

export async function run(
  wf: WorkflowContext,
  agent: AgentRef,
  either: "case.ready" | "case.retry",
) {
  await wf.agents.open({ key: "tester", ...tester.open, cwd: "/elsewhere" });
  const account: string = tester.fields.account;
  const tries: number | undefined = tester.fields.tries;
  // @ts-expect-error Not a field the workflow declared.
  void tester.fields.acount;

  const tested = await agent.run(tester.turn(either, { title: "sign in" }));
  if (tested.outcome.answered) {
    const passed: boolean = tested.outcome.value.passed;
    void passed;
  }
  const said = await agent.run(tester.turn("chat.question", { text: "how is it going?" }));
  if (said.outcome.answered) {
    const text: string = said.outcome.value;
    void text;
  }
  const timeout: Duration | undefined = tester.turn("run.over").timeout;

  // @ts-expect-error Not an event this agent is sent.
  tester.turn("case.redy", { title: "sign in" });
  // @ts-expect-error Another event's input.
  tester.turn("case.ready", { text: "sign in" });
  // @ts-expect-error An input left out.
  tester.turn("case.ready");
  // @ts-expect-error An input for an event that has none.
  tester.turn("run.over", { title: "sign in" });

  const { events: emitted, answers } = await router.route(wf, {
    key: "slack",
    input: { text: "hello" },
  });
  const names: ("slack.question" | "slack.request")[] = emitted;
  const sure: number = answers["slack.question"].yes;
  // @ts-expect-error Not what the router is given.
  await router.route(wf, { key: "slack", input: { txet: "hello" } });
  return [account, tries, timeout, names, sure];
}
