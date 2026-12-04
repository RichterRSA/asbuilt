import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { changeReport, report } from "../cli.ts";
import type { Design } from "../design/check.ts";
import type { Coverage } from "../extract/extractor.ts";
import type { Fact } from "../facts/fact.ts";
import { buildSymbolTracer } from "../map/trace-symbols.ts";
import { enrichBlindCalls } from "./blind-report.ts";
import { diff } from "./diff.ts";
import { extractRepo } from "./run.ts";
import { buildScan } from "./scan.ts";

function baseDesign(services: Design["system"]["services"]): Design {
  return {
    system: { asbuilt: "0.1", system: "test", services },
    services: {},
  };
}

describe("blind-spot detection", () => {
  it("detects unexplained start roots (including cycles), ignores tests & libraries, and filters small scripts", () => {
    const design = baseDesign({
      worker: { kind: "worker", paths: ["worker/**"] },
      api: { kind: "service", paths: ["api/**"] },
      shared: { kind: "library", paths: ["shared/**"] },
    });
    const files = [
      "worker/src/main.ts",
      "worker/src/a.ts",
      "worker/src/b.ts",
      "worker/src/main.test.ts",
      "api/src/routes.ts",
      "api/scripts/db-types.ts",
      "shared/src/index.ts",
    ];
    const facts: Fact[] = [
      { fact: "import", to: "worker/src/a.ts", at: { file: "worker/src/main.ts", line: 1 }, by: "imports" },
      { fact: "import", to: "worker/src/b.ts", at: { file: "worker/src/a.ts", line: 1 }, by: "imports" },
      { fact: "import", to: "worker/src/a.ts", at: { file: "worker/src/b.ts", line: 1 }, by: "imports" },
      { fact: "import", to: "worker/src/main.ts", at: { file: "worker/src/main.test.ts", line: 1 }, by: "imports" },
      { fact: "route", method: "GET", path: "/health", at: { file: "api/src/routes.ts", line: 1 }, by: "express" },
    ];
    const covers: Coverage[] = [
      { kind: "import", root: "worker/", by: "imports" },
      { kind: "import", root: "api/", by: "imports" },
      { kind: "import", root: "shared/", by: "imports" },
    ];
    const lines = {
      "worker/src/main.ts": 100,
      "worker/src/a.ts": 120,
      "worker/src/b.ts": 80,
      "worker/src/main.test.ts": 500,
      "api/src/routes.ts": 900,
      "api/scripts/db-types.ts": 40,
      "shared/src/index.ts": 300,
    };

    const scan = buildScan(design, files, facts, covers, lines);
    expect(scan.services.worker?.blind).toMatchObject({
      lines: 300,
      reachableLines: 0,
      coverage: 0,
      roots: [{ file: "worker/src/main.ts", files: 3, lines: 300 }],
    });
    expect(scan.services.api?.blind).toBeUndefined();
    expect(scan.services.shared?.blind).toBeUndefined();
  });

  it("ignores testing/ folders, counts only uncovered lines on roots, and skips cross-service libraries", () => {
    const design = baseDesign({
      app: { kind: "service", paths: ["app/**"] },
      pkg: { kind: "service", paths: ["pkg/**"] },
    });
    const files = [
      "app/src/routes.ts",
      "app/src/shared.ts",
      "app/src/cli.ts",
      "app/src/testing/e2e.ts",
      "pkg/src/index.ts",
    ];
    const facts: Fact[] = [
      { fact: "route", method: "GET", path: "/ok", at: { file: "app/src/routes.ts", line: 1 }, by: "express" },
      { fact: "import", to: "app/src/shared.ts", at: { file: "app/src/routes.ts", line: 2 }, by: "imports" },
      { fact: "import", to: "app/src/shared.ts", at: { file: "app/src/cli.ts", line: 1 }, by: "imports" },
      { fact: "import", to: "pkg/src/index.ts", at: { file: "app/src/routes.ts", line: 3 }, by: "imports" },
    ];
    const covers: Coverage[] = [
      { kind: "import", root: "app/", by: "imports" },
      { kind: "import", root: "pkg/", by: "imports" },
    ];
    const lines = {
      "app/src/routes.ts": 100,
      "app/src/shared.ts": 900,
      "app/src/cli.ts": 40,
      "app/src/testing/e2e.ts": 500,
      "pkg/src/index.ts": 400,
    };
    const scan = buildScan(design, files, facts, covers, lines);
    expect(scan.services.app?.blind).toBeUndefined();
    expect(scan.services.pkg?.blind).toBeUndefined();
  });

  it("detects hybrid uncovered subsystems when an explained service has low coverage", () => {
    const design = baseDesign({ api: { kind: "service", paths: ["api/**"] } });
    const files = ["api/src/main.ts", "api/src/routes.ts", "api/src/ws/server.ts", "api/src/ws/handlers.ts"];
    const facts: Fact[] = [
      { fact: "import", to: "api/src/routes.ts", at: { file: "api/src/main.ts", line: 1 }, by: "imports" },
      { fact: "import", to: "api/src/ws/server.ts", at: { file: "api/src/main.ts", line: 2 }, by: "imports" },
      { fact: "import", to: "api/src/ws/handlers.ts", at: { file: "api/src/ws/server.ts", line: 1 }, by: "imports" },
      { fact: "route", method: "GET", path: "/ok", at: { file: "api/src/routes.ts", line: 5 }, by: "express" },
    ];
    const covers: Coverage[] = [{ kind: "import", root: "api/", by: "imports" }];
    const lines = {
      "api/src/main.ts": 50,
      "api/src/routes.ts": 50,
      "api/src/ws/server.ts": 100,
      "api/src/ws/handlers.ts": 200,
    };

    const scan = buildScan(design, files, facts, covers, lines);
    expect(scan.services.api?.blind?.roots).toEqual([{ file: "api/src/ws/server.ts", files: 2, lines: 300 }]);
  });

  it("detects unread languages unless a custom extractor program covers them", () => {
    const design = baseDesign({
      desktop: { kind: "service", paths: ["desktop/**"] },
      custom: { kind: "service", paths: ["custom/**"] },
    });
    const files = ["desktop/src/main.rs", "custom/src/main.rs"];
    const facts: Fact[] = [
      {
        fact: "route",
        method: "GET",
        path: "/ping",
        at: { file: "custom/src/main.rs", line: 1 },
        by: "rust-extractor",
      },
    ];
    const covers: Coverage[] = [{ kind: "route", root: "custom/", by: "rust-extractor" }];
    const lines = { "desktop/src/main.rs": 250, "custom/src/main.rs": 250 };

    const scan = buildScan(design, files, facts, covers, lines);
    expect(scan.services.desktop?.blind?.unreadCode).toEqual([{ language: "Rust", files: 1, lines: 250 }]);
    expect(scan.services.custom?.blind).toBeUndefined();
  });

  it("enriches parameter-based unread calls with caller counts and formats CLI reports", async () => {
    const dir = await mkdtemp(join(tmpdir(), "asbuilt-blind-"));
    try {
      await mkdir(join(dir, "web/src"), { recursive: true });
      await writeFile(join(dir, "package.json"), "{}");
      await writeFile(
        join(dir, "web/src/api.ts"),
        "export function callApi(path: string) {\n  return fetch(path);\n}\n",
      );
      await writeFile(
        join(dir, "web/src/users.ts"),
        'import { callApi } from "./api";\nexport function loadUsers() { return callApi("/users"); }\n',
      );
      await writeFile(
        join(dir, "web/src/orders.ts"),
        'import { callApi } from "./api";\nimport { missing } from "./nope";\nexport function loadOrders() { return callApi("/orders"); }\n',
      );

      const ext = await extractRepo(dir);
      const tracer = await buildSymbolTracer(dir, ext.files, ext.facts);
      const design = baseDesign({ web: { kind: "web", paths: ["web/**"] } });
      const scan = buildScan(design, ext.files, ext.facts, ext.covers, ext.lines);
      enrichBlindCalls(scan.services, tracer);

      const blind = scan.services.web?.blind;
      expect(blind?.unreadCalls?.[0]).toMatchObject({
        file: "web/src/api.ts",
        line: 2,
        reason: "parameter",
        fn: "callApi",
        param: "path",
        callers: 2,
      });
      expect(blind?.unresolvedImports).toEqual({ count: 1, examples: ["./nope"] });

      const text = report(diff(design, scan), false, scan);
      expect(text).toContain("What asbuilt couldn't see (warning only)");
      expect(text).toContain("reached from 2 calls");
      expect(text).toContain("1 unresolved imports");

      expect(blind).toBeDefined();
      if (blind !== undefined) {
        const md = changeReport(
          { drift: [], built: [], removed: [], resolved: [], problems: [], renames: [] },
          { ref: "main", commit: "abc1234", designed: true },
          true,
          { web: blind },
        );
        expect(md).toContain("**What asbuilt couldn't see**");
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
