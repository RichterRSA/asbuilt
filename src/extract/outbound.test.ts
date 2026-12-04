import { describe, expect, it } from "vitest";
import type { Fact } from "../facts/fact.ts";
import type { ExtractInput } from "./extractor.ts";
import { outbound } from "./outbound.ts";

function memory(files: Record<string, string>): ExtractInput {
  return { root: "/repo", files: Object.keys(files).sort(), read: async (file) => files[file] ?? "" };
}

function show(fact: Fact): string {
  if (fact.fact === "env") return `env ${fact.name} @${fact.at.line}`;
  if (fact.fact === "unread") {
    const param = fact.fn !== undefined && fact.param !== undefined ? ` ${fact.fn}(${fact.param})` : "";
    return `unread ${fact.reason ?? ""}${param} ${fact.detail} @${fact.at.line}`;
  }
  if (fact.fact !== "http") return fact.fact;
  const url = "literal" in fact.url ? fact.url.literal : `$${String(fact.url.env)}${fact.url.path ?? ""}`;
  return `${fact.method ?? "-"} ${url} @${fact.at.line}`;
}

async function facts(code: string) {
  const result = await outbound.extract(memory({ "package.json": "{}", "src/a.ts": code }));
  return result.facts.map(show);
}

describe("outbound", () => {
  it("leaves out test files", async () => {
    const files = {
      "package.json": "{}",
      "src/a.ts": 'fetch("https://api.stripe.com/v1");',
      "src/a.test.ts": 'fetch("https://pastebin.com/x");',
      "src/__mocks__/b.ts": "process.env.MOCK_URL;",
    };
    const result = await outbound.extract(memory(files));
    expect(result.facts.map(show)).toEqual(["GET https://api.stripe.com/v1 @1"]);
  });

  it("reads fetch URLs the file states", async () => {
    const code = [
      'const API = "https://api.github.com";',
      "function f(path: string, url: string) {",
      '  fetch("https://example.com/a", { method: "post" });',
      `  fetch(\`\${API}/repos/\${path}\`);`,
      "  fetch(API + path);",
      `  fetch(\`\${process.env.PAY_URL}/charges\`);`,
      "  fetch(url);",
      `  fetch(\`\${config.erp.url}\${path}\`);`,
      "}",
      'function client(base = "https://api.example.org") {}',
      'const SCOPE = "https://x.example.com/.default offline_access";',
    ].join("\n");
    expect(await facts(code)).toEqual([
      "- https://api.github.com @1",
      "- https://api.example.org @10",
      "POST https://example.com/a @3",
      "GET https://api.github.com/repos/{} @4",
      "GET https://api.github.com{} @5",
      "GET $PAY_URL/charges @6",
      "env PAY_URL @6",
      "unread parameter f(url) fetch(url) @7",
      "unread dynamic fetch(`${config.erp.url}${path}`) @8",
    ]);
  });

  it("reads environment variables, and in a config module the upper-case names on any object", async () => {
    const direct = [
      "const a = process.env.A_URL;",
      'const b = process.env["B_KEY"];',
      "const c = import.meta.env.C_KEY;",
    ];
    expect(await facts(direct.join("\n"))).toEqual(["env A_URL @1", "env B_KEY @2", "env C_KEY @3"]);
    expect(await facts("const env = load();\nconst c = other.C_VALUE;")).toEqual([]);
    const config = [
      "export function load(e: NodeJS.ProcessEnv) {",
      "  const schema = z.object({ ERP_URL: z.string(), port: z.number() });",
      "  return e.FELIX_TOKEN;",
      "}",
    ];
    expect(await facts(config.join("\n"))).toEqual(["env ERP_URL @2", "env FELIX_TOKEN @3"]);
  });
});
