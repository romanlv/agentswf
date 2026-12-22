// A timetable as a definition's file writes it. Whether its cron and zone are ones is the engine's to say.
import { scheduleProblem } from "@agentswf/contract/workflow";
import Type from "typebox";
import type { Tell } from "./problems";
import { closed, NonEmpty } from "./schema";

export const Timetable = Type.Object(
  {
    every: Type.Optional(NonEmpty),
    cron: Type.Optional(NonEmpty),
    timezone: Type.Optional(NonEmpty),
  },
  closed,
);

/** Tells a timetable's problem at its line; true when it has none. */
export function checkTimetable(timetable: unknown, line: number, tell: Tell): boolean {
  const problem = scheduleProblem(timetable);
  if (problem) tell(line, problem);
  return problem === undefined;
}
