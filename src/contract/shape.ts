import { z } from "zod";
import type { Fields, FieldType } from "../design/schema.ts";

/**
 * Shapes: the fields of a JSON body, as the JSON Schema subset of spec/facts.md#shapes. A design's contract is
 * converted to the same subset, so a designed shape and a shape read from code are compared alike.
 */
export type Shape = {
  type?: string | string[] | undefined;
  properties?: Record<string, Shape> | undefined;
  required?: string[] | undefined;
  items?: Shape | undefined;
  additionalProperties?: boolean | undefined;
};

const ShapeSchema: z.ZodType<Shape> = z.object({
  type: z.union([z.string(), z.array(z.string())]).optional(),
  properties: z
    .record(
      z.string(),
      z.lazy(() => ShapeSchema),
    )
    .optional(),
  required: z.array(z.string()).optional(),
  items: z.lazy(() => ShapeSchema).optional(),
  additionalProperties: z.boolean().optional(),
});

/** A value an extractor wrote, as a shape: what isn't one of the subset's keywords is dropped; undefined if it isn't an object. */
export function parseShape(value: unknown): Shape | undefined {
  const parsed = ShapeSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** A field of a shape, by path: `value[].containerNo` is `containerNo` in the items of `value`. */
export type Slot = {
  type: FieldType;
  /** Always there: the field and each field above it is required. */
  required: boolean;
  /** Its inside isn't stated, so nothing under it is compared. */
  open: boolean;
};

function isFieldType(type: string): type is FieldType {
  return ["string", "number", "integer", "boolean", "object", "array"].includes(type);
}

/** A design's fields as a shape. */
export function fieldsShape(fields: Fields): Shape {
  const properties: Record<string, Shape> = {};
  const required: string[] = [];
  for (const [key, value] of Object.entries(fields)) {
    const optional = key.endsWith("?") && key.length > 1;
    const name = optional ? key.slice(0, -1) : key;
    if (!optional) required.push(name);
    properties[name] = valueShape(value);
  }
  return { type: "object", properties, required };
}

function valueShape(value: string | Fields | [Fields]): Shape {
  if (typeof value === "string") {
    if (value.endsWith("[]")) return { type: "array", items: typeShape(value.slice(0, -2)) };
    return typeShape(value);
  }
  if (Array.isArray(value)) return { type: "array", items: fieldsShape(value[0]) };
  return fieldsShape(value);
}

function typeShape(type: string): Shape {
  if (type === "any") return {};
  if (type === "object") return { type: "object", additionalProperties: true };
  return { type };
}

/** The type a shape says, `any` when it says none, says several, or says one this subset doesn't know. */
function typeOf(shape: Shape): FieldType {
  const types = (Array.isArray(shape.type) ? shape.type : shape.type === undefined ? [] : [shape.type]).filter(
    (type) => type !== "null",
  );
  const [only] = types;
  return types.length === 1 && only !== undefined && isFieldType(only) ? only : "any";
}

function nullable(shape: Shape): boolean {
  return Array.isArray(shape.type) && shape.type.includes("null");
}

/** Every field of a shape by path, from a value an extractor wrote: anything that isn't a shape is nothing. */
export function flatten(shape: unknown): Map<string, Slot> {
  const slots = new Map<string, Slot>();
  const parsed = parseShape(shape);
  if (parsed !== undefined) walk(parsed, "", true, slots);
  return slots;
}

function walk(shape: Shape, path: string, required: boolean, slots: Map<string, Slot>): void {
  const type = typeOf(shape);
  const properties = shape.properties;
  const open =
    type === "any" ||
    (type === "object" && (properties === undefined || shape.additionalProperties === true)) ||
    (type === "array" && shape.items === undefined);
  if (path !== "") slots.set(path, { type, required, open });
  if (type === "object" && properties !== undefined) {
    const always = Array.isArray(shape.required) ? shape.required : [];
    for (const [name, inner] of Object.entries(properties)) {
      const here = path === "" ? name : `${path}.${name}`;
      walk(inner, here, required && always.includes(name) && !nullable(inner), slots);
    }
  }
  if (type === "array" && shape.items !== undefined) walk(shape.items, `${path}[]`, required, slots);
}

/** Whether the shape has anything to compare: a field, or a type that isn't open. */
export function hasFields(shape: unknown): boolean {
  return flatten(shape).size > 0;
}

export type Mismatch = {
  kind: "missing" | "unread" | "type";
  path: string;
  /** For `type`: what the sender has, and what the reader has. */
  sender?: FieldType;
  reader?: FieldType;
};

function isInside(path: string, above: string): boolean {
  return path.startsWith(`${above}.`) || path.startsWith(`${above}[`);
}

/** Whether the path is below a field of the shape whose inside is open. */
function belowOpen(slots: Map<string, Slot>, path: string): boolean {
  for (let end = path.length - 1; end > 0; end--) {
    const c = path[end];
    if (c !== "." && c !== "[") continue;
    const above = path.slice(0, end);
    if (slots.get(above)?.open === true) return true;
  }
  return false;
}

function typesAgree(a: FieldType, b: FieldType): boolean {
  if (a === "any" || b === "any" || a === b) return true;
  return (a === "integer" && b === "number") || (a === "number" && b === "integer");
}

/**
 * What a reader's shape can't take from a sender's. `needs`: which of the reader's fields must be there: all the ones
 * it lists (a caller's `read`), or the required ones (a design's or a handler's `request`). `unread` says whether a
 * field only the sender has is a mismatch (a request's body is; an answer says more than any reader uses).
 */
export function compareShapes(
  sender: unknown,
  reader: unknown,
  options: { needs: "all" | "required"; unread: boolean },
): Mismatch[] {
  const sent = flatten(sender);
  const read = flatten(reader);
  const result: Mismatch[] = [];
  // A field that is missing takes its inside with it: only the topmost is reported.
  const gone = (path: string) => result.some((m) => m.kind !== "type" && isInside(path, m.path));
  for (const [path, want] of read) {
    const have = sent.get(path);
    if (have === undefined) {
      if (belowOpen(sent, path) || gone(path)) continue;
      if (options.needs === "all" || want.required) result.push({ kind: "missing", path });
      continue;
    }
    if (!typesAgree(have.type, want.type)) {
      result.push({ kind: "type", path, sender: have.type, reader: want.type });
    }
  }
  if (options.unread) {
    for (const path of sent.keys()) {
      if (!read.has(path) && !belowOpen(read, path) && !gone(path)) result.push({ kind: "unread", path });
    }
  }
  return result;
}

/**
 * One shape for several that are each right: an object has the fields of all, required where all have it, of the type
 * they agree on. Shapes that aren't objects must be the same, or the result says nothing of its type.
 */
export function mergeShapes(shapes: readonly Shape[]): Shape {
  const [first, ...rest] = shapes;
  if (first === undefined) return {};
  return rest.reduce(merge2, first);
}

function merge2(a: Shape, b: Shape): Shape {
  if (JSON.stringify(a) === JSON.stringify(b)) return a;
  if (typeOf(a) === "object" && typeOf(b) === "object") {
    const properties: Record<string, Shape> = {};
    const names = new Set([...Object.keys(a.properties ?? {}), ...Object.keys(b.properties ?? {})]);
    for (const name of names) {
      const left = a.properties?.[name];
      const right = b.properties?.[name];
      properties[name] = left === undefined ? (right ?? {}) : right === undefined ? left : merge2(left, right);
    }
    const required = (a.required ?? []).filter((name) => (b.required ?? []).includes(name));
    const open = a.additionalProperties === true || b.additionalProperties === true;
    return { type: "object", properties, required, ...(open ? { additionalProperties: true } : {}) };
  }
  if (typeOf(a) === "array" && typeOf(b) === "array") {
    return { type: "array", items: a.items === undefined || b.items === undefined ? {} : merge2(a.items, b.items) };
  }
  return typeOf(a) === typeOf(b) && typeOf(a) !== "any" ? { type: typeOf(a) } : {};
}

/**
 * A shape written in the design's notation, the reverse of `fieldsShape`: a field that isn't required (or may be null)
 * ends in `?`, a list is `type[]`, an object with stated fields is a map, a list of such objects is a list of one map,
 * and an inside that isn't stated is `object`, `array` or `any`. A shape that has no fields is `{}`.
 */
export function shapeFields(shape: Shape): Fields {
  const fields: Fields = {};
  const always = Array.isArray(shape.required) ? shape.required : [];
  for (const [name, inner] of Object.entries(shape.properties ?? {})) {
    const optional = !always.includes(name) || nullable(inner);
    fields[optional ? `${name}?` : name] = fieldValue(inner);
  }
  return fields;
}

function isMapShape(shape: Shape): boolean {
  return typeOf(shape) === "object" && shape.properties !== undefined && shape.additionalProperties !== true;
}

function fieldValue(shape: Shape): string | Fields | [Fields] {
  const type = typeOf(shape);
  if (isMapShape(shape)) return shapeFields(shape);
  if (type === "array" && shape.items !== undefined) {
    return isMapShape(shape.items) ? [shapeFields(shape.items)] : `${typeOf(shape.items)}[]`;
  }
  return type;
}
