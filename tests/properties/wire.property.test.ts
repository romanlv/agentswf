import * as fc from "fast-check";
import {
  type ControlRequest,
  type ControlResponse,
  decodeControlRequest,
  decodeControlResponse,
  type GivenInput,
  PEER_STATES,
  type PeerView,
  TOOL_CODES,
  WIRE_VERSION,
} from "../../packages/contract/src/wire";
import { property } from "./property";

const said = fc.string({ minLength: 1, maxLength: 12 }).filter((text) => text.trim() !== "");
const name = fc.stringMatching(/^[a-z][a-z0-9-]{0,7}$/);
const time = fc.nat();
const maybe = { requiredKeys: [] as never[] };
const version = WIRE_VERSION;
const session = fc.record({ session: name }, maybe);
const given: fc.Arbitrary<GivenInput> = fc.oneof(
  fc.constant({}),
  fc.record({ raw: said }),
  fc.record({ args: fc.array(fc.string(), { minLength: 1, maxLength: 3 }) }),
);

const requests: fc.Arbitrary<ControlRequest> = fc.oneof(
  fc.tuple(name, given, session).map(([operationId, input, by]) => ({
    version,
    command: "result" as const,
    operationId,
    ...input,
    ...by,
  })),
  fc
    .tuple(name, given, session)
    .map(([tool, input, by]) => ({ version, command: "tool" as const, tool, ...input, ...by })),
  fc
    .tuple(name, said, fc.record({ timeoutMs: fc.integer({ min: 1 }) }, maybe), session)
    .map(([operationId, reason, wait, by]) => ({
      version,
      command: "waiting" as const,
      operationId,
      reason,
      ...wait,
      ...by,
    })),
  session.map((by) => ({ version, command: "peers" as const, ...by })),
  fc
    .tuple(
      fc.constantFrom("send" as const, "reply" as const),
      name,
      said,
      fc.oneof(
        fc.constant({}),
        fc.constant({ awaitReply: true as const }),
        fc.record({ awaitReply: fc.constant(true as const), timeoutMs: fc.integer({ min: 1 }) }),
      ),
      session,
    )
    .map(([command, peer, text, wait, by]) => ({ version, command, peer, text, ...wait, ...by })),
);

const common = {
  peer: name,
  can: fc.constantFrom("send" as const, "reply" as const, "both" as const),
  queued: fc.nat(),
  purpose: fc.string({ maxLength: 8 }),
};
const peers: fc.Arbitrary<PeerView> = fc.oneof(
  fc.record({ ...common, kind: fc.constant("participant" as const) }),
  fc.record(
    {
      ...common,
      kind: fc.constant("agent" as const),
      state: fc.constantFrom(...PEER_STATES),
      awaits: name,
      reason: said,
    },
    { requiredKeys: ["peer", "can", "queued", "purpose", "kind", "state"] },
  ),
);
const until = fc.record({ until: time }, maybe);

const responses: fc.Arbitrary<ControlResponse> = fc
  .tuple(
    fc.oneof(
      fc.constant({ version, kind: "accepted" as const }),
      fc.tuple(time, fc.option(time)).map(([waitUntil, more]) => ({
        version,
        kind: "waiting" as const,
        waitUntil,
        ...(more === null ? {} : { deadline: waitUntil + more }),
      })),
      fc.tuple(name, said, until).map(([peer, notice, by]) => ({
        version,
        kind: "awaiting-reply" as const,
        peer,
        notice,
        ...by,
      })),
      fc.tuple(fc.integer({ min: 1 }), said, until).map(([message, notice, by]) => ({
        version,
        kind: "sent" as const,
        message,
        notice,
        ...by,
      })),
      fc
        .record({ output: fc.string() }, maybe)
        .map((output) => ({ version, kind: "tool-result" as const, ...output })),
      fc
        .tuple(fc.constantFrom("failed" as const, "timed-out" as const, "cancelled" as const), said)
        .map(([outcome, error]) => ({ version, kind: "tool-failed" as const, outcome, error })),
      fc
        .tuple(fc.constantFrom(...TOOL_CODES), said)
        .map(([code, error]) => ({ version, kind: "rejected" as const, code, error })),
      fc
        .tuple(
          fc.array(peers, { maxLength: 3 }),
          fc.array(name, { maxLength: 2 }),
          fc.string(),
          fc.record(
            { awaits: fc.tuple(name, until).map(([peer, by]) => ({ peer, ...by })) },
            maybe,
          ),
        )
        .map(([peers, owes, text, awaits]) => ({
          version,
          kind: "peers" as const,
          peers,
          owes,
          text,
          ...awaits,
        })),
    ),
    fc.record({ owing: said }, maybe),
  )
  .map(([response, owing]) => ({ ...response, ...owing }));

property(
  "every request and response its type allows is decoded as it was sent",
  fc.tuple(requests, responses),
  ([request, response]) => {
    for (const [sent, decoded] of [
      [request, decodeControlRequest(JSON.parse(JSON.stringify(request)))],
      [response, decodeControlResponse(JSON.parse(JSON.stringify(response)))],
    ] as const)
      if (!decoded.ok || !Bun.deepEquals(decoded.value, sent))
        throw new Error(`${JSON.stringify(sent)} decoded as ${JSON.stringify(decoded)}`);
  },
);

const strings = ["operationId", "session", "raw", "tool", "reason", "peer", "text", "owing"];
const others = ["args", "timeoutMs", "awaitReply", "waitUntil", "deadline", "until", "peers"];
/** A message with one field given another value, or a field that is another message's. */
const altered = fc
  .tuple(
    fc.oneof(requests, responses),
    fc.constantFrom("version", "command", "kind", "notice", "owes", ...strings, ...others),
    fc.oneof(fc.jsonValue({ maxDepth: 2 }), fc.constantFrom(null, "", " ", 1.5, -1, [""], {})),
  )
  .map(([message, field, value]): Record<string, unknown> => ({ ...message, [field]: value }));

property(
  "a message altered is refused, or decoded as it is with a string where a string belongs",
  altered,
  (message) => {
    for (const decoded of [decodeControlRequest(message), decodeControlResponse(message)]) {
      if (!decoded.ok) continue;
      const value: Record<string, unknown> = { ...decoded.value };
      const wrong = strings.filter((field) => field in value && typeof value[field] !== "string");
      if (wrong.length > 0 || !Bun.deepEquals(value, message))
        throw new Error(`decoded as ${JSON.stringify(value)}`);
    }
  },
  { runs: 5_000 },
);
