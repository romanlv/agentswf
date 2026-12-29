// Holds a value of the frontmatter to a schema, and says each way it doesn't fit in words, at its line.
import type { JsonSchema } from "@agentswf/contract/schema";
import Type from "typebox";
import { Errors } from "typebox/value";
import { unknownName } from "./names";
import { type AnySpot, QUOTE } from "./spot";

/** For an object's schema: a field it doesn't declare is refused. */
export const closed = { additionalProperties: false };
export const NonEmpty = Type.String({ minLength: 1 });

/** Where a field belongs that isn't one of the shape's: `goes with an event, under on`. */
export type Elsewhere = Readonly<Record<string, string>>;

/** One way a value doesn't fit. */
type Misfit = {
  tell(): void;
  /** How many names it is about, or one. */
  size: number;
};

/** Tells each way the value doesn't fit. */
export function holdTo(schema: JsonSchema, spot: AnySpot, elsewhere: Elsewhere = {}): void {
  for (const misfit of misfitsOf(spot, shapesOf(schema), elsewhere)) misfit.tell();
}

/** A schema that isn't a choice of others. */
type Shape = Exclude<JsonSchema, { anyOf: JsonSchema[] }>;

function shapesOf(schema: JsonSchema): Shape[] {
  return "anyOf" in schema ? schema.anyOf.flatMap(shapesOf) : [schema];
}

/**
 * The misfits with the shape the value is nearest to; that it has none, when it is nothing like any of them.
 * `known` is every shape it might have had, for what is said of a name that is in another of them.
 */
function misfitsOf(
  spot: AnySpot,
  shapes: Shape[],
  elsewhere: Elsewhere = {},
  known: Shape[] = shapes,
): Misfit[] {
  const like = shapes.length === 1 ? shapes : shapes.filter((shape) => isLike(spot.value, shape));
  if (like.length === 0)
    return [wrong(spot, `has a value it can't have; it may be ${inWords(known)}`)];
  const sizeOf = (misfits: Misfit[]) => misfits.reduce((sum, { size }) => sum + size, 0);
  return like
    .map((shape) => misfitsWith(spot, shape, known, elsewhere))
    .reduce((nearest, each) => (sizeOf(each) < sizeOf(nearest) ? each : nearest));
}

function misfitsWith(spot: AnySpot, shape: Shape, known: Shape[], elsewhere: Elsewhere): Misfit[] {
  const { value } = spot;
  const misfits = valueProblems(value, shape, known).map((problem) => wrong(spot, problem));
  if (!("type" in shape)) return misfits;
  if (shape.type === "array" && Array.isArray(value)) {
    const items = known.flatMap((each) =>
      "type" in each && each.type === "array" ? shapesOf(each.items) : [],
    );
    for (const item of spot.children())
      misfits.push(...misfitsOf(item, shapesOf(shape.items), {}, items));
  }
  if (shape.type === "object" && isMap(value)) {
    misfits.push(...misfitNames(spot, shape, known, elsewhere));
    for (const field of spot.children()) {
      const name = String(field.name);
      if (!Object.hasOwn(shape.properties, name)) continue;
      const also = fieldsOf(known).flatMap(([key, schema]) =>
        key === name ? shapesOf(schema) : [],
      );
      misfits.push(...misfitsOf(field, shapesOf(shape.properties[name]!), {}, also));
    }
  }
  return misfits;
}

type Fields = Extract<Shape, { type: "object" }>;

/** The fields a map has and shouldn't, and those it lacks. */
function misfitNames(spot: AnySpot, shape: Fields, known: Shape[], elsewhere: Elsewhere): Misfit[] {
  const names = Object.keys(spot.value as object);
  const lacking = (shape.required ?? []).filter((name) => !names.includes(name));
  const extra =
    shape.additionalProperties === false
      ? spot.children().filter(({ name }) => !Object.hasOwn(shape.properties, String(name)))
      : [];
  const misfits: Misfit[] = extra.map(({ key }) => ({
    size: 1,
    tell: () =>
      key.tell(
        Object.hasOwn(elsewhere, key.value)
          ? `"${key.value}" ${elsewhere[key.value]}`
          : unknownName("field", key.value, [...new Set(fieldsOf(known).map(([name]) => name))]),
      ),
  }));
  if (lacking.length > 0)
    misfits.push({
      size: lacking.length,
      tell: () => {
        // An extra field is most likely a typo of the one it lacks, and told as that.
        if (extra.length === 0) spot.tell(`${spot.called} needs ${lacking.join(" and ")}`);
      },
    });
  return misfits;
}

/** TypeBox's errors for a value itself, whatever is in it. */
function errorsOf(value: unknown, shape: Shape) {
  const inside = ["items", "properties", "required", "additionalProperties"];
  const own = Object.entries(shape).filter(([keyword]) => !inside.includes(keyword));
  return Errors(Object.fromEntries(own), value);
}

/** Whether the value could have been meant as the shape: of its type, and of its values. */
function isLike(value: unknown, shape: Shape): boolean {
  return !errorsOf(value, shape).some(({ keyword }) => ["type", "const", "enum"].includes(keyword));
}

/** What is wrong with a value itself, in words that follow its name. */
function valueProblems(value: unknown, shape: Shape, known: Shape[]): string[] {
  return errorsOf(value, shape).map(({ keyword, message }) => {
    if (keyword === "const") return `is ${inWords(known)}`;
    if (keyword === "enum" && "enum" in shape) return `is ${shape.enum!.join(" or ")}`;
    // `prompt: {text}` is a YAML map.
    const map =
      keyword === "type" && "type" in shape && shape.type === "string" && typeof value === "object";
    return `${message}${map ? `; ${QUOTE}` : ""}`;
  });
}

function wrong(spot: AnySpot, problem: string): Misfit {
  return {
    size: 1,
    tell: () =>
      spot.value === null
        ? spot.key.tell(`${spot.called} has no value; a text that starts with # goes in quotes`)
        : spot.tell(`${spot.called} ${problem}`),
  };
}

const isMap = (value: unknown) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function fieldsOf(shapes: readonly Shape[]): [name: string, schema: JsonSchema][] {
  return shapes.flatMap((shape) =>
    "type" in shape && shape.type === "object" ? Object.entries(shape.properties) : [],
  );
}

/** `text or { harness, model }`, `"dev" or "staging"`. */
function inWords(shapes: readonly Shape[]): string {
  return shapes
    .map((shape) => {
      if ("const" in shape && shape.const !== undefined) return JSON.stringify(shape.const);
      if ("enum" in shape && shape.enum)
        return shape.enum.map((each) => JSON.stringify(each)).join(" or ");
      if (!("type" in shape)) return "something else";
      if (shape.type === "object") return `{ ${(shape.required ?? []).join(", ")} }`;
      return shape.type === "string" ? "text" : shape.type;
    })
    .join(" or ");
}
