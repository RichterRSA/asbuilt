import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { jsonSchemas } from "../src/design/json-schema.ts";

/** Writes the published JSON Schemas into `schema/`. A test fails when they are out of date. */
const dir = join(import.meta.dirname, "..", "schema");
for (const [file, schema] of Object.entries(jsonSchemas())) {
  await writeFile(join(dir, file), `${JSON.stringify(schema, null, 2)}\n`);
}
