import { z } from "zod";
import { ServiceFile, SystemFile } from "./schema.ts";

const BASE = "https://raw.githubusercontent.com/RichterRSA/asbuilt/main/schema";

/** The published JSON Schemas, by file name in `schema/`. Generated from the Zod schemas, which are the source. */
export function jsonSchemas(): Record<string, unknown> {
  return {
    "system.schema.json": build(SystemFile, "system.schema.json", "asbuilt system.yaml"),
    "service.schema.json": build(ServiceFile, "service.schema.json", "asbuilt services/<id>.yaml"),
  };
}

function build(schema: z.ZodType, file: string, title: string): unknown {
  const json = z.toJSONSchema(schema, {
    target: "draft-2020-12",
    // Loose objects check their unknown fields in a refinement, which JSON Schema can't carry. Say the same thing
    // directly: only fields starting with `x-` may be added.
    override: (ctx) => {
      const node = ctx.jsonSchema;
      const extra = node.additionalProperties;
      const loose = typeof extra === "object" && extra !== null && Object.keys(extra).length === 0;
      if (node.type === "object" && node.properties !== undefined && loose) {
        node.patternProperties = { "^x-": {} };
        node.additionalProperties = false;
      }
    },
  });
  return { ...json, $id: `${BASE}/${file}`, title };
}
