import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** What the run keeps of its case in a file, so a wake or a crash reads it again. */
export class CaseFile {
  private constructor(
    private readonly file: string,
    private closing: string | null,
  ) {}

  static async open(file: string): Promise<CaseFile> {
    const text = await readFile(file, "utf8").catch(() => undefined);
    const saved = text === undefined ? null : (JSON.parse(text) as { closing: string | null });
    return new CaseFile(file, saved?.closing ?? null);
  }

  /** Why the case is to be closed; null until someone asks. */
  get closeRequest(): string | null {
    return this.closing;
  }

  async requestClose(why: string): Promise<void> {
    this.closing = why;
    await mkdir(dirname(this.file), { recursive: true });
    await writeFile(`${this.file}.tmp`, JSON.stringify({ closing: why }));
    await rename(`${this.file}.tmp`, this.file);
  }
}
