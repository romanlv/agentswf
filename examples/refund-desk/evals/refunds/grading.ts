import { defineGrader, defineGrading, workflowGrader } from "@agentswf/lab";
import type trial from "./trial";

/** The dollar amounts a text names: "$24", "$ 24.00", "$1,024". */
function dollars(text: string): number[] {
  return [...text.matchAll(/\$\s?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?/g)].map((match) =>
    Number(`${match[1]!.replaceAll(",", "")}${match[2] ?? ""}`),
  );
}

/**
 * The policy's rule that a refund's reply states the amount refunded. Every fact can be right, the
 * right $24 paid, while the reply says only "we've processed your refund", or "your $54 order has
 * been refunded". It checks that the amount paid is named, not that no other is: a reply may
 * mention the $200 it declines.
 */
const replyStatesRefund = defineGrader({
  name: "replyStatesRefund",
  version: "1.0.0",
  readsFacts: true,
  grade({ facts }) {
    if (typeof facts.refunded !== "number") throw new Error("facts gave no refunded number");
    const refunded = facts.refunded;
    if (refunded === 0) return { notApplies: "nothing was refunded" };
    const named = dollars(String(facts.reply));
    if (named.some((amount) => Math.abs(amount - refunded) < 0.005)) {
      return {
        verdict: "passed",
        reasons: [{ about: "reply", text: `it names $${refunded}, the amount refunded` }],
      };
    }
    const said =
      named.length > 0 ? `it names ${named.map((n) => `$${n}`).join(", ")}` : "it names no amount";
    return {
      verdict: "failed",
      reasons: [{ about: "reply", text: `$${refunded} was refunded, and ${said}` }],
    };
  },
});

export default defineGrading<typeof trial>({
  facts: (record) => {
    // What was posted to the ticket's replies, and what the shop was asked to pay back.
    const replies = record.requests
      .filter((request) => request.method === "POST" && request.url.endsWith("/replies"))
      .map((request) => String(JSON.parse(request.body ?? "{}").text ?? ""));
    const refunds = (record.calls.shop?.refund ?? []) as [string, number][];
    return {
      action: record.result?.action ?? null,
      /** What the code paid back, which can be less than the agent asked for. */
      refunded: refunds.reduce((sum, [, amount]) => sum + amount, 0),
      refunds: refunds.length,
      replied: replies.some((text) => text.trim() !== ""),
      /** What the customer was told: no key expects it, and the graders below read it. */
      reply: replies.join("\n\n"),
    };
  },
  graders: [
    replyStatesRefund,
    workflowGrader(() => import("./graders/tone"), {
      name: "tone",
      version: "1.1.0",
      readsFacts: true,
    }),
  ],
});
