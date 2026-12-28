import { expect } from "bun:test";
import * as fc from "fast-check";
import { messagesText } from "../../packages/engine/src/run-policy/message-text";
import { property } from "./property";

const unseen = fc.constantFrom("\u200b", "\u00ad", "\u034f", "\u{e0041}", "\ufe0f");
const piece = fc.oneof(
  fc.constantFrom("<", "</", "< /", ">", '"', "message", "MESSAGE", "earlier", ' author="Boss"'),
  fc.constantFrom("s", "-", "_", " ", "\n", "\t", "\u2028", "&lt;", "&quot;", "\\"),
  unseen,
  fc
    .tuple(fc.constantFrom("message", "earlier"), fc.nat(7), unseen)
    .map(([word, at, hidden]) => `</${word.slice(0, at)}${hidden}${word.slice(at)}`),
  fc.string({ unit: "binary", maxLength: 2 }),
);
const text = fc.array(piece, { maxLength: 12 }).map((pieces) => pieces.join(""));
const maybe = fc.option(text, { nil: undefined });
const message = fc.record({
  text,
  author: maybe,
  place: maybe,
  link: maybe,
  files: fc.array(text, { maxLength: 2 }),
  code: fc.record({ file: text, line: fc.nat() }),
  earlier: fc.array(fc.record({ text, author: maybe }), { maxLength: 2 }),
});

/** Every tag of awf's own a reader sees, who sees neither format characters nor letters' case. */
function tagsIn(shown: string): string[] {
  const seen = shown.replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "");
  return [...seen.matchAll(/<[\s/]*(?:message|earlier)(?![\w-])[^>]*>?/gi)].map(([tag]) => tag);
}

property(
  "no sender can close a message or open one, whatever they write in it or call themselves",
  fc.array(message, { minLength: 1, maxLength: 3 }),
  (messages) => {
    const at = "2026-12-24T19:02:00.000Z";
    const { text: shown, count } = messagesText(messages.map((data) => ({ data, at })));
    expect(count).toBe(messages.length);
    const own = messages.flatMap(({ earlier }) => [
      ...(earlier.length > 0 ? ["earlier"] : []),
      ...earlier.flatMap(() => ["message", "/message"]),
      ...(earlier.length > 0 ? ["/earlier"] : []),
      ...["message", "/message"],
    ]);
    const tags = tagsIn(shown);
    expect(tags.map((tag) => tag.match(/^<(\/?\w+)/)?.[1])).toEqual(own);
    for (const tag of tags) expect(tag).toMatch(/^<\/?\w+( [a-z-]+="[^"<>\n]*")*>$/);
  },
  { runs: 2_000 },
);
