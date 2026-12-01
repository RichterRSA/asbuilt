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
