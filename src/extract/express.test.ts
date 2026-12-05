import { describe, expect, it } from "vitest";
import { express } from "./express.ts";
import type { ExtractInput } from "./extractor.ts";

function memory(files: Record<string, string>): ExtractInput {
  return { root: "/repo", files: Object.keys(files).sort(), read: async (file) => files[file] ?? "" };
}

const PKG = JSON.stringify({ dependencies: { express: "5.1.0" } });

async function run(files: Record<string, string>) {
  return express.extract(memory({ "api/package.json": PKG, ...files }));
}

async function routes(files: Record<string, string>): Promise<string[]> {
  const { facts } = await run(files);
  return facts.map((fact) =>
    fact.fact === "route"
      ? `${fact.method} ${fact.path}${fact.handler ? ` ${fact.handler}` : ""} ${fact.at.file}:${fact.at.line}`
      : "",
  );
}

describe("express", () => {
  it("reads routes on an app, with handlers named through their wrappers", async () => {
    const code = [
      'import express from "express";',
      "const app = express();",
      'app.get("/healthz", (req, res) => res.send("ok"));',
      'app.post("/rest/user/login", login());',
      'app.get("/rest/user/whoami", utils.asyncHandler(retrieveLoggedInUser()));',
      'app.put("/orders/:id", security.isAuthorized(), orders.update);',
      'app.delete(["/a/:id", "/b/:id"], async function remove(req, res) {});',
      'app.all("/*splat", fallback);',
      'app.route("/books").get(listBooks).post(createBook);',
    ].join("\n");
    expect(await routes({ "api/server.ts": code })).toEqual([
      "GET /healthz api/server.ts:3",
      "POST /rest/user/login login api/server.ts:4",
      "GET /rest/user/whoami retrieveLoggedInUser api/server.ts:5",
      "PUT /orders/{id} orders.update api/server.ts:6",
      "DELETE /a/{id} remove api/server.ts:7",
      "DELETE /b/{id} remove api/server.ts:7",
      "ANY /{...} fallback api/server.ts:8",
      "GET /books listBooks api/server.ts:9",
      "POST /books createBook api/server.ts:9",
    ]);
  });

  it("ignores calls that only look like routes", async () => {
    const code = [
      "const app = express();",
      'app.get("env");',
      'client.post("/orders", body);',
      'cache.get("/healthz", () => 1);',
      'app.use("/assets", serveStatic("public"));',
      "app.get(path, handler);",
    ].join("\n");
    expect(await routes({ "api/server.js": code })).toEqual([]);
  });

  it("follows mounts across files, through require, import, exports and an index", async () => {
    const files = {
      "api/server.js": [
        'const express = require("express");',
        'const routes = require("./routes");',
        'import { router as books } from "./routes/books.js";',
        "const app = express();",
        'app.use("/api/convos", auth, routes.convos);',
        'app.use("/api/user", routes.user);',
        'app.use("/api/books", books);',
        'app.use("/api/agents", require("./routes/agents"));',
      ].join("\n"),
      "api/routes/index.js": 'module.exports = { convos: require("./convos"), user: require("./user") };',
      "api/routes/convos.js": [
        'const router = require("express").Router();',
        'router.get("/", list);',
        'router.delete("/:id", remove);',
        "module.exports = router;",
      ].join("\n"),
      "api/routes/user.js": [
        "const { Router } = require('express');",
        "const settings = require('./settings');",
        "const router = Router();",
        "router.use('/settings', settings);",
        "module.exports = router;",
      ].join("\n"),
      "api/routes/settings.js": "const router = express.Router();\nrouter.patch('/', save);\nexport default router;",
      "api/routes/books.ts": "export const router = Router();\nrouter.get('/:id', getBook);",
      "api/routes/agents/index.js": [
        "const router = express.Router();",
        "const { v1 } = require('./v1');",
        "router.use(v1);",
        "module.exports = router;",
      ].join("\n"),
      "api/routes/agents/v1.js": [
        "const router = express.Router();",
        "const avatar = express.Router();",
        "router.post('/', create);",
        "avatar.post('/:id/avatar', upload);",
        "module.exports = { v1: router, avatar };",
      ].join("\n"),
    };
    const { facts, warnings } = await run(files);
    expect(facts.map((fact) => (fact.fact === "route" ? `${fact.method} ${fact.path}` : ""))).toEqual([
      "POST /api/agents",
      "POST /{id}/avatar",
      "GET /api/books/{id}",
      "GET /api/convos",
      "DELETE /api/convos/{id}",
      "PATCH /api/user/settings",
    ]);
    expect(warnings).toEqual([
      "express: 1 file makes a router mounted nowhere asbuilt can follow, so their routes are at the paths written: " +
        "api/routes/agents/v1.js.",
    ]);
  });

  it("follows a path alias and a function that returns a router", async () => {
    const files = {
      "api/jsconfig.json":
        '{\n  // aliases\n  "compilerOptions": { "baseUrl": "./", "paths": { "~/*": ["./*"], }, },\n}',
      "api/server.js": [
        "const app = express();",
        "const routes = require('~/routes');",
        "app.use('/api/files', await routes.files.initialize());",
      ].join("\n"),
      "api/routes/index.js": "module.exports = { files: require('~/routes/files') };",
      "api/routes/files.js": [
        "const initialize = async () => {",
        "  const router = express.Router();",
        "  router.post('/images', upload);",
        "  return router;",
        "};",
        "module.exports = { initialize };",
      ].join("\n"),
    };
    expect(await routes(files)).toEqual(["POST /api/files/images upload api/routes/files.js:3"]);
  });

  it("gives a router mounted twice both paths", async () => {
    const files = {
      "api/app.ts": [
        "import health from './health';",
        "const app = express();",
        "app.use(['/v1', '/v2'], health);",
      ].join("\n"),
      "api/health.ts": "const router = Router();\nrouter.get('/health', check);\nexport default router;",
    };
    expect(await routes(files)).toEqual([
      "GET /v1/health check api/health.ts:2",
      "GET /v2/health check api/health.ts:2",
    ]);
  });

  it("doesn't let a test's mount give a router a path", async () => {
    const files = {
      "api/app.js": "const app = express();\napp.use('/api/notes', require('./notes'));",
      "api/notes.js": "const router = express.Router();\nrouter.get('/', list);\nmodule.exports = router;",
      "api/notes.test.js": "const app = express();\napp.use('/', require('./notes'));",
    };
    expect(await routes(files)).toEqual(["GET /api/notes list api/notes.js:2"]);
  });

  it("stops at a cycle of mounts, reading it from where it closes", async () => {
    const files = {
      "api/a.js":
        "const router = Router();\nrouter.use('/b', require('./b'));\nrouter.get('/x', x);\nmodule.exports = router;",
      "api/b.js": "const router = Router();\nrouter.use('/a', require('./a'));\nmodule.exports = router;",
    };
    const { facts } = await run(files);
    expect(facts.map((fact) => (fact.fact === "route" ? fact.path : ""))).toEqual(["/a/x"]);
  });

  it("covers only packages that depend on express", async () => {
    const result = await express.extract(
      memory({ "api/package.json": PKG, "web/package.json": "{}", "web/a.ts": 'app.get("/x", x);' }),
    );
    expect(result).toEqual({ facts: [], covers: [{ kind: "route", root: "api/" }] });
  });
});

describe("express: shapes", () => {
  it("reads the shapes of handlers written in place, named, or wrapped, across files", async () => {
    const { facts } = await run({
      "api/src/app.ts": [
        'import express from "express";',
        'import { create } from "./orders";',
        'import { Order } from "./schemas";',
        "const app = express();",
        'app.post("/orders", create);',
        'app.get("/orders/:id", wrap(async (req, res) => { res.json({ id: req.params.id, total: 3 }); }));',
        'app.put("/orders/:id", (req, res) => { const o = Order.parse(req.body); res.status(200).json({ ok: true }); });',
        'app.delete("/orders/:id", (req, res) => { res.sendStatus(204); });',
      ].join("\n"),
      "api/src/orders.ts":
        "export function create(req, res) { const { sku } = req.body; res.status(201).json({ id: 'x', sku }); }",
      "api/src/schemas.ts": 'import { z } from "zod";\nexport const Order = z.object({ sku: z.string() });',
    });
    const shaped = Object.fromEntries(
      facts.flatMap((fact) =>
        fact.fact === "route"
          ? [[`${fact.method} ${fact.path}`, { request: fact.request, response: fact.response }]]
          : [],
      ),
    );
    expect(shaped["POST /orders"]).toEqual({
      request: { type: "object", properties: { sku: {} }, required: [] },
      response: { type: "object", properties: { id: { type: "string" }, sku: {} }, required: ["id", "sku"] },
    });
    expect(shaped["GET /orders/{id}"]?.response?.properties).toEqual({ id: {}, total: { type: "number" } });
    expect(shaped["PUT /orders/{id}"]).toEqual({
      request: { type: "object", properties: { sku: { type: "string" } }, required: ["sku"] },
      response: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
    });
    expect(shaped["DELETE /orders/{id}"]).toEqual({ request: undefined, response: undefined });
  });

  it("reports an answer built elsewhere as unread, with its line, and no shape", async () => {
    const { facts } = await run({
      "api/src/app.ts":
        'import express from "express";\nconst app = express();\napp.get("/a", async (req, res) => res.json(await load()));',
    });
    const unread = facts.filter((fact) => fact.fact === "unread");
    expect(unread).toMatchObject([{ kind: "shape", detail: "response of GET /a", at: { line: 3 } }]);
    expect(facts.find((fact) => fact.fact === "route" && fact.response !== undefined)).toBeUndefined();
  });
});
