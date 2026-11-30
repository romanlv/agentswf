import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAB_SCHEMA_FILES, type LabSchemaName, renderLabSchemaFile } from "./schema-files";

describe("case schema files", () => {
  test("match the formats; regenerate with bun packages/lab/src/write-schemas.ts", () => {
    for (const name of Object.keys(LAB_SCHEMA_FILES) as LabSchemaName[]) {
      const file = join(import.meta.dir, "../../schema", name);
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(JSON.parse(renderLabSchemaFile(name)));
    }
  });
});
