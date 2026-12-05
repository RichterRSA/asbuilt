import { describe, expect, it } from "vitest";
import type { Fields } from "../design/schema.ts";
import { compareShapes, fieldsShape, flatten, type Shape, shapeFields } from "./shape.ts";

const obj = (properties: Record<string, Shape>, required: string[] = Object.keys(properties)): Shape => ({
  type: "object",
  properties,
  required,
});

describe("shapes", () => {
  it("flattens fields by path, with what is open and what is required", () => {
    const slots = flatten(
      obj({ value: { type: "array", items: obj({ id: { type: "string" } }, []) }, meta: { type: "object" }, any: {} }),
    );
    expect([...slots.entries()]).toEqual([
      ["value", { type: "array", required: true, open: false }],
      ["value[]", { type: "object", required: true, open: false }],
      ["value[].id", { type: "string", required: false, open: false }],
      ["meta", { type: "object", required: true, open: true }],
      ["any", { type: "any", required: true, open: true }],
    ]);
  });

  it("reads a design's fields as a shape", () => {
    const shape = fieldsShape({ a: "string", "b?": "integer[]", c: { d: "any" }, e: [{ f: "boolean" }], g: "object" });
    expect(flatten(shape).get("b")).toEqual({ type: "array", required: false, open: false });
    expect(flatten(shape).get("c.d")).toEqual({ type: "any", required: true, open: true });
    expect(flatten(shape).get("e[].f")?.type).toBe("boolean");
    expect(flatten(shape).get("g")?.open).toBe(true);
  });

  it("reports what a reader needs and the sender lacks, and a type that differs", () => {
    const sender = obj({ id: { type: "integer" }, name: { type: "string" } });
    const reader = obj({ id: { type: "string" }, kind: { type: "string" } }, []);
    expect(compareShapes(sender, reader, { needs: "all", unread: false })).toEqual([
      { kind: "type", path: "id", sender: "integer", reader: "string" },
      { kind: "missing", path: "kind" },
    ]);
    expect(compareShapes(sender, reader, { needs: "required", unread: false })).toEqual([
      { kind: "type", path: "id", sender: "integer", reader: "string" },
    ]);
  });

  it("reports a field only the sender has, once, when asked to", () => {
    const sender = obj({ id: { type: "string" }, extra: obj({ a: { type: "string" } }) });
    const reader = obj({ id: { type: "string" } });
    expect(compareShapes(sender, reader, { needs: "all", unread: true })).toEqual([{ kind: "unread", path: "extra" }]);
    expect(compareShapes(sender, reader, { needs: "all", unread: false })).toEqual([]);
  });

  it("compares nothing under a field whose inside is open, and lets integer and number agree", () => {
    const sender = obj({ meta: { type: "object" }, n: { type: "number" } });
    const reader = obj({ meta: obj({ a: { type: "string" } }), n: { type: "integer" } });
    expect(compareShapes(sender, reader, { needs: "all", unread: true })).toEqual([]);
    expect(compareShapes(reader, sender, { needs: "all", unread: true })).toEqual([]);
  });

  it("treats a nullable field as optional, and anything that isn't a shape as nothing", () => {
    const sender = obj({});
    expect(
      compareShapes(sender, obj({ a: { type: ["string", "null"] } }), { needs: "required", unread: false }),
    ).toEqual([]);
    expect(compareShapes(undefined, obj({ a: { type: "string" } }), { needs: "all", unread: true })).toEqual([
      { kind: "missing", path: "a" },
    ]);
  });
});

describe("shapeFields", () => {
  const same = (a: Shape, b: Shape) =>
    compareShapes(a, b, { needs: "all", unread: true }).length === 0 &&
    compareShapes(b, a, { needs: "all", unread: true }).length === 0;

  const shapes: Record<string, Shape> = {
    flat: obj({ id: { type: "string" }, n: { type: "integer" } }, ["id"]),
    nested: obj({
      owner: obj({ name: { type: "string" }, tags: { type: "array", items: { type: "string" } } }, ["name"]),
    }),
    objects: obj({
      value: { type: "array", items: obj({ no: { type: "string" }, slot: { type: "number" } }, ["no"]) },
    }),
    open: obj({
      meta: { type: "object" },
      list: { type: "array" },
      any: {},
      objs: { type: "array", items: { type: "object", additionalProperties: true } },
    }),
    nullable: obj({ a: { type: ["string", "null"] }, b: { type: "boolean" } }),
    empty: obj({}),
  };

  it.each(Object.entries(shapes))("writes %s so that it reads back as the same shape", (_, shape) => {
    expect(same(fieldsShape(shapeFields(shape)), shape)).toBe(true);
  });

  it("writes the design's notation", () => {
    expect(shapeFields(shapes.objects as Shape)).toEqual({ value: [{ no: "string", "slot?": "number" }] });
    expect(shapeFields(shapes.open as Shape)).toEqual({
      meta: "object",
      list: "array",
      any: "any",
      objs: "object[]",
    });
    expect(shapeFields(shapes.nullable as Shape)).toEqual({ "a?": "string", b: "boolean" });
  });

  it("is the reverse of fieldsShape for fields", () => {
    const fields: Fields = {
      id: "string",
      "note?": "string[]",
      owner: { name: "string", "age?": "integer" },
      rows: [{ no: "string", "tags?": "any[]" }],
      raw: "object",
      list: "array",
      free: "any",
      grid: "array[]",
      objs: "object[]",
      none: {},
    };
    expect(shapeFields(fieldsShape(fields))).toEqual(fields);
  });
});
