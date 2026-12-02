import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { acceptRenames } from "../design/rename.ts";
import type { Diff, DiffItem } from "./diff.ts";
import { likelyRenames, type Rename } from "./renames.ts";

function route(ref: string, state: DiffItem["state"], value: string, file: string, handlers?: string[]): DiffItem {
  const endpoint =
    handlers === undefined ? { trigger: "route" as const, value } : { trigger: "route" as const, value, handlers };
  return { ref, state, evidence: [{ file, line: 1, by: "fastify" }], endpoint };
}

const diffOf = (...items: DiffItem[]): Diff => ({ items, connections: [], problems: [] });

describe("likely renames", () => {
  it("pairs a removed endpoint with new drift by their handler", () => {
    const before = diffOf(route("endpoint:api/get-a", "both", "GET /a", "a.ts", ["listA"]));
    const after = diffOf(
      { ref: "endpoint:api/get-a", state: "planned" },
      route("endpoint:api/get-b", "drift", "GET /b", "b.ts", ["listA"]),
    );
    expect(likelyRenames(before, after)).toEqual([
      {
        from: "endpoint:api/get-a",
        to: "endpoint:api/get-b",
        service: "api",
        trigger: "route",
        value: "GET /b",
        by: { handler: "listA" },
      },
    ]);
  });

  it("pairs handlers with no name only when they are the one such pair in a file", () => {
    const before = diffOf(
      route("endpoint:api/get-a", "both", "GET /a", "x.ts"),
      route("endpoint:api/get-c", "both", "GET /c", "y.ts"),
    );
    const after = diffOf(
      { ref: "endpoint:api/get-a", state: "planned" },
      { ref: "endpoint:api/get-c", state: "planned" },
      route("endpoint:api/get-b", "drift", "GET /b", "x.ts"),
      route("endpoint:api/get-d", "drift", "GET /d", "y.ts"),
      route("endpoint:api/get-e", "drift", "GET /e", "y.ts"),
    );
    expect(likelyRenames(before, after).map((r) => [r.from, r.to])).toEqual([
      ["endpoint:api/get-a", "endpoint:api/get-b"],
    ]);
  });

  it("leaves out patterns, other services, other triggers, and drift the base already had", () => {
    const before = diffOf(
      route("endpoint:api/any-admin", "both", "ANY /admin/**", "x.ts"),
      route("endpoint:api/get-a", "both", "GET /a", "y.ts"),
      route("endpoint:web/old", "drift", "GET /old", "y.ts"),
    );
    const after = diffOf(
      { ref: "endpoint:api/any-admin", state: "planned" },
      { ref: "endpoint:api/get-a", state: "planned" },
      route("endpoint:api/get-admin-x", "drift", "GET /admin/x", "x.ts"),
      route("endpoint:web/get-b", "drift", "GET /b", "y.ts"),
      { ...route("endpoint:api/schedule-a", "drift", "a", "y.ts"), endpoint: { trigger: "schedule", value: "a" } },
      route("endpoint:web/old", "drift", "GET /old", "y.ts"),
    );
    expect(likelyRenames(before, after)).toEqual([]);
  });
});

describe("accepting renames", () => {
  it("writes the new trigger and the old id, and keeps the rest of the file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "asbuilt-accept-"));
    try {
      await mkdir(join(dir, "services"));
      const text = [
        "# The API.",
        "components:",
        "  routes: { paths: [src/**] }",
        "endpoints:",
        "  - { route: GET /orders, component: routes } # the list",
        "  - id: refund",
        "    route: POST /refund",
        "    component: routes",
        "",
      ].join("\n");
      await writeFile(join(dir, "services/api.yaml"), text);
      const renames: Rename[] = [
        {
          from: "endpoint:api/get-orders",
          to: "endpoint:api/get-orders-id",
          service: "api",
          trigger: "route",
          value: "GET /orders/{id}",
          by: { handler: "list" },
        },
        {
          from: "endpoint:api/refund",
          to: "endpoint:api/x",
          service: "api",
          trigger: "route",
          value: "POST /refunds",
          by: { file: "a.ts" },
        },
        {
          from: "endpoint:api/gone",
          to: "endpoint:api/y",
          service: "api",
          trigger: "route",
          value: "GET /y",
          by: { file: "a.ts" },
        },
        {
          from: "endpoint:web/a",
          to: "endpoint:web/b",
          service: "web",
          trigger: "route",
          value: "GET /b",
          by: { file: "a.ts" },
        },
      ];
      const accepted = await acceptRenames(dir, renames);
      expect(accepted.written.map((r) => r.from)).toEqual(["endpoint:api/get-orders", "endpoint:api/refund"]);
      expect(accepted.skipped.map((s) => s.reason)).toEqual([
        "No endpoint gone in services/api.yaml.",
        "No services/web.yaml.",
      ]);
      expect(await readFile(join(dir, "services/api.yaml"), "utf8")).toBe(
        [
          "# The API.",
          "components:",
          "  routes: { paths: [src/**] }",
          "endpoints:",
          '  - { id: get-orders, route: "GET /orders/{id}", component: routes } # the list',
          "  - id: refund",
          "    route: POST /refunds",
          "    component: routes",
          "",
        ].join("\n"),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
