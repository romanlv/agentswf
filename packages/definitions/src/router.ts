// `readRouter`: an event that code can't place, and the events it may turn out to be, in a .md file. Its text is
// what a decision model is given, and each event is a yes-or-no question about it. They are asked in one
// call and answered apart, so one message may be several things, or none.
import {
  type Answers,
  type DecisionDirectory,
  type DecisionRecord,
  type JsonObject,
  type OutputSchema,
  type Timeout,
  type YesNoQuestion,
  yesNo,
} from "@agentswf/contract/workflow";
import Type, { type Static } from "typebox";
import type { DefinitionFile } from "./file";
import type { At, Text } from "./front";
import { sameEvents, unknownName } from "./names";
import { fill, namesIn, placeholdersIn } from "./placeholders";
import { noteName, type Tell } from "./problems";
import { readChecked } from "./read";
import { checkedInput, closed, type Fields, fits, NonEmpty, objectSchema } from "./schema";
import { checkText } from "./text-checks";

export type RouterDefinition<Input, Event extends string> = {
  /**
   * Asks the model about one event. `events` are those it emits: each the model is at least `confidence`
   * sure of, in the file's order. `answers` and `record` are the decision's own. Rejects as
   * `wf.decisions.decide` does, so a model that failed never reads as one that was unsure.
   */
  route(
    wf: { readonly decisions: DecisionDirectory },
    /** `key` names the decision in the run's record, and `timeout` bounds it. */
    spec: { key: string; input: Input; timeout?: Timeout },
  ): Promise<{
    events: Event[];
    answers: Answers<Record<Event, YesNoQuestion>>;
    record: DecisionRecord;
  }>;
};

const Probability = Type.Number({ minimum: 0, maximum: 1 });

const ROUTER = Type.Object(
  {
    on: NonEmpty,
    model: NonEmpty,
    confidence: Probability,
    emits: Type.Record(
      Type.String(),
      Type.Union([
        NonEmpty,
        Type.Object({ question: NonEmpty, confidence: Type.Optional(Probability) }, closed),
      ]),
    ),
  },
  closed,
);

type Question = { event: At<string>; text: Text; confidence: number };

/** A router's file as plain data, each part with its line. */
type RouterFile = {
  path: string;
  on: At<string>;
  model: At<string>;
  emitsLine: number;
  questions: Question[];
  /** What the questions are about: the text under the frontmatter. */
  state: Text;
  stateLine: number;
};

/**
 * Reads a router's file, beside the workflow. Throws a `DefinitionError`, with every problem and its line,
 * when the file is wrong or doesn't fit the code.
 */
export function readRouter<Input extends JsonObject, const Emits extends readonly string[]>(
  file: URL,
  options: {
    /** The event the code gives it, which the file says too. */
    on: string;
    /** What comes with the event, an object the file may use: `{text}`. */
    input: OutputSchema<Input>;
    /** The events the code acts on. The file has a question for each, and for no other. */
    emits: Emits;
  },
): RouterDefinition<Input, Emits[number]> {
  const input = objectSchema(options.input, "input");
  const read = readChecked(file, (source, tell) => {
    const router = parseRouter(source, tell);
    if (!router) return undefined;
    checkEvents(router, options, tell);
    checkTexts(router, input, tell);
    noteName({ file: source.path, line: router.model.line, model: router.model.value });
    return router;
  });
  if (read.fail) {
    const { fail } = read;
    return { route: async () => fail() };
  }
  return defineRouter<Input, Emits[number]>(read.value, input);
}

function parseRouter(
  { path, front, body, bodyLine }: DefinitionFile,
  tell: Tell,
): RouterFile | undefined {
  if (!fits(ROUTER as unknown as Fields, front, tell)) return undefined;
  const { on, model, confidence, emits } = front.value as Static<typeof ROUTER>;
  return {
    path,
    on: { value: on, line: front.lineOf("on") },
    model: { value: model, line: front.lineOf("model") },
    emitsLine: front.keyLineOf("emits"),
    questions: Object.entries(emits).map(([event, given]) => ({
      event: { value: event, line: front.keyLineOf("emits", event) },
      ...(typeof given === "string"
        ? { text: front.textAt("question", "emits", event), confidence }
        : {
            text: front.textAt("question", "emits", event, "question"),
            confidence: given.confidence ?? confidence,
          }),
    })),
    state: body,
    stateLine: bodyLine,
  };
}

function checkEvents(
  { on, emitsLine, questions }: RouterFile,
  code: { on: string; emits: readonly string[] },
  tell: Tell,
): void {
  if (on.value !== code.on) tell(on.line, unknownName("event", on.value, [code.on]));
  sameEvents(
    questions.map(({ event }) => event),
    code.emits,
    tell,
    {
      line: emitsLine,
      says: (event) => `the code also acts on "${event}"; add its question under emits`,
    },
  );
}

/** The model is given the text, and nothing else: without a placeholder it would never see the event. */
function checkTexts({ state, stateLine, questions }: RouterFile, input: Fields, tell: Tell): void {
  checkText(state, { input }, tell);
  if (placeholdersIn(state.text).length === 0)
    tell(
      stateLine,
      `the text below says nothing of the event; use ${namesIn(input)
        .map((name) => `{${name}}`)
        .join(" or ")}`,
    );
  for (const { text } of questions) checkText(text, { input }, tell);
}

function defineRouter<Input extends JsonObject, Event extends string>(
  { path, model, questions, state }: RouterFile,
  schema: Fields,
): RouterDefinition<Input, Event> {
  return {
    async route(wf, { key, input: given, timeout }) {
      const input = checkedInput(schema, given, path);
      const asked = Object.fromEntries(
        questions.map(({ event, text }) => [event.value, yesNo(fill(text.text, input))]),
      ) as Record<Event, YesNoQuestion>;
      const { answers, record } = await wf.decisions.decide({
        key,
        model: model.value,
        state: fill(state.text, input),
        questions: asked,
        ...(timeout === undefined ? {} : { timeout }),
      });
      const events = questions
        .filter(({ event, confidence }) => answers[event.value as Event].yes >= confidence)
        .map(({ event }) => event.value as Event);
      return { events, answers, record };
    },
  };
}
