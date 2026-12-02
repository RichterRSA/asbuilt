import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Design } from "../design/check.ts";
import { loadDesign } from "../design/load.ts";
import { ServiceFile, SystemFile } from "../design/schema.ts";
import type { Coverage } from "../extract/extractor.ts";
import type { Fact } from "../facts/fact.ts";
import { compareDiffs } from "./change.ts";
import { type Diff, diff } from "./diff.ts";
import { scanRepo } from "./run.ts";
import { buildScan } from "./scan.ts";

const NOTES = fileURLToPath(new URL("../../examples/notes", import.meta.url));

function states(result: Diff): Record<string, string> {
  return Object.fromEntries([...result.items, ...result.connections].map((item) => [item.ref, item.state]));
}

describe("the notes example", async () => {
  const loaded = await loadDesign(`${NOTES}/docs/design`);
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.problems));
  const scan = await scanRepo(NOTES, loaded.design);
  const result = diff(loaded.design, scan);

  it("finds what the design names, and what it doesn't", () => {
    expect(states(result)).toEqual({
      "service:web": "both",
      "component:web/api": "both",
      "component:web/pages": "both",
      "component:web/lib": "both",
      "endpoint:web/get-api-notes": "both",
      "endpoint:web/post-api-notes": "both",
      "endpoint:web/any-api-notes-id": "both",
      "endpoint:web/post-api-notes-id-share": "planned",
      "endpoint:web/pages": "both",
      "endpoint:web/action-archive-note": "both",
      "endpoint:web/action-pin-note": "both",
      "endpoint:web/action-save": "both",
      "endpoint:web/get-api-export": "drift",
      "datastore:db": "both",
      "collection:db/users": "both",
      "collection:db/notes": "both",
      "collection:db/audit_events": "planned",
      "collection:db/Tag": "drift",
      "service:web datastore:db": "both",
    });
    expect(result.problems).toEqual([]);
  });

  it("keeps what a pattern covers and the evidence", () => {
    expect(scan.services.web?.endpoints["any-api-notes-id"]?.covers).toEqual([
      "DELETE /api/notes/{id}",
      "PATCH /api/notes/{id}",
    ]);
    expect(scan.services.web?.endpoints.pages?.covers).toEqual(["GET /", "GET /notes/{id}"]);
    expect(scan.datastores.db?.collections.notes?.ops.sort()).toEqual(["delete", "read", "write"]);
    expect(scan.services.web?.endpoints["get-api-export"]?.evidence).toEqual([
      { file: "src/app/api/export/route.ts", line: 3, by: "nextjs" },
    ]);
  });
});

function design(system: unknown, services: Record<string, unknown> = {}): Design {
  return {
    system: SystemFile.parse(system),
    services: Object.fromEntries(Object.entries(services).map(([id, file]) => [id, ServiceFile.parse(file)])),
  };
}

const at = (file: string, line = 1) => ({ file, line });
const route = (method: string, path: string, file: string): Fact => ({
  fact: "route",
  method,
  path,
  at: at(file),
  by: "t",
});
const ROUTES: Coverage[] = [{ kind: "route", root: "" }];

describe("buildScan and diff", () => {
  const twoComponents = design(
    { asbuilt: "0.1", system: "s", services: { api: { kind: "service", paths: ["api/**"] } } },
    {
      api: {
        components: { admin: { paths: ["api/admin/**"] }, routes: { paths: ["api/**"] } },
        endpoints: [
          { route: "GET /admin/stats", component: "routes" },
          { route: "GET /**", component: "routes" },
        ],
      },
    },
  );

  it("reports a route written out for one component but found in another as misplaced", () => {
    const files = ["api/admin/stats.ts", "api/other.ts"];
    const facts = [route("GET", "/admin/stats", "api/admin/stats.ts"), route("GET", "/other", "api/other.ts")];
    const result = diff(twoComponents, buildScan(twoComponents, files, facts, ROUTES));
    expect(result.problems.map((problem) => problem.message)).toEqual([
      "GET /admin/stats falls under GET /admin/stats (endpoint:api/get-admin-stats) of component routes, but its file is in admin.",
    ]);
  });

  it("lets a pattern cover only routes in its own component", () => {
    const files = ["api/admin/users.ts"];
    const facts = [route("GET", "/admin/users", "api/admin/users.ts")];
    const result = diff(twoComponents, buildScan(twoComponents, files, facts, ROUTES));
    expect(states(result)["endpoint:api/get-admin-users"]).toBe("drift");
    expect(states(result)["endpoint:api/get"]).toBe("planned");
  });

  it("marks items unchecked where no extractor looked, and gives unknown stores a provisional id", () => {
    const d = design({
      asbuilt: "0.1",
      system: "s",
      services: { api: { kind: "service", paths: ["api/**"] } },
      externals: { mail: { detect: [{ package: "pkg:npm/nodemailer" }] } },
      datastores: { cache: { kind: "key-value", detect: [{ package: "pkg:npm/redis" }] } },
      connections: [{ from: "service:api", to: "external:mail" }],
    });
    const facts: Fact[] = [
      {
        fact: "data",
        store: { package: "pkg:npm/mongodb" },
        collection: "orders",
        op: "read",
        at: at("api/a.ts"),
        by: "t",
      },
    ];
    const covers: Coverage[] = [{ kind: "data", root: "", store: { package: "pkg:npm/mongodb" } }];
    const result = diff(d, buildScan(d, ["api/a.ts", "tools/x.ts"], facts, covers));
    expect(states(result)).toEqual({
      "service:api": "both",
      "datastore:cache": "unchecked",
      "datastore:~pkg:npm/mongodb": "drift",
      "external:mail": "unchecked",
      "service:api external:mail": "unchecked",
      "service:api datastore:~pkg:npm/mongodb": "drift",
    });
  });

  it("drops facts from files outside every service, and reports files in two", () => {
    const d = design({
      asbuilt: "0.1",
      system: "s",
      services: { a: { kind: "service", paths: ["src/**"] }, b: { kind: "library", paths: ["src/shared/**"] } },
    });
    const scan = buildScan(d, ["src/shared/x.ts", "scripts/y.ts"], [route("GET", "/y", "scripts/y.ts")], ROUTES);
    expect(scan.summary).toEqual({ files: 2, facts: 1, outside: 1 });
    expect(diff(d, scan).problems).toEqual([{ message: "In more than one service: a, b.", file: "src/shared/x.ts" }]);
  });

  it("finds externals by their hints, and compares a service's inner connections for the kinds it draws", () => {
    const d = design(
      {
        asbuilt: "0.1",
        system: "s",
        ignore: ["**/*.test.ts"],
        services: { api: { kind: "service", paths: ["api/**"] } },
        externals: {
          mail: { detect: [{ host: "*.mail.example" }] },
          pay: { detect: [{ env: "PAY_URL" }] },
          sms: { detect: [{ package: "pkg:npm/sms" }] },
        },
        datastores: { db: { kind: "relational", detect: [{ package: "pkg:npm/kysely" }] } },
        connections: [
          { from: "service:api", to: "external:mail" },
          { from: "service:api", to: "external:pay" },
          { from: "service:api", to: "external:sms" },
        ],
      },
      {
        api: {
          components: { routes: { paths: ["api/routes/**"] }, clients: { paths: ["api/clients/**"] } },
          connections: [
            { from: "component:api/routes", to: "component:api/clients" },
            { from: "component:api/clients", to: "external:mail" },
          ],
        },
      },
    );
    const http = (literal: string, file: string): Fact => ({ fact: "http", url: { literal }, at: at(file), by: "t" });
    const facts: Fact[] = [
      http("https://api.mail.example/send", "api/clients/mail.ts"),
      http("https://unknown.example/x", "api/clients/other.ts"),
      http("https://unknown.example/y", "api/clients/other.test.ts"),
      { fact: "env", name: "PAY_URL", at: at("api/config.ts"), by: "t" },
      { fact: "import", to: "api/clients/mail.ts", at: at("api/routes/a.ts"), by: "t" },
      { fact: "import", to: "api/routes/a.ts", at: at("api/clients/mail.ts"), by: "t" },
      {
        fact: "data",
        store: { package: "pkg:npm/kysely" },
        collection: "t",
        op: "read",
        at: at("api/routes/a.ts"),
        by: "t",
      },
    ];
    const covers: Coverage[] = ["http", "env", "import", "package"].map((kind) => ({ kind, root: "api/" }) as Coverage);
    const result = diff(d, buildScan(d, ["api/routes/a.ts", "api/clients/mail.ts"], facts, covers));
    const connections = Object.fromEntries(result.connections.map((item) => [item.ref, item.state]));
    expect(states(result)["external:mail"]).toBe("both");
    expect(states(result)["external:pay"]).toBe("both");
    expect(states(result)["external:sms"]).toBe("planned");
    expect(states(result)["external:~host:unknown.example"]).toBe("drift");
    expect(connections).toEqual({
      "service:api external:mail": "both",
      "service:api external:pay": "both",
      "service:api external:sms": "planned",
      "service:api datastore:db": "drift",
      "service:api external:~host:unknown.example": "drift",
      "component:api/routes component:api/clients": "both",
      "component:api/clients external:mail": "both",
      "component:api/clients component:api/routes": "drift",
      "component:api/clients external:~host:unknown.example": "drift",
    });
  });
});

describe("compareDiffs", () => {
  it("lists only what the change moved", () => {
    const before: Diff = {
      items: [
        { ref: "endpoint:a/old-drift", state: "drift" },
        { ref: "endpoint:a/fixed", state: "drift" },
        { ref: "endpoint:a/planned", state: "planned" },
        { ref: "endpoint:a/kept", state: "both" },
      ],
      connections: [],
      problems: [{ message: "old", file: "x" }],
    };
    const after: Diff = {
      items: [
        { ref: "endpoint:a/old-drift", state: "drift" },
        { ref: "endpoint:a/new-drift", state: "drift" },
        { ref: "endpoint:a/planned", state: "both" },
        { ref: "endpoint:a/kept", state: "planned" },
      ],
      connections: [],
      problems: [
        { message: "old", file: "x" },
        { message: "new", file: "y" },
      ],
    };
    const change = compareDiffs(before, after);
    expect(
      Object.fromEntries(
        Object.entries(change).map(([k, v]) => [
          k,
          v.map((x) => ("ref" in x ? x.ref : "message" in x ? x.message : x.from)),
        ]),
      ),
    ).toEqual({
      drift: ["endpoint:a/new-drift"],
      built: ["endpoint:a/planned"],
      removed: ["endpoint:a/kept"],
      resolved: ["endpoint:a/fixed"],
      problems: ["new"],
      renames: [],
    });
  });
});
