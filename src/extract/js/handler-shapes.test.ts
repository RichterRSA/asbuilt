import { describe, expect, it } from "vitest";
import { type Flavor, type HandlerShapes, handlerShapes } from "./handler-shapes.ts";
import { type Node, walk } from "./parse.ts";
import { scopeLoader } from "./scope.ts";

/** The shapes of the first handler (the first function in the file that has a parameter) of a file, or of a set. */
async function shapes(code: string, flavor: Flavor, more: Record<string, string> = {}): Promise<HandlerShapes> {
  const files: Record<string, string> = { "a.ts": code, ...more };
  const input = { root: "/r", files: Object.keys(files), read: async (file: string) => files[file] ?? "" };
  const scope = await scopeLoader(input, [])("a.ts");
  if (scope === undefined) throw new Error("no scope");
  let handler: Node | undefined;
  walk(scope.parsed.result.program, (node) => {
    const fn = ["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"].includes(node.type);
    if (handler === undefined && fn && Array.isArray(node.params) && node.params.length > 0) handler = node;
  });
  if (handler === undefined) throw new Error("no handler");
  return handlerShapes(handler, flavor, scope);
}

const ZOD = `import { z } from "zod";
const Body = z.object({ sku: z.string(), qty: z.number().int(), note: z.string().optional(), tags: z.array(z.string()) });
`;

describe("handler shapes: request", () => {
  it("reads a Zod schema a body is parsed with", async () => {
    const found = await shapes(
      `${ZOD}app.post("/o", async (req, res) => { const b = Body.parse(req.body); res.json({}); });`,
      "express",
    );
    expect(found.request).toEqual({
      type: "object",
      properties: {
        sku: { type: "string" },
        qty: { type: "integer" },
        note: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["sku", "qty", "tags"],
    });
    expect(found.unread).toEqual([]);
  });

  it("reads a cast to a type of the file, an interface with extends, and an imported type", async () => {
    const code = `import type { Base } from "./types";
interface Order extends Base { sku: string; qty?: number; items: { id: string }[] }
app.post("/o", (req, res) => { const o = req.body as Order; res.send(o); });`;
    const found = await shapes(code, "express", { "types.ts": "export interface Base { id: string }" });
    expect(found.request).toEqual({
      type: "object",
      properties: {
        id: { type: "string" },
        sku: { type: "string" },
        qty: { type: "number" },
        items: { type: "array", items: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
      },
      required: ["id", "sku", "items"],
    });
  });

  it("reports a type it can't find as unread", async () => {
    const found = await shapes(
      `import type { Thing } from "some-lib";\napp.post("/o", (req, res) => { const t = req.body as Thing; });`,
      "express",
    );
    expect(found.request).toBeUndefined();
    expect(found.unread).toEqual(["request"]);
  });

  it("infers the fields a handler reads when nothing types the body, and opens the shape when the body is passed on", async () => {
    const reads = await shapes(
      `app.post("/o", (req, res) => { const { sku, qty = 1 } = req.body; log(req.body.note); });`,
      "express",
    );
    expect(reads.request).toEqual({
      type: "object",
      properties: { sku: {}, qty: {}, note: {} },
      required: [],
    });
    const whole = await shapes(`app.post("/o", (req, res) => { save(req.body); const x = req.body.id; });`, "express");
    expect(whole.request).toEqual({ type: "object", properties: { id: {} }, required: [], additionalProperties: true });
    const nothing = await shapes(`app.post("/o", (req, res) => { res.json(1); });`, "express");
    expect(nothing.request).toBeUndefined();
  });

  it("reads the body of a fetch handler from request.json()", async () => {
    const found = await shapes(
      `export async function POST(request: Request) { const { containerNo } = await request.json(); return Response.json({ ok: true }); }`,
      "fetch",
    );
    expect(found.request).toEqual({ type: "object", properties: { containerNo: {} }, required: [] });
    expect(found.response).toEqual({ type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] });
  });
});

describe("handler shapes: response", () => {
  it("reads an object literal sent, ignoring error answers, and merges several", async () => {
    const code = `app.get("/o", (req, res) => {
  if (!req.query.id) return res.status(400).json({ error: "no" });
  if (a) return res.json({ id: "x", total: 1, extra: true });
  res.status(200).json({ id: "y", total: 2 });
});`;
    const found = await shapes(code, "express");
    expect(found.response).toEqual({
      type: "object",
      properties: { id: { type: "string" }, total: { type: "number" }, extra: { type: "boolean" } },
      required: ["id", "total"],
    });
  });

  it("names a const the handler declared, and an array of literals", async () => {
    const found = await shapes(
      `app.get("/o", (req, res) => { const body = { items: [{ id: 1 }, { id: 2 }], at: new Date().toISOString() }; res.json(body); });`,
      "express",
    );
    expect(found.response).toEqual({
      type: "object",
      properties: {
        items: { type: "array", items: { type: "object", properties: { id: { type: "number" } }, required: ["id"] } },
        at: {},
      },
      required: ["items", "at"],
    });
  });

  it("reports an answer it can't read as unread", async () => {
    const found = await shapes(
      `app.get("/o", async (req, res) => { res.json(await load(req.params.id)); });`,
      "express",
    );
    expect(found.response).toBeUndefined();
    expect(found.unread).toEqual(["response"]);
  });

  it("reads a Fastify handler's return value and reply.code().send()", async () => {
    const returned = await shapes(`app.get("/o", async (request, reply) => { return { ok: true }; });`, "fastify");
    expect(returned.response?.properties).toEqual({ ok: { type: "boolean" } });
    const sent = await shapes(
      `app.post("/o", async (request, reply) => { reply.code(201).send({ id: "a" }); });`,
      "fastify",
    );
    expect(sent.response?.properties).toEqual({ id: { type: "string" } });
  });

  it("reads an Azure handler's jsonBody, and a Next handler's NextResponse.json", async () => {
    const azure = await shapes(
      `app.http("x", { handler: async (request, context) => { return { status: 200, jsonBody: { value: [1] } }; } });`,
      "azure",
    );
    expect(azure.response?.properties).toEqual({ value: { type: "array", items: { type: "number" } } });
    const next = await shapes(
      `export async function GET(request) { return NextResponse.json({ a: 1 }, { status: 201 }); }`,
      "fetch",
    );
    expect(next.response?.properties).toEqual({ a: { type: "number" } });
    const created = await shapes(
      `export async function GET(request) { return new Response(JSON.stringify({ a: "x" }), { status: 200 }); }`,
      "fetch",
    );
    expect(created.response?.properties).toEqual({ a: { type: "string" } });
  });

  it("takes the type argument of an Express Response<T>", async () => {
    const found = await shapes(
      `interface Out { id: string }\napp.get("/o", (req: Request, res: Response<Out>) => { res.json(load()); });`,
      "express",
    );
    expect(found.response?.properties).toEqual({ id: { type: "string" } });
  });
});
