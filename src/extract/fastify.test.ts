import { describe, expect, it } from "vitest";
import type { ExtractInput } from "./extractor.ts";
import { designPath, fastify } from "./fastify.ts";

function memory(files: Record<string, string>): ExtractInput {
  return { root: "/repo", files: Object.keys(files).sort(), read: async (file) => files[file] ?? "" };
}

const PKG = JSON.stringify({ dependencies: { fastify: "5.0.0" } });

async function routes(code: string, files: Record<string, string> = {}) {
  const { facts } = await fastify.extract(memory({ "api/package.json": PKG, "api/src/a.ts": code, ...files }));
  return facts.map((fact) =>
    fact.fact === "route"
      ? `${fact.method} ${fact.path}${fact.handler ? ` ${fact.handler}` : ""} @${fact.at.line}`
      : "",
  );
}

describe("fastify", () => {
  it("reads routes through any instance, with the handler in the call", async () => {
    const code = [
      'server.get("/healthz", async () => ({ ok: true }));',
      "export function routes(f: Server) { f.post<{ Body: B }>('/orders/:id', { schema }, async function create() {}); }",
      'app.route({ method: ["GET", "HEAD"], url: "/files/*", handler: serve });',
      'app.all("*", (req, reply) => reply.send());',
      'f.get("/worker/ws", { websocket: true, handler: link });',
    ].join("\n");
    expect(await routes(code)).toEqual([
      "GET /healthz @1",
      "POST /orders/{id} create @2",
      "GET /files/{...} serve @3",
      "HEAD /files/{...} serve @3",
      "ANY /{...} @4",
      "GET /worker/ws link @5",
    ]);
  });

  it("ignores calls that only look like routes", async () => {
    const code = [
      'cache.get("/healthz");',
      'client.post("/orders", body);',
      'headers.get("content-type", () => 1);',
      "f.get(path, async () => 1);",
    ].join("\n");
    expect(await routes(code)).toEqual([]);
  });

  it("covers only packages that depend on fastify", async () => {
    const result = await fastify.extract(
      memory({ "api/package.json": PKG, "web/package.json": "{}", "web/a.ts": 'f.get("/x", () => 1);' }),
    );
    expect(result).toEqual({ facts: [], covers: [{ kind: "route", root: "api/" }] });
  });

  it("writes paths the design's way", () => {
    expect(designPath("/a/:id/b/:rest(^\\d+)")).toBe("/a/{id}/b/{rest}");
    expect(designPath("*")).toBe("/{...}");
    expect(designPath("/")).toBe("/");
  });
});

describe("fastify: shapes", () => {
  async function shaped(code: string, files: Record<string, string> = {}) {
    const { facts } = await fastify.extract(memory({ "api/package.json": PKG, "api/src/a.ts": code, ...files }));
    return facts;
  }
  const route = (facts: Awaited<ReturnType<typeof shaped>>) => {
    const found = facts.find((fact) => fact.fact === "route");
    if (found?.fact !== "route") throw new Error("no route");
    return found;
  };

  it("reads the Zod schema a handler parses its body with, and the object it answers with", async () => {
    const code = `import { z } from "zod";
import { Order } from "./schemas";
app.post("/orders", async (request, reply) => {
  const order = Order.parse(request.body);
  reply.code(201).send({ id: "x", sku: order.sku });
});`;
    const found = route(
      await shaped(code, {
        "api/src/schemas.ts": `import { z } from "zod";\nexport const Order = z.object({ sku: z.string(), qty: z.number().int().optional() });`,
      }),
    );
    expect(found.request).toEqual({
      type: "object",
      properties: { sku: { type: "string" }, qty: { type: "integer" } },
      required: ["sku"],
    });
    expect(found.response).toEqual({
      type: "object",
      properties: { id: { type: "string" }, sku: {} },
      required: ["id", "sku"],
    });
  });

  it("takes Body and Reply from the type arguments, and a schema option over them", async () => {
    const generic = route(
      await shaped(
        `interface B { a: string }\ninterface R { ok: boolean }\napp.post<{ Body: B; Reply: R }>("/x", async (req, reply) => reply.send(load()));`,
      ),
    );
    expect(generic.request?.properties).toEqual({ a: { type: "string" } });
    expect(generic.response?.properties).toEqual({ ok: { type: "boolean" } });
    const option = route(
      await shaped(
        `app.post("/x", { schema: { body: { type: "object", properties: { n: { type: "number" } }, required: ["n"] }, response: { 200: { type: "object", properties: { id: { type: "string" } } } } } }, async (req, reply) => reply.send(load()));`,
      ),
    );
    expect(option.request).toEqual({ type: "object", properties: { n: { type: "number" } }, required: ["n"] });
    expect(option.response?.properties).toEqual({ id: { type: "string" } });
  });

  it("follows a handler named in the call to its function, and reports what it can't read as unread", async () => {
    const code = `async function create(request, reply) { const b = request.body as Mystery; reply.send(await save(b)); }
app.post("/x", { handler: create });`;
    const facts = await shaped(`import type { Mystery } from "lib";\n${code}`);
    expect(route(facts).request).toBeUndefined();
    expect(facts.filter((fact) => fact.fact === "unread").map((fact) => fact.fact === "unread" && fact.detail)).toEqual(
      ["request of POST /x", "response of POST /x"],
    );
  });
});
