import { describe, expect, it } from "vitest";
import { azureFunctions } from "./azure-functions.ts";
import type { ExtractInput } from "./extractor.ts";

function memory(files: Record<string, string>): ExtractInput {
  return { root: "/repo", files: Object.keys(files).sort(), read: async (file) => files[file] ?? "" };
}

const PKG = JSON.stringify({ dependencies: { "@azure/functions": "4.7.0" } });
const HEAD = 'import { app, output } from "@azure/functions";\n';

async function run(code: string, files: Record<string, string> = {}) {
  return azureFunctions.extract(memory({ "api/package.json": PKG, "api/src/a.ts": HEAD + code, ...files }));
}

/** Each fact on a line: what it is, its fields and the line it was found on. */
async function lines(code: string, files: Record<string, string> = {}) {
  const { facts } = await run(code, files);
  return facts.map((fact) => {
    const { at, by: _by, fact: kind, ...rest } = fact;
    return `${kind} ${JSON.stringify(rest)} @${at.line}`;
  });
}

describe("azure-functions: http", () => {
  it("defaults to GET and POST, the function's name as the route, the api prefix and anonymous", async () => {
    expect(await lines("app.http('ping', { handler: ping });")).toEqual([
      'route {"method":"GET","path":"/api/ping","handler":"ping","auth":"none"} @2',
      'route {"method":"POST","path":"/api/ping","handler":"ping","auth":"none"} @2',
    ]);
  });

  it("reads methods, route and auth level, and keeps parameters without constraints", async () => {
    const code = [
      "app.http('a', { methods: ['put', 'DELETE'], authLevel: 'function', route: 'items/{id:int}/{slug?}', handler: h });",
      "app.http('b', { methods: ['GET'], authLevel: 'admin', route: 'files/{*rest}', handler: async () => ({}) });",
      "app.http('c', { methods: ['GET'], route: 'v/{code:regex(^\\\\d{3}$)}', handler: function named() {} });",
    ].join("\n");
    expect(await lines(code)).toEqual([
      'route {"method":"PUT","path":"/api/items/{id}/{slug}","handler":"h","auth":"key"} @2',
      'route {"method":"DELETE","path":"/api/items/{id}/{slug}","handler":"h","auth":"key"} @2',
      'route {"method":"GET","path":"/api/files/{...rest}","auth":"key"} @3',
      'route {"method":"GET","path":"/api/v/{code}","handler":"named","auth":"none"} @4',
    ]);
  });

  it("reads the shortcuts, with a handler or options", async () => {
    const code = [
      "app.get('list', list);",
      "app.post('create', { route: 'orders', authLevel: 'function', handler: create });",
      "app.put('replace', { handler: r });",
      "app.patch('amend', { handler: r });",
      "app.deleteRequest('remove', { route: 'orders/{id}', handler: r });",
    ].join("\n");
    expect(await lines(code)).toEqual([
      'route {"method":"GET","path":"/api/list","handler":"list","auth":"none"} @2',
      'route {"method":"POST","path":"/api/orders","handler":"create","auth":"key"} @3',
      'route {"method":"PUT","path":"/api/replace","handler":"r","auth":"none"} @4',
      'route {"method":"PATCH","path":"/api/amend","handler":"r","auth":"none"} @5',
      'route {"method":"DELETE","path":"/api/orders/{id}","handler":"r","auth":"none"} @6',
    ]);
  });

  it("takes the prefix from host.json, which may be empty", async () => {
    const code = "app.get('ping', { handler: ping });";
    const host = (routePrefix: unknown) => ({
      "api/host.json": JSON.stringify({ version: "2.0", extensions: { http: { routePrefix } } }),
    });
    expect(await lines(code, host(""))).toEqual([
      'route {"method":"GET","path":"/ping","handler":"ping","auth":"none"} @2',
    ]);
    expect(await lines(code, host("/v2/"))).toEqual([
      'route {"method":"GET","path":"/v2/ping","handler":"ping","auth":"none"} @2',
    ]);
    expect(await lines(code, { "api/host.json": '{"version":"2.0"}' })).toEqual([
      'route {"method":"GET","path":"/api/ping","handler":"ping","auth":"none"} @2',
    ]);
    expect(await lines(code, host(7))).toEqual([]);
  });

  it("resolves a const of the file and leaves out what isn't a string", async () => {
    const code = [
      "const ROUTE = 'things/{id}';",
      "const NAME = 'getThing';",
      "app.get(NAME, { route: ROUTE, handler: h });",
      "app.get('b', { route: prefix + 'x', handler: h });",
      "app.get(name(), { handler: h });",
      "app.http('c', { methods: allowed, handler: h });",
      "app.http('d', { methods: ['GET', verb], handler: h });",
      "app.http('e', { ...shared, handler: h });",
      "app.get('f', { authLevel: level, route: 'f', handler: h });",
    ].join("\n");
    expect(await lines(code)).toEqual([
      'route {"method":"GET","path":"/api/things/{id}","handler":"h","auth":"none"} @4',
      'route {"method":"GET","path":"/api/f","handler":"h"} @10',
    ]);
  });

  it("ignores calls that only look like registrations", async () => {
    const code = ["cache.get('a', { handler: h });", "router.http('b', { handler: h });"].join("\n");
    expect(await lines(code)).toEqual([]);
  });

  it("follows other ways of importing the package", async () => {
    const aliased = "import { app as functions } from '@azure/functions';\nfunctions.get('a', { handler: h });";
    const star = "import * as azf from '@azure/functions';\nazf.app.get('b', { handler: h });";
    const required = "const { app } = require('@azure/functions');\napp.get('c', { handler: h });";
    const whole = "const azf = require('@azure/functions');\nazf.app.get('d', { handler: h });";
    const found = async (code: string) => (await run("", { "api/src/a.ts": code })).facts.length;
    expect(await Promise.all([aliased, star, required, whole].map(found))).toEqual([1, 1, 1, 1]);
  });
});

describe("azure-functions: timers and triggers", () => {
  it("reports a timer's schedule as written", async () => {
    const code = [
      "app.timer('nightly', { schedule: '0 30 2 * * *', handler: nightly });",
      "app.timer('configured', { schedule: '%NIGHTLY_SCHEDULE%', handler: () => {} });",
      "app.timer('dynamic', { schedule: cron, handler: () => {} });",
    ].join("\n");
    expect(await lines(code)).toEqual([
      'schedule {"name":"nightly","cron":"0 30 2 * * *","once":false,"handler":"nightly"} @2',
      'schedule {"name":"configured","cron":"${NIGHTLY_SCHEDULE}","once":false} @3',
      'schedule {"name":"dynamic","once":false} @4',
    ]);
  });

  it("reads each trigger's name, source and connection", async () => {
    const code = [
      "app.storageQueue('q1', { queueName: 'orders', connection: 'ORDERS_STORAGE', handler: onOrder });",
      "app.storageQueue('q2', { queueName: 'plain', handler: h });",
      "app.serviceBusQueue('q3', { queueName: 'invoices', connection: 'BUS', handler: h });",
      "app.serviceBusTopic('q4', { topicName: 'events', subscriptionName: 'billing', connection: 'BUS', handler: h });",
      "app.eventHub('q5', { eventHubName: 'telemetry', connection: 'HUB', handler: h });",
      "app.storageBlob('q6', { path: 'uploads/{name}', connection: 'FILES', handler: h });",
      "app.storageBlob('q7', { path: 'scans/{name}', handler: h });",
      "app.cosmosDB('q8', { databaseName: 'app', containerName: 'items', connection: 'COSMOS', handler: h });",
      "app.eventGrid('q9', { handler: h });",
    ].join("\n");
    expect(await lines(code)).toEqual([
      'subscribe {"topic":"orders","source":"queue","store":{"env":"ORDERS_STORAGE"},"handler":"onOrder"} @2',
      'subscribe {"topic":"plain","source":"queue","store":{"env":"AzureWebJobsStorage"},"handler":"h"} @3',
      'subscribe {"topic":"invoices","source":"queue","store":{"env":"BUS"},"handler":"h"} @4',
      'subscribe {"topic":"events","source":"pubsub","store":{"env":"BUS"},"handler":"h"} @5',
      'subscribe {"topic":"telemetry","source":"stream","store":{"env":"HUB"},"handler":"h"} @6',
      'subscribe {"topic":"uploads/{name}","source":"storage","store":{"env":"FILES"},"handler":"h"} @7',
      'subscribe {"topic":"scans/{name}","source":"storage","store":{"env":"AzureWebJobsStorage"},"handler":"h"} @8',
      'subscribe {"topic":"items","source":"database","store":{"env":"COSMOS"},"handler":"h"} @9',
    ]);
  });

  it("writes app settings as ${Name} and skips names that aren't strings", async () => {
    const code = [
      "app.serviceBusQueue('a', { queueName: '%QUEUE%', connection: 'BUS', handler: h });",
      "app.storageQueue('b', { queueName: names.orders, connection: 'X', handler: h });",
      "app.serviceBusQueue('c', { queueName: 'q', connection: settings.bus, handler: h });",
      "app.storageQueue('d', { queueName: process.env.JOBS, handler: h });",
      "app.storageQueue('e', { queueName: process.env['MAIL'], connection: process.env.STORAGE, handler: h });",
    ].join("\n");
    expect(await lines(code)).toEqual([
      'subscribe {"topic":"${QUEUE}","source":"queue","store":{"env":"BUS"},"handler":"h"} @2',
      'subscribe {"topic":"q","source":"queue","handler":"h"} @4',
      'subscribe {"topic":"${JOBS}","source":"queue","store":{"env":"AzureWebJobsStorage"},"handler":"h"} @5',
      'subscribe {"topic":"${MAIL}","source":"queue","handler":"h"} @6',
    ]);
  });
});

describe("azure-functions: output bindings", () => {
  it("reports outputs listed inline, in returns, and through consts", async () => {
    const code = [
      "const toQueue = output.storageQueue({ queueName: 'jobs', connection: 'JOBS' });",
      "const toBus = output.serviceBusQueue({ queueName: 'bus-q', connection: 'BUS' });",
      "export const toTopic = output.serviceBusTopic({ topicName: 'events', connection: 'BUS' });",
      "const unused = output.storageQueue({ queueName: 'never', connection: 'JOBS' });",
      "app.http('a', { methods: ['POST'], extraOutputs: [toQueue, toTopic], return: toBus, handler: h });",
      "app.timer('b', { schedule: 's', extraOutputs: [output.eventHub({ eventHubName: 'hub', connection: 'HUB' })], handler: h });",
      "app.storageQueue('c', { queueName: 'in', return: output.storageQueue({ queueName: 'out' }), handler: h });",
    ].join("\n");
    const facts = (await lines(code)).filter((line) => line.startsWith("publish"));
    expect(facts.sort()).toEqual([
      'publish {"topic":"bus-q","store":{"env":"BUS"}} @3',
      'publish {"topic":"events","store":{"env":"BUS"}} @4',
      'publish {"topic":"hub","store":{"env":"HUB"}} @7',
      'publish {"topic":"jobs","store":{"env":"JOBS"}} @2',
      'publish {"topic":"out","store":{"env":"AzureWebJobsStorage"}} @8',
    ]);
  });

  it("skips outputs whose name isn't a string, and other kinds of output", async () => {
    const code = [
      "const a = output.storageQueue({ queueName: queueName, connection: 'X' });",
      "const b = output.cosmosDB({ databaseName: 'd', containerName: 'c', connection: 'X' });",
      "app.http('r', { extraOutputs: [a, b], handler: h });",
    ].join("\n");
    expect((await lines(code)).filter((line) => line.startsWith("publish"))).toEqual([]);
  });
});

describe("azure-functions: v3", () => {
  const json = (bindings: unknown[]) => JSON.stringify({ bindings }, null, 2);

  it("reads function.json: defaults to function auth and every method", async () => {
    const files = {
      "api/ping/function.json": json([
        {
          authLevel: "anonymous",
          type: "httpTrigger",
          direction: "in",
          name: "req",
          methods: ["get"],
          route: "ping/{id:int}",
        },
        { type: "http", direction: "out", name: "res" },
      ]),
      "api/hook/function.json": json([{ type: "httpTrigger", direction: "in", name: "req" }]),
    };
    const { facts } = await azureFunctions.extract(memory({ "api/package.json": PKG, ...files }));
    expect(facts).toEqual([
      { fact: "route", method: "ANY", path: "/api/hook", auth: "key", at: { file: "api/hook/function.json", line: 4 } },
      {
        fact: "route",
        method: "GET",
        path: "/api/ping/{id}",
        auth: "none",
        at: { file: "api/ping/function.json", line: 5 },
      },
    ]);
  });

  it("reads timers, triggers and outputs", async () => {
    const files = {
      "api/tick/function.json": json([{ type: "timerTrigger", direction: "in", name: "t", schedule: "0 */5 * * * *" }]),
      "api/work/function.json": json([
        { type: "queueTrigger", direction: "in", name: "m", queueName: "work", connection: "WORK" },
        { type: "queue", direction: "out", name: "o", queueName: "done", connection: "WORK" },
        { type: "serviceBus", direction: "out", name: "s", topicName: "events", connection: "BUS" },
      ]),
      "api/bus/function.json": json([
        {
          type: "serviceBusTrigger",
          direction: "in",
          name: "m",
          topicName: "events",
          subscriptionName: "s",
          connection: "BUS",
        },
      ]),
      "api/blobs/function.json": json([{ type: "blobTrigger", direction: "in", name: "b", path: "in/{name}" }]),
      "api/off/function.json": json([
        { type: "queueTrigger", direction: "in", name: "m", queueName: "x", disabled: true },
      ]),
    };
    const { facts } = await azureFunctions.extract(memory({ "api/package.json": PKG, ...files }));
    const summary = facts.map((fact) => {
      const { at, fact: kind, ...rest } = fact;
      return `${kind} ${JSON.stringify(rest)} ${at.file}`;
    });
    expect(summary.sort()).toEqual([
      'publish {"topic":"done","store":{"env":"WORK"}} api/work/function.json',
      'publish {"topic":"events","store":{"env":"BUS"}} api/work/function.json',
      'schedule {"name":"tick","cron":"0 */5 * * * *","once":false} api/tick/function.json',
      'subscribe {"topic":"events","source":"pubsub","store":{"env":"BUS"}} api/bus/function.json',
      'subscribe {"topic":"in/{name}","source":"storage","store":{"env":"AzureWebJobsStorage"}} api/blobs/function.json',
      'subscribe {"topic":"work","source":"queue","store":{"env":"WORK"}} api/work/function.json',
    ]);
  });
});

describe("azure-functions: coverage", () => {
  it("covers only packages that depend on @azure/functions", async () => {
    const result = await azureFunctions.extract(
      memory({
        "api/package.json": PKG,
        "web/package.json": "{}",
        "web/a.ts": `${HEAD}app.get('x', { handler: h });`,
        "web/host.json": "{}",
      }),
    );
    expect(result).toEqual({
      facts: [],
      covers: [
        { kind: "route", root: "api/" },
        { kind: "schedule", root: "api/" },
        { kind: "subscribe", root: "api/" },
        { kind: "publish", root: "api/" },
      ],
    });
  });

  it("reads nothing from a file that doesn't import the package", async () => {
    expect((await run("", { "api/src/a.ts": "app.get('x', { handler: h });" })).facts).toEqual([]);
  });
});

describe("azure-functions: shapes", () => {
  it("reads the body a handler takes and the jsonBody it returns, from a handler in place or named", async () => {
    const { facts } = await run(
      [
        "const Scan = z.object({ containerNo: z.string(), weight: z.number().optional() });",
        "async function classify(request: HttpRequest, context: InvocationContext) {",
        "  const scan = Scan.parse(await request.json());",
        "  return { status: 200, jsonBody: { kind: 'dry', slot: 4 } };",
        "}",
        "app.http('ClassifyScan', { methods: ['POST'], route: 'ClassifyScan', handler: classify });",
        "app.get('health', async () => ({ jsonBody: { ok: true } }));",
        "app.post('echo', async (request) => ({ jsonBody: await request.json() }));",
      ].join("\n"),
      {},
    );
    const route = (path: string) => {
      const found = facts.find((fact) => fact.fact === "route" && fact.path === path);
      if (found?.fact !== "route") throw new Error(path);
      return found;
    };
    expect(route("/api/ClassifyScan").request).toEqual({
      type: "object",
      properties: { containerNo: { type: "string" }, weight: { type: "number" } },
      required: ["containerNo"],
    });
    expect(route("/api/ClassifyScan").response?.properties).toEqual({
      kind: { type: "string" },
      slot: { type: "number" },
    });
    expect(route("/api/health").response?.properties).toEqual({ ok: { type: "boolean" } });
    expect(route("/api/echo").response).toBeUndefined();
    expect(facts.filter((fact) => fact.fact === "unread")).toMatchObject([
      { kind: "shape", detail: "response of POST /api/echo" },
    ]);
  });
});
