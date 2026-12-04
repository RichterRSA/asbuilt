import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Design } from "../design/check.ts";
import { loadDesign } from "../design/load.ts";
import { prisma } from "../extract/prisma.ts";
import { prismaEnums, prismaModelDetails, prismaProvider, prismaSchemaDetails } from "../extract/prisma-schema.ts";
import { diff } from "../scan/diff.ts";
import { extractRepo, scanRepo } from "../scan/run.ts";
import { readRepoSchemas } from "./db-schema.ts";
import { buildDomainView, layoutDomainView } from "./domain-view.ts";
import { traceFlows } from "./flows.ts";
import { layoutView } from "./layout.ts";
import { layoutElkView } from "./layout-elk.ts";
import { layoutErView } from "./layout-er.ts";
import { buildMapData, type MapView } from "./model.ts";
import { formatEdgePill } from "./model-helpers.ts";
import { renderMap } from "./render.ts";
import { sqlTableDetails } from "./sql-schema.ts";
import { buildSymbolTracer } from "./trace-symbols.ts";
import { VIEWER_JS } from "./viewer-bundle.ts";

const SHOP = join(import.meta.dirname, "..", "..", "examples", "shop");
const SHOP_DESIGN = join(SHOP, "docs", "design");
const NOTES = join(import.meta.dirname, "..", "..", "examples", "notes");
const NOTES_DESIGN = join(NOTES, "docs", "design");

describe("layoutView", () => {
  it("handles empty and single-node views", () => {
    const empty = layoutView({ id: "system", title: "empty", nodes: [], edges: [] });
    expect(empty.nodes).toEqual([]);

    const single = layoutView({
      id: "system",
      title: "single",
      nodes: [{ ref: "service:a", kind: "service", label: "a", x: 0, y: 0, width: 200, height: 70 }],
      edges: [],
    });
    expect(single.nodes[0]?.x).toBeGreaterThan(0);
    expect(single.nodes[0]?.y).toBeGreaterThan(0);
  });

  it("is deterministic and places upstream nodes left of downstream nodes", () => {
    const view: MapView = {
      id: "system",
      title: "shop",
      nodes: [
        { ref: "datastore:main", kind: "datastore", label: "main", x: 0, y: 0, width: 200, height: 70 },
        { ref: "service:api", kind: "service", label: "api", x: 0, y: 0, width: 200, height: 70 },
        { ref: "service:web", kind: "service", label: "web", x: 0, y: 0, width: 200, height: 70 },
      ],
      edges: [
        { id: "e0", from: "service:web", to: "service:api", via: "http" },
        { id: "e1", from: "service:api", to: "datastore:main", via: "driver" },
      ],
    };

    const first = layoutView(view);
    const second = layoutView(view);
    expect(first).toEqual(second);

    const byRef = new Map(first.nodes.map((n) => [n.ref, n]));
    const web = byRef.get("service:web");
    const api = byRef.get("service:api");
    const main = byRef.get("datastore:main");
    expect(web && api && main).toBeTruthy();
    if (web && api && main) {
      expect(web.x).toBeLessThan(api.x);
      expect(api.x).toBeLessThan(main.x);
    }
  });

  it("terminates with finite coordinates on cycles and separates nodes in the same rank", () => {
    const view: MapView = {
      id: "system",
      title: "cycle",
      nodes: [
        { ref: "service:a", kind: "service", label: "a", x: 0, y: 0, width: 200, height: 70 },
        { ref: "service:b", kind: "service", label: "b", x: 0, y: 0, width: 200, height: 70 },
        { ref: "service:c", kind: "service", label: "c", x: 0, y: 0, width: 200, height: 70 },
        { ref: "external:x", kind: "external", label: "x", x: 0, y: 0, width: 200, height: 70 },
      ],
      edges: [
        { id: "e0", from: "service:a", to: "service:b" },
        { id: "e1", from: "service:b", to: "service:c" },
        { id: "e2", from: "service:c", to: "service:a" },
      ],
    };

    const laid = layoutView(view);
    for (const node of laid.nodes) {
      expect(Number.isFinite(node.x)).toBe(true);
      expect(Number.isFinite(node.y)).toBe(true);
    }
    const ys = laid.nodes.filter((n) => n.x === laid.nodes[0]?.x).map((n) => n.y);
    expect(new Set(ys).size).toBe(ys.length);
  });

  it("layoutElkView produces compact deterministic orthogonal layouts with compound repo groups", async () => {
    const view: MapView = {
      id: "system",
      title: "hubs",
      nodes: [
        { ref: "service:bc", kind: "service", label: "BC", repo: "bc", x: 0, y: 0, width: 220, height: 86 },
        { ref: "service:fn", kind: "service", label: "Function", repo: "fn", x: 0, y: 0, width: 220, height: 86 },
        { ref: "datastore:shared", kind: "datastore", label: "shared", x: 0, y: 0, width: 200, height: 70 },
        { ref: "datastore:bc-db", kind: "datastore", label: "bc-db", repo: "bc", x: 0, y: 0, width: 200, height: 70 },
        { ref: "external:graph", kind: "external", label: "graph", x: 0, y: 0, width: 200, height: 70 },
        { ref: "external:sp", kind: "external", label: "sp", x: 0, y: 0, width: 200, height: 70 },
      ],
      edges: [
        { id: "e0", from: "service:bc", to: "service:fn", via: "http" },
        { id: "e1", from: "service:bc", to: "datastore:shared", via: "driver" },
        { id: "e2", from: "service:fn", to: "datastore:shared", via: "driver" },
        { id: "e3", from: "service:bc", to: "datastore:bc-db", via: "driver" },
        { id: "e4", from: "service:fn", to: "external:graph", via: "http" },
        { id: "e5", from: "service:fn", to: "external:sp", via: "http" },
      ],
    };
    const first = await layoutElkView(view);
    expect(first).toEqual(await layoutElkView(view));
    expect(first.groups?.map((g) => g.label)).toEqual(["bc", "fn"]);
    expect(first.edges.every((e) => (e.points?.length ?? 0) >= 2)).toBe(true);

    for (let i = 0; i < first.nodes.length; i++) {
      for (let j = i + 1; j < first.nodes.length; j++) {
        const a = first.nodes[i];
        const b = first.nodes[j];
        if (a === undefined || b === undefined) continue;
        const overlapX = a.x < b.x + b.width && a.x + a.width > b.x;
        const overlapY = a.y < b.y + b.height && a.y + a.height > b.y;
        expect(overlapX && overlapY).toBe(false);
      }
    }
  });
});

describe("buildMapData", () => {
  it("builds system and focused service views from examples/shop design only", async () => {
    const loaded = await loadDesign(SHOP_DESIGN);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    const data = buildMapData(loaded.design);
    expect(data.system).toBe("shop");
    expect(data.hasDiff).toBe(false);

    const sysRefs = new Set(data.views.system.nodes.map((n) => n.ref));
    expect(sysRefs).toEqual(
      new Set(["service:api", "service:web", "datastore:main", "external:sendgrid", "external:payments"]),
    );

    const apiNode = data.views.system.nodes.find((n) => n.ref === "service:api");
    const webNode = data.views.system.nodes.find((n) => n.ref === "service:web");
    expect(apiNode?.drillable).toBe(true);
    expect(webNode?.drillable).toBeUndefined();
    expect(data.views.system.edges.length).toBe(4);

    const apiView = data.views.services.api;
    expect(apiView).toBeDefined();
    if (!apiView) return;
    const compNodes = apiView.nodes.filter((n) => !n.boundary);
    const boundaryNodes = apiView.nodes.filter((n) => n.boundary);
    expect(compNodes.length).toBe(5);
    expect(boundaryNodes.length).toBe(4);
    expect(apiView.edges.length).toBe(10);

    const routesNode = compNodes.find((n) => n.ref === "component:api/routes");
    expect(routesNode?.endpoints?.length).toBe(4);
  });

  it("overlays scan diff states and evidence when diff is provided", async () => {
    const loaded = await loadDesign(SHOP_DESIGN);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    const scan = await scanRepo(SHOP, loaded.design, { programs: false });
    const diffResult = diff(loaded.design, scan);
    const data = buildMapData(loaded.design, diffResult);

    expect(data.hasDiff).toBe(true);
    expect((data.counts?.both ?? 0) > 0).toBe(true);
    expect((data.counts?.planned ?? 0) > 0).toBe(true);
    expect((data.counts?.drift ?? 0) > 0).toBe(true);

    const apiNode = data.views.system.nodes.find((n) => n.ref === "service:api");
    expect(apiNode?.state).toBe("both");
    const refund = apiNode?.endpoints?.find((e) => e.value === "POST /orders/{id}/refund");
    expect(refund?.state).toBe("planned");
  });

  it("creates an 'in' edge for datastores owned by an external", () => {
    const design: Design = {
      system: {
        asbuilt: "0.1",
        system: "demo",
        services: { app: { kind: "service", paths: ["src/**"] } },
        externals: { erp: { name: "ERP" } },
        datastores: { erpdb: { kind: "relational", in: "external:erp" } },
      },
      services: {},
    };
    const data = buildMapData(design);
    expect(data.views.system.edges).toEqual([{ id: "e0", from: "datastore:erpdb", to: "external:erp", via: "in" }]);
  });
});

describe("renderMap", () => {
  it("renders self-contained HTML with valid embedded client JS and safe JSON escaping", () => {
    const design: Design = {
      system: {
        asbuilt: "0.1",
        system: "xss-test",
        about: "</script><script>alert(1)</script>",
        services: { api: { kind: "service", paths: ["api/**"] } },
      },
      services: {},
    };

    const html = renderMap(design);
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).not.toContain("</script><script>alert(1)</script>");
    expect(html).toContain("\\u003c/script>");
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<link[^>]+href=/i);

    // Ensure embedded browser bundle parses cleanly as JS.
    expect(() => new Function(VIEWER_JS)).not.toThrow();
  });

  it("parses Prisma fields & FKs and builds an ER datastore view for examples/notes", async () => {
    const schemaText = await readFile(join(NOTES, "prisma", "schema.prisma"), "utf8");
    const models = prismaModelDetails(schemaText);
    const noteModel = models.find((m) => m.name === "Note");
    const userIdField = noteModel?.fields.find((f) => f.name === "userId");
    expect(userIdField?.fk).toBe("users.id");

    const loaded = await loadDesign(NOTES_DESIGN);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    const schemas = await readRepoSchemas(NOTES, loaded.design);
    const data = buildMapData(loaded.design, { schemas });
    const dbView = data.views.datastores.db;
    expect(dbView).toBeDefined();
    expect(dbView?.nodes.some((n) => n.kind === "table" && n.label === "notes" && (n.fields?.length ?? 0) > 0)).toBe(
      true,
    );
    const notesToUsers = dbView?.edges.find((e) => e.from === "collection:db/notes" && e.to === "collection:db/users");
    expect(notesToUsers?.fromField).toBe("userId");
    expect(notesToUsers?.toField).toBe("id");
  });

  it("collapses > 4 collection edges from one component into a datastore boundary node", () => {
    const design: Design = {
      system: {
        asbuilt: "0.1",
        system: "fanout",
        services: { api: { kind: "service", paths: ["src/**"] } },
        datastores: {
          db: {
            kind: "relational",
            collections: { t1: {}, t2: {}, t3: {}, t4: {}, t5: {} },
          },
        },
      },
      services: {
        api: {
          components: { core: { paths: ["src/**"] } },
          connections: [
            { from: "component:api/core", to: "collection:db/t1" },
            { from: "component:api/core", to: "collection:db/t2" },
            { from: "component:api/core", to: "collection:db/t3" },
            { from: "component:api/core", to: "collection:db/t4" },
            { from: "component:api/core", to: "collection:db/t5" },
          ],
        },
      },
    };
    const data = buildMapData(design);
    const apiView = data.views.services.api;
    expect(apiView?.edges).toHaveLength(1);
    expect(apiView?.edges[0]?.to).toBe("datastore:db");
    expect(apiView?.edges[0]?.tables).toEqual(["t1", "t2", "t3", "t4", "t5"]);
  });

  it("captures HTTP calls on ScanConnection and attaches target routes on http edges", async () => {
    const loaded = await loadDesign(SHOP_DESIGN);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    const scan = await scanRepo(SHOP, loaded.design, { programs: false });
    const webToApiScan = scan.connections.find((c) => c.from === "service:web" && c.to === "service:api");
    expect((webToApiScan?.calls?.length ?? 0) > 0).toBe(true);

    const data = buildMapData(loaded.design, { diff: diff(loaded.design, scan), scan });
    const webToApiEdge = data.views.system.edges.find((e) => e.from === "service:web" && e.to === "service:api");
    expect((webToApiEdge?.calls?.length ?? 0) > 0).toBe(true);
    expect(webToApiEdge?.routes).toContain("POST /orders");
  });

  it("merges parallel FKs, tags hub edges, and clusters ER layout into bands", () => {
    const schema = `
      model User {
        id Int @id
        a A[]
        b B[]
        c C[]
        d D[]
        e E[]
        created Audit[] @relation("creator")
        updated Audit[] @relation("updater")
      }
      model A { id Int @id\n userId Int\n user User @relation(fields: [userId], references: [id])\n b B[] }
      model B { id Int @id\n userId Int\n aId Int\n user User @relation(fields: [userId], references: [id])\n a A @relation(fields: [aId], references: [id]) }
      model C { id Int @id\n userId Int\n user User @relation(fields: [userId], references: [id]) }
      model D { id Int @id\n userId Int\n user User @relation(fields: [userId], references: [id]) }
      model E { id Int @id\n userId Int\n user User @relation(fields: [userId], references: [id]) }
      model Audit {
        id Int @id
        createdById Int
        updatedById Int
        creator User @relation("creator", fields: [createdById], references: [id])
        updater User @relation("updater", fields: [updatedById], references: [id])
      }
      model Isolated { id Int @id }
    `;
    const models = prismaModelDetails(schema);
    const design: Design = {
      system: {
        asbuilt: "0.1",
        system: "er-test",
        services: { app: { kind: "service", paths: ["src/**"] } },
        datastores: { db: { kind: "relational", detect: [{ package: "pkg:npm/@prisma/client" }] } },
      },
      services: {},
    };
    const schemas = {
      db: models.map((m) => ({
        table: m.table,
        model: m.name,
        fields: m.fields
          .filter((f) => f.relation === undefined)
          .map((f) => ({ name: f.name, type: f.type, ...(f.pk ? { pk: true } : {}), ...(f.fk ? { fk: f.fk } : {}) })),
        relations: m.fields.flatMap((f) =>
          f.relation?.toTable && f.relation.fields?.[0] && f.relation.references?.[0]
            ? [
                {
                  fromTable: m.table,
                  fromField: f.relation.fields[0],
                  toTable: f.relation.toTable,
                  toField: f.relation.references[0],
                },
              ]
            : [],
        ),
      })),
    };
    const data = buildMapData(design, { schemas });
    const dbView = data.views.datastores.db;
    expect(dbView).toBeDefined();
    if (!dbView) return;

    const auditToUserEdges = dbView.edges.filter(
      (e) => e.from === "collection:db/Audit" && e.to === "collection:db/User",
    );
    expect(auditToUserEdges).toHaveLength(2);
    expect(auditToUserEdges.map((e) => e.fromField).sort()).toEqual(["createdById", "updatedById"]);
    expect(auditToUserEdges.every((e) => e.hub === true)).toBe(true);

    const laid = layoutErView(dbView);
    const byRef = new Map(laid.nodes.map((n) => [n.ref, n]));
    const userNode = byRef.get("collection:db/User");
    const isoNode = byRef.get("collection:db/Isolated");
    expect(userNode && isoNode).toBeTruthy();
    if (userNode && isoNode) {
      expect(userNode.y).toBeLessThan(isoNode.y);
    }
  });

  it("parses Prisma enums & provider and traces endpoint flows & domains on examples/notes", async () => {
    const schemaWithEnum = `
      datasource db {
        provider = "postgresql"
        url = env("DATABASE_URL")
      }
      enum Role {
        USER
        ADMIN
      }
    `;
    expect(prismaProvider(schemaWithEnum)).toBe("postgresql");
    expect(prismaEnums(schemaWithEnum)).toEqual({ Role: ["USER", "ADMIN"] });

    const loaded = await loadDesign(NOTES_DESIGN);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    const extracted = await extractRepo(NOTES);
    const traced = traceFlows(loaded.design, extracted.facts);
    expect(traced.flows.length).toBeGreaterThan(0);
    expect(traced.tableImpact.notes).toBeDefined();

    const data = buildMapData(loaded.design, {
      facts: extracted.facts,
      schemas: await readRepoSchemas(NOTES, loaded.design),
    });
    expect(data.flows?.length).toBe(traced.flows.length);
    expect(data.views.datastores.db?.nodes.some((n) => n.label === "notes" && n.impact !== undefined)).toBe(true);
    const domView = buildDomainView(
      loaded.design,
      traced.flows,
      { items: new Map(), connections: new Map() },
      new Set(["db"]),
    );
    expect(domView?.nodes.some((n) => n.kind === "domain")).toBe(true);
  });

  it("extracts Prisma field-level read/write/filter, scopes by symbol, and lays out domains in a grid", async () => {
    const schema = "model Note { id Int @id\n body String\n userId Int }";
    const code = [
      "await db.note.findMany({ where: { userId: 1 }, select: { id: true, body: true } });",
      "await db.note.update({ where: { id: 1 }, data: { body: 'hi' } });",
    ].join("\n");
    const res = await prisma.extract({
      root: "/repo",
      files: ["prisma/schema.prisma", "src/a.ts"],
      read: async (f) => (f === "prisma/schema.prisma" ? schema : code),
    });
    const d0 = res.facts[0];
    const d1 = res.facts[1];
    expect(d0?.fact === "data" ? d0.fields : undefined).toEqual({ filter: ["userId"], read: ["body", "id"] });
    expect(d1?.fact === "data" ? d1.fields : undefined).toEqual({ filter: ["id"], write: ["body"] });

    const loaded = await loadDesign(NOTES_DESIGN);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const extracted = await extractRepo(NOTES);
    const tracer = await buildSymbolTracer(NOTES, extracted.files, extracted.facts);
    const traced = traceFlows(loaded.design, extracted.facts, tracer);
    const getNotes = traced.flows.find((f) => f.value === "GET /api/notes");
    expect(getNotes?.tables.every((t) => !t.ops.includes("write"))).toBe(true);

    const gridView = layoutDomainView({
      id: "domains",
      title: "Domains",
      nodes: [
        { ref: "domain:a", kind: "domain", label: "a", x: 0, y: 0, width: 200, height: 80 },
        { ref: "domain:b", kind: "domain", label: "b", x: 0, y: 0, width: 200, height: 80 },
        { ref: "domain:c", kind: "domain", label: "c", x: 0, y: 0, width: 200, height: 80 },
        { ref: "domain:d", kind: "domain", label: "d", x: 0, y: 0, width: 200, height: 80 },
        { ref: "domain:e", kind: "domain", label: "e", x: 0, y: 0, width: 200, height: 80 },
      ],
      edges: [],
    });
    const xs = new Set(gridView.nodes.map((n) => n.x));
    expect(xs.size).toBeGreaterThan(1);
  });

  it("traces ordered execution steps and Page button -> API triggers", async () => {
    const loaded = await loadDesign(NOTES_DESIGN);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const extracted = await extractRepo(NOTES);
    const tracer = await buildSymbolTracer(NOTES, extracted.files, extracted.facts);
    const traced = traceFlows(loaded.design, extracted.facts, tracer);
    const postNotes = traced.flows.find((f) => f.value === "POST /api/notes");
    expect((postNotes?.steps?.length ?? 0) > 0).toBe(true);

    const dir = await mkdtemp(join(tmpdir(), "asbuilt-page-"));
    try {
      await mkdir(join(dir, "src/app/items"), { recursive: true });
      await mkdir(join(dir, "src/app/api/items"), { recursive: true });
      await writeFile(join(dir, "package.json"), JSON.stringify({ name: "demo", dependencies: { next: "15.0.0" } }));
      await writeFile(
        join(dir, "src/app/items/page.tsx"),
        `export default function ItemsPage() {
          async function handleSave() {
            await fetch("/api/items", { method: "POST" });
          }
          return <button onClick={handleSave}>Save Item</button>;
        }`,
      );
      await writeFile(
        join(dir, "src/app/api/items/route.ts"),
        `export async function POST() { return new Response("ok"); }`,
      );
      const ext = await extractRepo(dir);
      const pgTracer = await buildSymbolTracer(dir, ext.files, ext.facts);
      const pgDesign: Design = {
        system: { asbuilt: "0.1", system: "demo", services: { web: { kind: "web", paths: ["src/**"] } } },
        services: {},
      };
      const pgTraced = traceFlows(pgDesign, ext.facts, pgTracer);
      const pageFlow = pgTraced.flows.find((f) => f.value === "GET /items");
      expect(pageFlow?.steps?.[0]).toMatchObject({
        kind: "ui",
        label: "POST /api/items",
        target: "POST /api/items",
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }

    // HOF-wrapped route + template-literal URL + file-level SDK external
    const hofDir = await mkdtemp(join(tmpdir(), "asbuilt-hof-"));
    try {
      await mkdir(join(hofDir, "prisma"), { recursive: true });
      await mkdir(join(hofDir, "src/lib"), { recursive: true });
      await mkdir(join(hofDir, "src/app/api/items/[id]/archive"), { recursive: true });
      await mkdir(join(hofDir, "src/app/items"), { recursive: true });
      await writeFile(
        join(hofDir, "package.json"),
        JSON.stringify({
          name: "hof",
          dependencies: { next: "15.0.0", "@prisma/client": "5.0.0", "@aws-sdk/client-s3": "3.0.0" },
        }),
      );
      await writeFile(join(hofDir, "prisma/schema.prisma"), "model Item { id Int @id\n archived Boolean }");
      await writeFile(
        join(hofDir, "src/lib/s3.ts"),
        `import { S3Client } from "@aws-sdk/client-s3";\nexport function uploadAsset() { return Boolean(S3Client); }`,
      );
      await writeFile(
        join(hofDir, "src/app/api/items/[id]/archive/route.ts"),
        `import { uploadAsset } from "../../../../../lib/s3";
        function withAuth(fn: unknown) { return fn; }
        function verifyPayload() { return true; }
        async function handlePost() {
          verifyPayload();
          uploadAsset();
          await db.item.update({ where: { id: 1 }, data: { archived: true } });
        }
        export const POST = withAuth(handlePost);`,
      );
      await writeFile(
        join(hofDir, "src/app/items/page.tsx"),
        `export default function Page() {
          async function onArchive(id: string) { await fetch(\`/api/items/\${id}/archive\`, { method: "POST" }); }
          return <button onClick={onArchive}>Archive</button>;
        }`,
      );
      const ext = await extractRepo(hofDir);
      const tracer = await buildSymbolTracer(hofDir, ext.files, ext.facts);
      const hofDesign: Design = {
        system: {
          asbuilt: "0.1",
          system: "hof",
          services: { web: { kind: "web", paths: ["src/**"] } },
          externals: { "aws-s3": { detect: [{ package: "pkg:npm/@aws-sdk/client-s3" }] } },
          datastores: { prisma: { kind: "relational", detect: [{ package: "pkg:npm/@prisma/client" }] } },
        },
        services: {},
      };
      const traced = traceFlows(hofDesign, ext.facts, tracer);
      const apiFlow = traced.flows.find((f) => f.value === "POST /api/items/{id}/archive");
      expect(apiFlow?.auth).toContain("withAuth");
      expect(apiFlow?.externals).toContain("external:aws-s3");
      expect(apiFlow?.steps?.some((s) => s.label === "verifyPayload")).toBe(true);
      expect(apiFlow?.steps?.some((s) => s.kind === "db" && s.target === "Item")).toBe(true);
      expect(apiFlow?.steps?.some((s) => s.kind === "external" || s.children?.some((c) => c.kind === "external"))).toBe(
        true,
      );

      const pageFlow = traced.flows.find((f) => f.value === "GET /items");
      expect(pageFlow?.steps?.[0]).toMatchObject({
        kind: "ui",
        label: "POST /api/items/{id}/archive",
        target: "POST /api/items/{id}/archive",
      });

      const html = renderMap(hofDesign, { facts: ext.facts, tracer });
      expect(html).toContain("Summary");
      expect(html).toContain("Full");
      expect(html).toContain("fc-node");
    } finally {
      await rm(hofDir, { recursive: true, force: true });
    }
  });

  it("merges reciprocal edges into bidirectional wires with combined pill labels", () => {
    const design: Design = {
      system: {
        asbuilt: "0.1",
        system: "bi-test",
        services: {
          web: { kind: "web", paths: ["web/**"] },
          api: { kind: "service", paths: ["api/**"] },
        },
        connections: [
          { from: "service:web", to: "service:api", via: "http" },
          { from: "service:api", to: "service:web", via: "queue" },
        ],
      },
      services: {},
    };
    const data = buildMapData(design);
    expect(data.views.system.edges).toHaveLength(1);
    const edge = data.views.system.edges[0];
    expect(edge?.bidirectional).toBe(true);
    expect(edge?.reverse?.via).toBe("http");
    if (edge) expect(formatEdgePill(edge)).toBe("queue ↔ http");
  });

  it("parses SQL DDL tables & FKs, multi-file/multi-line Prisma relations, and lays out edgeless ER views in a grid", async () => {
    const sqlTables = sqlTableDetails([
      `CREATE TABLE users (id UUID PRIMARY KEY, email TEXT UNIQUE NOT NULL);`,
      `CREATE TABLE orders (
        id UUID PRIMARY KEY,
        user_id UUID NOT NULL REFERENCES users(id),
        total INT
      );`,
      `ALTER TABLE orders ADD CONSTRAINT fk_org FOREIGN KEY (org_id) REFERENCES orgs(id);`,
    ]);
    const orders = sqlTables.find((t) => t.table === "orders");
    expect(orders?.relations).toContainEqual({
      fromTable: "orders",
      fromField: "user_id",
      toTable: "users",
      toField: "id",
    });
    expect(orders?.fields.find((f) => f.name === "user_id")?.fk).toBe("users.id");

    const multiPrisma = prismaSchemaDetails([
      `model User {\n  id Int @id\n  posts Post[]\n}`,
      `model Post {\n  id Int @id\n  authorId Int\n  author User @relation(\n    fields: [authorId],\n    references: [id]\n  )\n}`,
    ]);
    const post = multiPrisma.find((m) => m.name === "Post");
    expect(post?.fields.find((f) => f.name === "authorId")?.fk).toBe("User.id");

    const edgeless = layoutErView({
      id: "datastore:mongo",
      title: "mongo",
      nodes: Array.from({ length: 6 }, (_, i) => ({
        ref: `collection:mongo/c${i}`,
        kind: "collection" as const,
        label: `c${i}`,
        x: 0,
        y: 0,
        width: 200,
        height: 70,
      })),
      edges: [],
    });
    const xs = new Set(edgeless.nodes.map((n) => n.x));
    expect(xs.size).toBeGreaterThan(1);
  });
});
