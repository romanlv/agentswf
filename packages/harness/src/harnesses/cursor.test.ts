import { describe, expect, test } from "bun:test";
import { cursor } from "./cursor";

const PROMPT = `Reply with one word and run nothing: ok c2

This is a check.

The word is all of the answer.
`;

const STATUS = `

  Composer 2.5                                    Run Everything
  /repo · main`;

const held = (screen: string) => cursor.heldPrompt!(screen, PROMPT);

/** Screens as cursor 2026.12.15 drew them. */
describe("a prompt cursor holds unsent", () => {
  test("is held when its input shows it, whole or scrolled to its end", () => {
    expect(held(`  Cursor Agent\n\n  → ${PROMPT.replaceAll("\n", "\n    ")}${STATUS}`)).toBe(true);
    expect(
      held(
        `  → Plan, search, build anything${STATUS}
  →
    This is a check.

    The word is all of the answer.
${STATUS}`,
      ),
    ).toBe(true);
  });

  test("is held when its input collapsed it into a placeholder", () => {
    expect(held(`  → [Pasted text #1 +65 lines]${STATUS}`)).toBe(true);
  });

  test("is not held once submitted, or where the input shows anything else", () => {
    const sent = `  ${PROMPT.replaceAll("\n", "\n  ")}\n  Composing\n\n  → Add a follow-up      ctrl+c to stop`;
    expect(held(`${sent}${STATUS}`)).toBe(false);
    expect(held(`  → Plan, search, build anything${STATUS}`)).toBe(false);
    expect(held(`  →${STATUS}`)).toBe(false);
    expect(held("❯ cursor-agent --force --trust")).toBe(false);
  });
});
