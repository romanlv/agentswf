import type { ClaimedAttempt, RunView, StageLine } from "@agentswf/contract/records";

/**
 * What an attempt may reuse of the run's stages, as it enters them: the engine's rule over
 * `readRun`'s view. A stage stands for its latest line, unless a redo outdated it; the plan
 * decides from that line whether it is reused, which it is only when that line succeeded: a
 * continue reuses `settled` only when it is also `last`. One per attempt, told of each line it
 * writes.
 *
 * A redo is the stage an attempt started at, which its line says with `redo`: the one
 * `--from-stage` named, or a plain run's first stage not reused. In that attempt and every later
 * one, whatever they redo themselves, a stage entered after it whose line an earlier attempt wrote
 * runs again: it was made against the stage before. One never entered after it keeps its reuse.
 */
export class StageReuse {
  /** Each stage's latest line, this attempt's included. */
  readonly #last: Map<string, StageLine>;
  /** The latest attempt to redo each stage. */
  readonly #redos = new Map<string, number>();
  /** The latest attempt to redo a stage this one has entered: a line older than it is outdated. */
  #redone = 0;
  readonly #entered = new Set<string>();

  constructor(
    view: Pick<RunView, "stages">,
    private readonly attempt: number,
  ) {
    this.#last = new Map(Object.entries(view.stages).map(([name, { last }]) => [name, last]));
    for (const [name, { history }] of Object.entries(view.stages)) {
      const redo = history.findLast((line) => line.redo);
      if (redo) this.#redos.set(name, redo.attempt);
    }
  }

  /**
   * Enters `name`: the line it stands for now, of any outcome, or undefined when it has none or a
   * redo outdated it. A stage entered already in this attempt keeps the line it had: one stage, one
   * value.
   */
  enter(name: string): StageLine | undefined {
    const line = this.#last.get(name);
    const outdated = line !== undefined && line.attempt < this.#redone && !this.#entered.has(name);
    this.#entered.add(name);
    this.#redone = Math.max(this.#redone, this.#redos.get(name) ?? 0);
    return outdated ? undefined : line;
  }

  /** This attempt starts at `name`, entered now: a later stage with an older line runs again. */
  redoFrom(name: string): void {
    this.#redos.set(name, this.attempt);
    this.#redone = this.attempt;
  }

  /** A line this attempt wrote, which the stages it enters from now on see. */
  wrote(line: StageLine): void {
    this.#last.set(line.name, line);
  }
}

/**
 * Each stage's latest line, in the order they started, attempt then file order breaking a tie:
 * what `--from-stage` chooses from, and what a stage not reached names.
 */
export function recordedStages(view: Pick<RunView, "stages">): StageLine[] {
  return Object.values(view.stages)
    .map(({ last }) => last)
    .sort((a, b) => a.started.localeCompare(b.started) || a.attempt - b.attempt);
}

/**
 * The stages a continue may still come to, in the order they started: each recorded stage but
 * those the last redo left behind, such as a stage the code no longer has. The redo's attempt ran
 * every stage it entered after its start point again, so a stage whose latest line is older than
 * that attempt, and which started after the redo's stage in the attempt that wrote it, was never
 * entered there. Where that attempt reused the redo's stage, and so wrote it no line, the redo
 * stage's latest line from before it stands in: what that attempt ran came after the stage it
 * reused. A stage before the redo's stage was reused, and is kept; so is one whose order can't be
 * told, and a removed stage that came before it. A stage first run before the redo's stage, in an
 * attempt that reused the redo's stage, is taken for one after it, and left out.
 */
export function upcomingStages(view: Pick<RunView, "stages" | "redo">): StageLine[] {
  const { redo } = view;
  return recordedStages(view).filter((line) => {
    if (redo === undefined || line.attempt >= redo.attempt) return true;
    const history = view.stages[redo.stage]?.history ?? [];
    const start =
      history.find((earlier) => earlier.attempt === line.attempt) ??
      history.findLast((earlier) => earlier.attempt < line.attempt);
    return start === undefined || Date.parse(line.started) <= Date.parse(start.started);
  });
}

/**
 * The `--from-stage` a continue goes on with when the attempt before it was one that crashed inside
 * its start stage: it has no ending, named a `--from-stage`, and wrote no line for that stage. That
 * redo isn't in the lines, so without it the old lines would stand. Undefined otherwise. The caller
 * has already found the attempt's process gone.
 */
export function crashedRedo(
  attempts: readonly Pick<ClaimedAttempt, "attempt" | "ended" | "flags">[],
  view: Pick<RunView, "stages">,
): string | undefined {
  const last = attempts.at(-1);
  const stage = last?.flags.fromStage;
  if (!last || last.ended !== undefined || stage === undefined) return undefined;
  const wrote = view.stages[stage]?.history.some((line) => line.attempt === last.attempt);
  return wrote ? undefined : stage;
}
