import type { RefusalCode } from "@agentswf/contract/records";

export class ScheduleRefused extends Error {
  constructor(
    message: string,
    readonly code: RefusalCode,
  ) {
    super(message);
    this.name = "ScheduleRefused";
  }
}
