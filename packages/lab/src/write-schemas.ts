// bun packages/lab/src/write-schemas.ts — regenerates schema/*.schema.json from the formats.
import { join } from "node:path";
import { LAB_SCHEMA_FILES, renderLabSchemaFile } from "./format/schema-files";

const SCHEMA_DIR = join(import.meta.dir, "..", "schema");

for (const name of Object.keys(LAB_SCHEMA_FILES) as (keyof typeof LAB_SCHEMA_FILES)[]) {
  await Bun.write(join(SCHEMA_DIR, name), renderLabSchemaFile(name));
  console.log(`wrote schema/${name}`);
}
