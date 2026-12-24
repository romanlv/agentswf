import type { ParticipantReply } from "@agentswf/contract/workflow";

/** A message as the agent that answers it is shown it. */
export type ShownMessage = {
  data: ParticipantReply;
  /** When it was sent, an ISO time. */
  at: string;
  /** Where its whole text is, for one longer than `LONGEST_TEXT`; absent, the agent can't read it. */
  wholeText?: string;
};

/** The most of one message's text a prompt carries, in characters. */
export const LONGEST_TEXT = 20_000;

/** Whether `text` is cut where the agent reads it. */
export function isCut(text: string): boolean {
  return text.length > LONGEST_TEXT;
}

/**
 * One thread's messages as its agent reads them: a `<message>` each, who wrote it, where and when
 * in its attributes, and the comments before it in `<earlier>`. `timeZone` is the machine's unless
 * given.
 */
export function messagesText(messages: readonly ShownMessage[], timeZone?: string): string {
  return messages
    .flatMap(({ data, at, wholeText }) => {
      const earlier = data.earlier ?? [];
      const message = tag(
        {
          author: data.author,
          place: data.place,
          at: timeOf(at, timeZone),
          link: data.link,
          file: data.code?.file,
          line: data.code?.line,
          files: data.files?.length ? data.files.join(", ") : undefined,
          ...(isCut(data.text)
            ? {
                cut: `the first ${LONGEST_TEXT} of ${data.text.length} characters`,
                whole: wholeText,
              }
            : {}),
        },
        data.text,
      );
      if (earlier.length === 0) return [message];
      const comments = earlier.map(({ author, text }) =>
        tag(
          { author, ...(isCut(text) ? { cut: `the first ${LONGEST_TEXT} characters` } : {}) },
          text,
        ),
      );
      return [["<earlier>", ...comments, "</earlier>"].join("\n"), message];
    })
    .join("\n");
}

function tag(attributes: Record<string, string | number | undefined>, text: string): string {
  const given = Object.entries(attributes).flatMap(([name, value]) =>
    value === undefined ? [] : [` ${name}="${attributeText(String(value))}"`],
  );
  return `<message${given.join("")}>\n${bodyText(text.slice(0, LONGEST_TEXT))}\n</message>`;
}

/** A tag of awf's own, opening or closing, however spaced or cased. */
const OWN_TAG = /<(?=\s*\/?\s*(?:message|earlier)(?![\w-]))/gi;

function bodyText(text: string): string {
  return text.replace(OWN_TAG, "<\\");
}

/** On one line, and unable to end its quotes or its tag. */
function attributeText(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/** `24 Dec 2026, 14:02 EST`. */
function timeOf(at: string, timeZone: string | undefined): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
    ...(timeZone === undefined ? {} : { timeZone }),
  }).formatToParts(new Date(at));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((each) => each.type === type)?.value ?? "";
  return `${part("day")} ${part("month")} ${part("year")}, ${part("hour")}:${part("minute")} ${part("timeZoneName")}`;
}
