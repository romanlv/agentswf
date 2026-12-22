// Holds the placeholders of a text to what can fill them.
import type { JsonObject } from "@agentswf/contract/workflow";
import type { Text } from "./front";
import { unknownName } from "./names";
import { namesIn, type Placeholder, placeholdersIn, presenceOf, valueAt } from "./placeholders";
import type { Tell } from "./problems";
import type { Fields } from "./schema";

/** What may fill a text: what comes with an event, and the file's own settings. */
type Fillers = {
  input?: Fields;
  settings?: { schema: Fields; values: JsonObject };
  /** What comes with the events told after this text, which can't fill it. */
  later?: readonly Fields[];
};

export function checkText({ text, lineOf }: Text, fillers: Fillers, tell: Tell): void {
  for (const placeholder of placeholdersIn(text)) {
    const problem = problemOf(placeholder, fillers);
    if (problem) tell(lineOf(placeholder.written, placeholder.line), problem);
  }
}

function problemOf(
  { name, written, doubled }: Placeholder,
  { input, settings, later = [] }: Fillers,
): string | undefined {
  if (doubled)
    return `{${written}} has two braces; write ${written}, or {\\${written}} for the text itself`;
  const path = name.split(".");
  // The file is all there is to know of its own settings, so an optional one will do if it is there.
  if (settings && presenceOf(settings.schema, path) !== "never")
    return (valueAt(settings.values, path) ?? null) === null
      ? `"${name}" has no value in this file`
      : undefined;
  switch (input ? presenceOf(input, path) : "never") {
    case "always":
      return undefined;
    case "maybe":
      return `"${name}" may be absent or null; have the code always give one, even if it says "none"`;
    case "never": {
      if (later.some((each) => presenceOf(each, path) !== "never"))
        return `"${name}" comes with an event, and this text is told before any; use it in a ## section`;
      const known = [input, settings?.schema].flatMap((each) => (each ? namesIn(each) : []));
      return `${unknownName("placeholder", name, known)}; for the text itself write \\${written}`;
    }
  }
}
