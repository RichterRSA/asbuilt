import { z } from "zod";
import { OutputLine } from "../facts/fact.ts";
import { ServiceFile, SystemFile } from "./schema.ts";

const BASE = "https://raw.githubusercontent.com/RichterRSA/asbuilt/main/schema";

/** The published JSON Schemas, by file name in `schema/`. Generated from the Zod schemas, which are the source. */
export function jsonSchemas(): Record<string, unknown> {
  return {
    "system.schema.json": build(SystemFile, "system.schema.json", "asbuilt system.yaml", { onlyX: true }),
    "service.schema.json": build(ServiceFile, "service.schema.json", "asbuilt services/<id>.yaml", { onlyX: true }),
    "facts.schema.json": build(OutputLine, "facts.schema.json", "asbuilt extractor output line", { onlyX: false }),
  };
}

/**
 * `onlyX`: the design files' loose objects check their unknown fields in a refinement, which JSON Schema can't carry,
 * so say the same thing directly: only fields starting with `x-` may be added. Facts take any extra field as it is.
 */
function build(schema: z.ZodType, file: string, title: string, { onlyX }: { onlyX: boolean }): unknown {
  const json = z.toJSONSchema(schema, {
    target: "draft-2020-12",
    override: (ctx) => {
      if (!onlyX) return;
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
