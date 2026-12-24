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

/** The most of a thread one turn is given, in characters. */
export const LONGEST_TURN = 100_000;

/** Whether `text` is cut where the agent reads it. */
export function isCut(text: string): boolean {
  return text.length > LONGEST_TEXT;
}

/**
 * One thread's messages as its agent reads them: a `<message>` each, who wrote it, where and when
 * in its attributes, and the comments before it in `<earlier>`. `count` is how many it holds, the
 * first of them, as many as fit in `LONGEST_TURN` and at least one. `timeZone` is the machine's
 * unless given.
 */
export function messagesText(
  messages: readonly ShownMessage[],
  timeZone?: string,
): { text: string; count: number } {
  const shown = fitting(
    messages.map((message) => messageText(message, timeZone)),
    LONGEST_TURN,
  );
  return { text: shown.join("\n"), count: shown.length };
}

/** One message, after as many of the newest comments before it as fit with it in a turn. */
function messageText({ data, at, wholeText }: ShownMessage, timeZone: string | undefined): string {
  const message = tag(
    {
      author: brief(data.author),
      place: brief(data.place),
      at: timeOf(at, timeZone),
      link: brief(data.link),
      file: brief(data.code?.file),
      line: data.code?.line,
      files: data.files?.length ? brief(data.files.join(", ")) : undefined,
      ...(isCut(data.text)
        ? {
            cut: `the first ${LONGEST_TEXT} of ${data.text.length} characters`,
            whole: wholeText,
          }
        : {}),
    },
    data.text,
  );
  const earlier = data.earlier ?? [];
  if (earlier.length === 0) return message;
  const newestFirst = earlier
    .map(({ author, text }) =>
      tag(
        {
          author: brief(author),
          ...(isCut(text) ? { cut: `the first ${LONGEST_TEXT} characters` } : {}),
        },
        text,
      ),
    )
    .reverse();
  const comments = fitting(newestFirst, LONGEST_TURN - message.length).reverse();
  const left = earlier.length - comments.length;
  const opening = left > 0 ? `<earlier left-out="the ${left} oldest">` : "<earlier>";
  return [opening, ...comments, "</earlier>", message].join("\n");
}

/** The first of `texts`, as many as `room` characters hold, and at least one. */
function fitting(texts: readonly string[], room: number): string[] {
  let used = 0;
  const past = texts.findIndex((text, index) => {
    used += text.length + 1;
    return index > 0 && used > room;
  });
  return texts.slice(0, past < 0 ? texts.length : past);
}

/** The most of an attribute a sender fills that is shown, in characters. */
const LONGEST_ATTRIBUTE = 1_000;

function brief(value: string | undefined): string | undefined {
  return value !== undefined && value.length > LONGEST_ATTRIBUTE
    ? `${value.slice(0, LONGEST_ATTRIBUTE)}…`
    : value;
}

function tag(attributes: Record<string, string | number | undefined>, text: string): string {
  const given = Object.entries(attributes).flatMap(([name, value]) =>
    value === undefined ? [] : [` ${name}="${attributeText(String(value))}"`],
  );
  return `<message${given.join("")}>\n${bodyText(text.slice(0, LONGEST_TEXT))}\n</message>`;
}

const UNSEEN = "\\p{Cf}\\p{Default_Ignorable_Code_Point}";
const OWN_NAMES = ["message", "earlier"].map((name) => [...name].join(`[${UNSEEN}]*`)).join("|");
/** What reads as a tag of awf's own: however spaced, slashed or cased, unseen characters and all. */
const OWN_TAG = new RegExp(`<(?=[\\s/${UNSEEN}]*(?:${OWN_NAMES})(?![${UNSEEN}]*[\\w-]))`, "giu");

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
