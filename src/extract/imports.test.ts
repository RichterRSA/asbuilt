import { describe, expect, it } from "vitest";
import type { ExtractInput } from "./extractor.ts";
import { imports, packageName } from "./imports.ts";

function memory(files: Record<string, string>): ExtractInput {
  return { root: "/repo", files: Object.keys(files).sort(), read: async (file) => files[file] ?? "" };
}

describe("imports", () => {
  it("resolves relative imports, workspace packages and other packages", async () => {
    const result = await imports.extract(
      memory({
        "package.json": "{}",
        "apps/api/package.json": JSON.stringify({ name: "@x/api" }),
        "packages/proto/package.json": JSON.stringify({ name: "@x/proto" }),
        "apps/api/src/db/index.ts": "",
        "apps/api/src/config.ts": "",
        "apps/api/src/main.ts": [
          'import { db } from "./db";',
          'import type { Config } from "./config.js";',
          'import { Frame } from "@x/proto/frames";',
          'import webpush from "web-push";',
          'import { readFile } from "node:fs/promises";',
          'import path from "path";',
          'export * from "./missing.ts";',
          'const z = require("zod");',
          'const later = await import("@scope/pkg/sub");',
        ].join("\n"),
      }),
    );
    expect(
      result.facts.map((fact) =>
        "to" in fact
          ? `import ${fact.to}`
          : fact.fact === "unread"
            ? `unread ${fact.detail}`
            : `${fact.fact} ${String(fact.package)}`,
      ),
    ).toEqual([
      "import apps/api/src/db/index.ts",
      "import apps/api/src/config.ts",
      "import packages/proto/package.json",
      "package pkg:npm/web-push",
      "unread ./missing.ts",
      "package pkg:npm/zod",
      "package pkg:npm/@scope/pkg",
    ]);
    expect(result.covers.map((cover) => `${cover.kind} ${cover.root}`)).toEqual([
      "import apps/api/",
      "package apps/api/",
      "import packages/proto/",
      "package packages/proto/",
    ]);
  });

  it("resolves path aliases of the file's own package, and leaves out a prefixed one that names no file", async () => {
    const result = await imports.extract(
      memory({
        "api/package.json": JSON.stringify({ name: "api" }),
        "api/jsconfig.json": '{ "compilerOptions": { "paths": { "*": ["*", "node_modules/*"], "~/*": ["./*"] } } }',
        "api/server/routes/index.js": "",
        "api/server/index.js": [
          "const routes = require('~/server/routes');",
          "const gone = require('~/server/missing');",
          "const express = require('express');",
          "const config = require('server/routes');",
        ].join("\n"),
        "web/package.json": JSON.stringify({ name: "web" }),
        "web/a.js": "import x from '~/server/routes';",
      }),
    );
    expect(
      result.facts.map((fact) =>
        "to" in fact
          ? `import ${fact.to}`
          : fact.fact === "unread"
            ? `unread ${fact.detail}`
            : `${fact.fact} ${String(fact.package)}`,
      ),
    ).toEqual([
      "import api/server/routes/index.js",
      "unread ~/server/missing",
      "package pkg:npm/express",
      "import api/server/routes/index.js",
      "package pkg:npm/~",
    ]);
  });

  it("names packages without their subpaths", () => {
    expect(packageName("@a/b/c")).toBe("@a/b");
    expect(packageName("lodash/fp")).toBe("lodash");
  });
});
