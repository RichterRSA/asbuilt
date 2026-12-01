import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { routeKey } from "./check.ts";
import { endpointId } from "./ids.ts";
import { jsonSchemas } from "./json-schema.ts";
import { type Loaded, loadDesign } from "./load.ts";

const ROOT = join(import.meta.dirname, "..", "..");

const SYSTEM = `asbuilt: "0.1"
system: shop
services:
  api: { kind: service, paths: [api/**] }
externals:
  sendgrid: { detect: [{ package: pkg:npm/@sendgrid/mail }] }
datastores:
  main: { kind: document, collections: { orders: {}, syncLog: {} } }
connections:
  - { from: service:api, to: external:sendgrid }
`;

const API = `components:
  routes: { paths: [api/routes/**] }
endpoints:
  - { route: "GET /orders/{id}", component: routes }
`;

/** Writes a design folder from file name to contents and loads it. */
async function load(files: Record<string, string>): Promise<Loaded> {
  const dir = await mkdtemp(join(tmpdir(), "asbuilt-"));
  await mkdir(join(dir, "services"));
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  return loadDesign(dir);
}

function problems(loaded: Loaded) {
  return loaded.ok ? [] : loaded.problems.map(({ file, line, message }) => ({ file, line, message }));
}

describe("loadDesign", () => {
  it("loads the shop example", async () => {
    const loaded = await loadDesign(join(ROOT, "examples/shop/docs/design"));
    expect(problems(loaded)).toEqual([]);
    expect(loaded.ok && Object.keys(loaded.design.services)).toEqual(["api"]);
    expect(loaded.ok && loaded.design.services.api?.endpoints?.map(endpointId)).toEqual([
      "get-orders-id",
      "post-orders",
      "post-webhooks-payment",
      "post-orders-id-refund",
      "schedule-send-daily-digest",
    ]);
  });

  it("loads a minimal design", async () => {
    expect(problems(await load({ "system.yaml": SYSTEM, "services/api.yaml": API }))).toEqual([]);
  });

  it("refuses unknown fields with their line, and keeps x- fields", async () => {
    const loaded = await load({
      "system.yaml": SYSTEM.replace("services:\n", "x-felix-owner: ops\nservices:\n"),
      "services/api.yaml": API.replace("routes: {", "routes: { x-felix-patterns: [repository], colour: red,"),
    });
    expect(problems(loaded)).toEqual([{ file: "services/api.yaml", line: 2, message: 'Unknown field "colour".' }]);
  });

  it("needs exactly one trigger per endpoint", async () => {
    const loaded = await load({
      "system.yaml": SYSTEM,
      "services/api.yaml": `${API}  - { route: GET /a, schedule: nightly, component: routes }\n  - { component: routes }\n`,
    });
    expect(problems(loaded)).toEqual([
      { file: "services/api.yaml", line: 5, message: "An endpoint has exactly one trigger: route, schedule or topic." },
      { file: "services/api.yaml", line: 6, message: "An endpoint has exactly one trigger: route, schedule or topic." },
    ]);
  });

  it("refuses a wrong format version", async () => {
    const loaded = await load({ "system.yaml": SYSTEM.replace('"0.1"', '"9"') });
    expect(problems(loaded)).toEqual([{ file: "system.yaml", line: 1, message: 'Invalid input: expected "0.1"' }]);
  });

  it("checks references, components, routes and pairs across files", async () => {
    const loaded = await load({
      "system.yaml": `${SYSTEM}  - { from: service:api, to: external:stripe }
  - { from: service:api, to: external:sendgrid }
  - { from: service:api, to: component:api/routes }
`,
      "services/api.yaml": `${API}  - { route: "GET /orders/:orderId", component: routes }
  - { schedule: nightly, component: jobs }
  - { id: schedule-nightly, topic: nightly, component: routes }
  - { topic: syncLog, component: routes }
connections:
  - { from: component:api/routes, to: collection:main/syncLog }
  - { from: component:api/routes, to: collection:main/invoices }
`,
      "services/billing.yaml": "components: {}\n",
    });
    expect(problems(loaded)).toEqual([
      { file: "system.yaml", line: 11, message: "Nothing is called external:stripe." },
      { file: "system.yaml", line: 12, message: "This pair is already connected." },
      { file: "system.yaml", line: 13, message: "A connection here can't reach a component." },
      { file: "services/api.yaml", line: 5, message: "Same route as GET /orders/{id}." },
      { file: "services/api.yaml", line: 6, message: 'No component "jobs" in this service.' },
      { file: "services/api.yaml", line: 7, message: 'It has the id "schedule-nightly", already used.' },
      { file: "services/api.yaml", line: 11, message: "Nothing is called collection:main/invoices." },
      { file: "services/billing.yaml", line: 1, message: 'No service "billing" in system.yaml.' },
    ]);
  });

  it("needs one primary repo, and services' repos to exist", async () => {
    const loaded = await load({
      "system.yaml": SYSTEM.replace(
        "services:\n  api: { kind: service,",
        "repos:\n  shop: {}\n  mobile: {}\nservices:\n  api: { kind: service, repo: other,",
      ),
    });
    expect(problems(loaded)).toEqual([
      { file: "system.yaml", line: 3, message: "Exactly one repo is primary." },
      { file: "system.yaml", line: 7, message: 'No repo "other".' },
    ]);
  });

  it("reports YAML errors with their line", async () => {
    const loaded = await load({ "system.yaml": `${SYSTEM}  - { from: service:api\n` });
    expect(problems(loaded)[0]?.line).toBe(12);
  });

  it("reports a missing system.yaml", async () => {
    expect(problems(await load({}))).toEqual([
      { file: "system.yaml", line: undefined, message: "system.yaml is missing." },
    ]);
  });
});

describe("routeKey", () => {
  it("writes every parameter style the same way", () => {
    const key = "GET /orders/{}/lines/{}";
    for (const route of ["GET /orders/{id}/lines/{n}", "GET /orders/:id/lines/:n", "GET /orders/[id]/lines/<n>"]) {
      expect(routeKey(route)).toBe(key);
    }
  });
});

describe("the published JSON Schemas", () => {
  it("are up to date with the Zod schemas (run pnpm schema)", async () => {
    for (const [file, schema] of Object.entries(jsonSchemas())) {
      const committed: unknown = JSON.parse(await readFile(join(ROOT, "schema", file), "utf8"));
      expect(committed, file).toEqual(schema);
    }
  });
});
