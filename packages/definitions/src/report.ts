// What reading one file has found: its problems, and the names only the engine can check.
import { DefinitionError, type DefinitionProblem, noteName, type OperatorName } from "./problems";

export class Report {
  readonly #problems: DefinitionProblem[] = [];

  constructor(private readonly file: string) {}

  tell(line: number, problem: string): void {
    this.#problems.push({ file: this.file, line, problem });
  }

  askEngine(line: number, name: OperatorName): void {
    noteName({ file: this.file, line, name });
  }

  /** Ends a step that the next can't do without: past it, all that was read so far is sound. */
  throwIfWrong(): void {
    if (this.#problems.length > 0) throw new DefinitionError(this.#problems);
  }
}
