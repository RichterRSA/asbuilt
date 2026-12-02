import { describe, expect, it } from "vitest";
import type { ExtractInput } from "../extractor.ts";
import { parseJsonc, readAliases, resolveImport } from "./resolve.ts";

function memory(files: Record<string, string>): ExtractInput {
  return { root: "/repo", files: Object.keys(files).sort(), read: async (file) => files[file] ?? "" };
}

const KNOWN = new Set(["api/src/db/index.ts", "api/src/config.ts", "api/lib/log.js", "api/main.ts"]);

describe("resolveImport", () => {
  it("finds a relative import by extension or folder index, inside the repository only", () => {
    expect(resolveImport("api/src/x.ts", "./db", KNOWN)).toBe("api/src/db/index.ts");
    expect(resolveImport("api/src/x.ts", "./config.js", KNOWN)).toBe("api/src/config.ts");
    expect(resolveImport("api/main.ts", "../../outside", KNOWN)).toBeUndefined();
    expect(resolveImport("api/main.ts", "express", KNOWN)).toBeUndefined();
  });

  it("reads aliases from a tsconfig with comments, following a relative extends", async () => {
    const aliases = await readAliases(
      memory({
        "api/tsconfig.json": '{ "extends": "./tsconfig.base", /* the base has the paths */ }',
        "api/tsconfig.base.json": [
          "{",
          '  "compilerOptions": {',
          '    "baseUrl": "src", // relative to this file',
          '    "paths": { "@/*": ["./*"], "@log": ["../lib/log.js"], "@/db/*": ["db/*"], },',
          "  },",
          "}",
        ].join("\n"),
      }),
      "api/",
    );
    expect(resolveImport("api/main.ts", "@/config", KNOWN, aliases)).toBe("api/src/config.ts");
    expect(resolveImport("api/main.ts", "@/db", KNOWN, aliases)).toBe("api/src/db/index.ts");
    expect(resolveImport("api/main.ts", "@log", KNOWN, aliases)).toBe("api/lib/log.js");
    expect(resolveImport("api/main.ts", "@logger", KNOWN, aliases)).toBeUndefined();
  });

  it("has no aliases without a config, or with one that isn't JSON", async () => {
    expect(await readAliases(memory({}), "api/")).toEqual([]);
    expect(await readAliases(memory({ "api/jsconfig.json": "{ nope" }), "api/")).toEqual([]);
  });
});

describe("parseJsonc", () => {
  it("leaves comment-like text inside strings alone", () => {
    expect(parseJsonc('{ "a": "http://x/*y*/", // note\n "b": "\\"//\\"", }')).toEqual({
      a: "http://x/*y*/",
      b: '"//"',
    });
  });
});
