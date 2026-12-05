import type { Shape } from "../../contract/shape.ts";
import type { AlObject } from "./objects.ts";
import { field, identifierOf, lineOf, type Node, walk } from "./parse.ts";

/** What a table field's AL type is in a JSON body, or `undefined` for a type JSON has no plain form of. */
const JSON_TYPES: Record<string, string | undefined> = {
  integer: "integer",
  biginteger: "integer",
  decimal: "number",
  boolean: "boolean",
  code: "string",
  text: "string",
  date: "string",
  datetime: "string",
  time: "string",
  duration: "string",
  guid: "string",
  option: "string",
  enum: "string",
};

/** The JSON type of a table field, by the keyword its type starts with (`Code[20]` is `string`). */
function jsonType(spec: Node | undefined): string | undefined {
  const text = spec?.text.trim().toLowerCase() ?? "";
  const word = /^[a-z]+/.exec(text)?.[0];
  return word === undefined ? undefined : JSON_TYPES[word];
}

/** The fields a table or table extension declares, by name in lower case, with their JSON types. */
export function tableFields(object: AlObject): Map<string, string | undefined> {
  const fields = new Map<string, string | undefined>();
  for (const node of walk(object.body)) {
    if (node.type !== "field_declaration") continue;
    const name = identifierOf(field(node, "name"));
    if (name !== undefined) fields.set(name.toLowerCase(), jsonType(field(node, "type")));
  }
  return fields;
}

/** A field of an API page: the name it has in the body, and the table field it shows, when that is plain. */
export type PageField = { name: string; source?: string; line: number; part: boolean };

/** The fields of an API page's layout, in order; a `part` is a list of another page's entities. */
export function pageFields(object: AlObject): PageField[] {
  const found: PageField[] = [];
  for (const node of walk(object.body)) {
    if (node.type !== "page_field" && node.type !== "part_section") continue;
    const name = identifierOf(field(node, "name"));
    if (name === undefined) continue;
    const entry: PageField = { name, line: lineOf(node), part: node.type === "part_section" };
    const source = field(node, "source");
    // `Rec.Field` and a bare `Field` name a field of the source table; any other expression doesn't.
    if (!entry.part && source?.type === "member_expression" && source.text.toLowerCase().startsWith("rec.")) {
      const member = identifierOf(field(source, "member"));
      if (member !== undefined) entry.source = member;
    } else if (!entry.part && (source?.type === "identifier" || source?.type === "quoted_identifier")) {
      const bare = identifierOf(source);
      if (bare !== undefined) entry.source = bare;
    }
    found.push(entry);
  }
  return found;
}

/** The types of the system fields every table has. */
const SYSTEM_FIELDS: Record<string, string> = {
  systemid: "string",
  systemcreatedat: "string",
  systemcreatedby: "string",
  systemmodifiedat: "string",
  systemmodifiedby: "string",
};

/**
 * The body of one entity of an API page: each field of the layout as the OData service names it, typed from the
 * source table. A field whose source isn't a plain table field is there, of no known type. `etag` is the annotation
 * every entity carries. An answer always has every field; a body sent in needs none.
 */
export function entityShape(
  fields: PageField[],
  table: Map<string, string | undefined> | undefined,
  options: { required: boolean },
): Shape {
  const properties: Record<string, Shape> = { "@odata.etag": { type: "string" } };
  for (const entry of fields) {
    const known =
      entry.source === undefined
        ? undefined
        : (table?.get(entry.source.toLowerCase()) ?? SYSTEM_FIELDS[entry.source.toLowerCase()]);
    properties[entry.name] = entry.part ? { type: "array" } : known === undefined ? {} : { type: known };
  }
  const required = options.required ? fields.map((entry) => entry.name) : [];
  return { type: "object", properties, required };
}
