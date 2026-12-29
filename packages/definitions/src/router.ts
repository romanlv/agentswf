// `readRouter`: an event that code can't place, and the events it may turn out to be, in a .md file. Its text is
// what a decision model is given, and each event is a yes-or-no question about it. They are asked in one
// call and answered apart, so one message may be several things, or none.
import type { JsonSchema } from "@agentswf/contract/schema";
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
import { checkedInput, type Fields, objectSchema } from "./code";
import type { Text } from "./markdown";
import { matchEvents, unknownName } from "./names";
import { checkPlaceholders, fill, hasPlaceholder, namesIn } from "./placeholders";
import { DefinitionError } from "./problems";
import { closed, holdTo, NonEmpty } from "./shape";
import { readDefinition, type Source } from "./source";
import type { Spot } from "./spot";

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

/** An event's question, by the event's name under `emits`. */
const Question = Type.Union([
  NonEmpty,
  Type.Object({ question: NonEmpty, confidence: Type.Optional(Probability) }, closed),
]);

/**
 * The frontmatter, with a question for each of the events it names: the contract's schemas have no way to
 * say "any name", and which names are right is told apart, by `matchEvents`.
 */
const routerShape = (events: readonly string[]) =>
  Type.Object(
    {
      on: NonEmpty,
      model: NonEmpty,
      confidence: Probability,
      emits: Type.Object(Object.fromEntries(events.map((event) => [event, Question]))),
    },
    closed,
  );

type RouterFront = Static<ReturnType<typeof routerShape>>;

type RouterFile = {
  path: string;
  model: string;
  questions: { event: string; text: string; confidence: number }[];
  /** What the questions are about: the text under the frontmatter. */
  state: string;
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
  const router = readDefinition(file, (source) => readRouterFile(source, { ...options, input }));
  if (router instanceof DefinitionError) return { route: () => Promise.reject(router) };
  return defineRouter<Input, Emits[number]>(router, input);
}

/** Tells what is wrong with the file, against itself and against the code; sound only when nothing was told. */
function readRouterFile(
  source: Source,
  code: { on: string; input: Fields; emits: readonly string[] },
): RouterFile {
  const { path, report, body: state } = source;
  const named = source.front.children().find(({ key }) => key.value === "emits");
  const events = named?.children().map(({ key }) => key.value) ?? [];
  holdTo(routerShape(events) as unknown as JsonSchema, source.front);
  report.throwIfWrong();
  const front = source.front as Spot<RouterFront>;

  const on = front.at("on");
  if (on.value !== code.on) on.tell(unknownName("event", on.value, [code.on]));

  const emits = front.at("emits");
  matchEvents(
    emits.children().map(({ key }) => key),
    code.emits,
    (event) => emits.key.tell(`the code also acts on "${event}"; add its question under emits`),
  );

  const { input } = code;
  checkPlaceholders(state, { input });
  // The model is given the text, and nothing else: without a placeholder it would never see the event.
  if (!hasPlaceholder(state.text)) {
    const names = namesIn(input).map((name) => `{${name}}`);
    report.tell(
      source.bodyLine,
      `the text below says nothing of the event; use ${names.join(" or ")}`,
    );
  }
  const confidence = front.at("confidence").value;
  const questions = emits.children().map((spot) => {
    const { text, sure } = questionOf(spot);
    checkPlaceholders(text, { input });
    return { event: spot.key.value, text: text.text, confidence: sure ?? confidence };
  });

  const model = front.at("model");
  model.askEngine({ kind: "model", model: model.value });
  return { path, model: model.value, questions, state: state.text };
}

/** A question is a text, or one with how sure the model must be of it. */
function questionOf(spot: Spot<Static<typeof Question>>): { text: Text; sure?: number } {
  if (typeof spot.value === "string") return { text: spot.text("question") };
  const { confidence: sure } = spot.value;
  const asked = spot as Spot<Exclude<typeof spot.value, string>>;
  return { text: asked.at("question").text("question"), sure };
}

function defineRouter<Input extends JsonObject, Event extends string>(
  { path, model, questions, state }: RouterFile,
  schema: Fields,
): RouterDefinition<Input, Event> {
  return {
    async route(wf, { key, input: given, timeout }) {
      const input = checkedInput(schema, given, path);
      const asked = Object.fromEntries(
        questions.map(({ event, text }) => [event, yesNo(fill(text, input))]),
      ) as Record<Event, YesNoQuestion>;
      const { answers, record } = await wf.decisions.decide({
        key,
        model,
        state: fill(state, input),
        questions: asked,
        ...(timeout === undefined ? {} : { timeout }),
      });
      const events = questions
        .filter(({ event, confidence }) => answers[event as Event].yes >= confidence)
        .map(({ event }) => event as Event);
      return { events, answers, record };
    },
  };
}
