import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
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
      {
        file: "services/api.yaml",
        line: 5,
        message: "An endpoint has exactly one trigger: route, schedule, topic or action.",
      },
      {
        file: "services/api.yaml",
        line: 6,
        message: "An endpoint has exactly one trigger: route, schedule, topic or action.",
      },
    ]);
  });

  it("hints at quoting when a comma split a sentence into fields", async () => {
    const loaded = await load({
      "system.yaml": SYSTEM,
      "services/api.yaml": API.replace("routes: {", "routes: { about: Handlers, then more,"),
    });
    expect(problems(loaded)).toEqual([
      {
        file: "services/api.yaml",
        line: 2,
        message:
          'Unknown field "then more". If it is part of a sentence, quote the sentence: inside { } a comma starts a new field.',
      },
    ]);
  });

  it("takes actions, route patterns, roles, and externals with nothing to detect", async () => {
    const loaded = await load({
      "system.yaml": `${SYSTEM.replace("externals:\n", "externals:\n  cron: { about: Outside the repo. }\n")}  - { from: external:cron, to: service:api }\n`,
      "services/api.yaml": `${API}  - { route: "ANY /api/admin/**", component: routes, auth: user, role: admin }
  - { action: deleteUser, component: routes, auth: user, role: admin }
  - { action: "src/app/login/actions.ts#login", component: routes, auth: none }
  - { action: "Release Order", component: routes }
  - { action: "src/Order Pages/OrderCard.Page.al#Release Order", component: routes }
`,
    });
    expect(problems(loaded)).toEqual([]);
    expect(loaded.ok && loaded.design.services.api?.endpoints?.map(endpointId)).toEqual([
      "get-orders-id",
      "any-api-admin",
      "action-delete-user",
      "action-src-app-login-actions-ts-login",
      "action-release-order",
      "action-src-order-pages-order-card-page-al-release-order",
    ]);
  });

  it("refuses partial wildcards, bad action names and roles without user auth", async () => {
    const loaded = await load({
      "system.yaml": SYSTEM,
      "services/api.yaml": `${API}  - { route: "GET /api/admin*", component: routes }
  - { action: "actions.ts#", component: routes }
  - { route: GET /reports, component: routes, auth: key, role: admin }
`,
    });
    expect(problems(loaded)).toEqual([
      {
        file: "services/api.yaml",
        line: 5,
        message: "A wildcard is a whole path segment: * for one segment, ** for any number.",
      },
      {
        file: "services/api.yaml",
        line: 6,
        message: "An action is a name, or file#name: src/app/login/actions.ts#login.",
      },
      { file: "services/api.yaml", line: 7, message: "A role needs auth: user or auth: service." },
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
      { file: "services/api.yaml", line: 5, message: "Same route as GET /orders/{id}, in the same component." },
      { file: "services/api.yaml", line: 6, message: 'No component "jobs" in this service.' },
      { file: "services/api.yaml", line: 7, message: 'It has the id "schedule-nightly", already used.' },
      { file: "services/api.yaml", line: 11, message: "Nothing is called collection:main/invoices." },
      { file: "services/billing.yaml", line: 1, message: 'No service "billing" in system.yaml.' },
    ]);
  });

  it("takes a collection's real name, spaces and slashes too, and names a key it refuses", async () => {
    const system = (collections: string) => SYSTEM.replace("{ orders: {}, syncLog: {} }", collections);
    const good = await load({
      "system.yaml": system('{ "Sales Header": {}, "Salesperson/Purchaser": {} }'),
      "services/api.yaml": `${API}connections:
  - { from: component:api/routes, to: "collection:main/Salesperson/Purchaser" }
`,
    });
    expect(problems(good)).toEqual([]);
    const bad = await load({ "system.yaml": system('{ " orders": {} }'), "services/api.yaml": API });
    expect(problems(bad)).toEqual([
      {
        file: "system.yaml",
        line: 8,
        message: 'The key " orders": A collection name: its real name, without spaces at either end.',
      },
    ]);
  });

  it("takes a datastore in an external, and only an external that exists", async () => {
    const system = (datastores: string) =>
      SYSTEM.replace("  main: { kind: document, collections: { orders: {}, syncLog: {} } }", datastores);
    const good = await load({
      "system.yaml": system("  main: { kind: relational, in: external:sendgrid }"),
      "services/api.yaml": API,
    });
    expect(problems(good)).toEqual([]);
    const bad = await load({
      "system.yaml": system("  main: { kind: relational, in: external:erp }\n  logs: { kind: blob, in: service:api }"),
      "services/api.yaml": API,
    });
    expect(problems(bad)).toEqual([
      { file: "system.yaml", line: 8, message: "Nothing is called external:erp." },
      { file: "system.yaml", line: 9, message: "A datastore is in an external." },
    ]);
  });

  it("says to give an endpoint an id when its made id is taken", async () => {
    const loaded = await load({
      "system.yaml": SYSTEM,
      "services/api.yaml": `${API}  - { id: topic-done, route: "GET /done", component: routes }
  - { topic: done, component: routes }
`,
    });
    expect(problems(loaded)).toEqual([
      {
        file: "services/api.yaml",
        line: 6,
        message: 'Its trigger gives the id "topic-done", already used: give it an id of its own.',
      },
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

  it("takes a path for other repos only, and a route hint on a service only", async () => {
    const system = SYSTEM.replace(
      "services:\n  api: { kind: service, paths: [api/**] }",
      "repos:\n  shop: { primary: true, path: . }\n  billing: { path: ../billing }\nservices:\n  api: { kind: service, paths: [api/**], detect: [{ host: api.example.com, route: true }] }",
    ).replace("{ package: pkg:npm/@sendgrid/mail }", "{ host: api.sendgrid.com, route: true }");
    expect(problems(await load({ "system.yaml": system }))).toEqual([
      { file: "system.yaml", line: 4, message: "The primary repo is where the design is." },
      { file: "system.yaml", line: 9, message: "Only a service's host hint takes route." },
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

describe("the published JSON Schemas", () => {
  it("are up to date with the Zod schemas (run pnpm schema)", async () => {
    for (const [file, schema] of Object.entries(jsonSchemas())) {
      const committed: unknown = JSON.parse(await readFile(join(ROOT, "schema", file), "utf8"));
      expect(committed, file).toEqual(schema);
    }
  });
});
