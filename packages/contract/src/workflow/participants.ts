import type { PARTICIPANT } from "../participant";
import type { AgentRunTextSpec, CallerRef } from "./agents";
import type { EventId } from "./events";
import type { JsonObject } from "./json";

export type PeerKey = string;

/**
 * A peer the engine issued: an agent this workflow opened, or a participant outside the run it
 * connected. Only the engine makes one, so a workflow cannot name a peer it was not given.
 */
export interface PeerRef {
  /** Logical key in the workflow context that issued this reference. */
  readonly key: PeerKey;
  readonly [PARTICIPANT]: true;
}

export interface ParticipantSpec {
  key: PeerKey;
  /** For whatever answers as it: passed along in `awf inbox`'s `route` items, never read by awf. */
  labels?: JsonObject;
  /**
   * The run answers its messages with `answerWith` and `answer`, from this connect on. The workflow
   * declares `{key}:reply: ParticipantReply` in `events`.
   */
  answers?: true;
}

/**
 * What `answerWith` did: `none`, no message was due; `answered`, every thread due was settled;
 * `busy`, the agent has other work, or another `answerWith` on the participant is running, and what
 * is due wakes the loop once the agent is free; `failed`, a turn failed, or the agent is closed,
 * whether or not a message was due: start no other turn on it.
 */
export type AnswerOutcome = "none" | "answered" | "busy" | "failed";

export interface ParticipantRef extends PeerRef {
  /** Writes to it without a turn: an item in `awf inbox` for whatever answers as it. */
  post(text: string): Promise<void>;
  /**
   * Closes its routes and ends every question open to it, `released`. `false` when it was
   * released already.
   */
  release(reason?: string): Promise<boolean>;
  /**
   * Has `agent` answer the messages a wait has taken from this participant, one thread and one turn
   * at a time, the one waiting longest first. `turn` makes the turn's spec from the messages as
   * text; awf gives it its result, an answer or null for none needed, posts it and settles those
   * messages. One that fails is tried again after 1 minute, 10 minutes, 1 hour and 4 hours, or as
   * soon as someone writes in its thread; the fifth failure posts that it couldn't be answered.
   * Needs `answers: true` on `connect`.
   */
  answerWith(
    agent: CallerRef,
    turn: (messages: string) => AgentRunTextSpec,
  ): Promise<AnswerOutcome>;
  /**
   * Posts `text` where the message was written and settles it; `false` when it was settled already.
   * Throws for a message acknowledged before the run first connected with `answers`.
   */
  answer(message: { id: EventId }, text: string): Promise<boolean>;
  /**
   * When the next retry still to wake the loop is due, for a select:
   * `chat: wf.at(() => engineer.retryAt())`.
   */
  retryAt(): Date | null;
}

export interface ParticipantDirectory {
  /**
   * Connects a participant outside the run, such as a coordinator, read with `awf inbox` and
   * answered with `awf reply` and `awf send`. Its messages go to the agents it has routes with;
   * to the run's code only when the workflow declares `{key}:reply: ParticipantReply` in
   * `events`, each sent by `awf emit {ref} {key}:reply '{"text":…}' --event-id {message id}`. It
   * waits for no one. A reserved key, or one any agent or participant holds anywhere in the run,
   * rejects. It stays connected until released, or until the workflow has returned and no
   * question to it is open.
   */
  connect(spec: ParticipantSpec): Promise<ParticipantRef>;
}
