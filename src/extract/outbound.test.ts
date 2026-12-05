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

describe("outbound: shapes", () => {
  async function http(code: string, more: Record<string, string> = {}) {
    const result = await outbound.extract(memory({ "package.json": "{}", "src/a.ts": code, ...more }));
    return result.facts;
  }
  const only = (list: Fact[]) => {
    const found = list.find((fact) => fact.fact === "http" && fact.method !== undefined);
    if (found?.fact !== "http") throw new Error("no http fact");
    return found;
  };

  it("reads the body a call sends and the fields it uses of the answer", async () => {
    const found = only(
      await http(`export async function classify(containerNo: string) {
  const res = await fetch("https://f.example.com/api/ClassifyScan", {
    method: "POST",
    body: JSON.stringify({ containerNo, scanId: 7, urgent: true }),
  });
  const data = await res.json();
  return data.kind + data.slot;
}`),
    );
    expect(found.sent).toEqual({
      type: "object",
      properties: { containerNo: {}, scanId: { type: "number" }, urgent: { type: "boolean" } },
      required: ["containerNo", "scanId", "urgent"],
    });
    expect(found.read).toEqual({ type: "object", properties: { kind: {}, slot: {} }, required: [] });
  });

  it("reads a type or a Zod schema the answer is checked against, however it is reached", async () => {
    const chained = only(
      await http(`type Container = { containerNo: string; slot?: string };
type List = { value: Container[] };
export async function list() {
  const body = (await fetch("https://bc.example.com/api/x/containers").then((r) => r.json())) as List;
  return body;
}`),
    );
    expect(chained.read).toEqual({
      type: "object",
      properties: {
        value: {
          type: "array",
          items: {
            type: "object",
            properties: { containerNo: { type: "string" }, slot: { type: "string" } },
            required: ["containerNo"],
          },
        },
      },
      required: ["value"],
    });
    const zod = only(
      await http(
        `import { Out } from "./schema";
export async function go() { return Out.parse(await (await fetch("https://api.example.com/x")).json()); }`,
        {
          "src/schema.ts":
            'import { z } from "zod";\nexport const Out = z.object({ id: z.string(), n: z.number().int() });',
        },
      ),
    );
    expect(zod.read?.properties).toEqual({ id: { type: "string" }, n: { type: "integer" } });
  });

  it("walks the items the code loops over, and reports a body or type it can't read as unread", async () => {
    const found = await http(`export async function go(payload) {
  const res = await fetch("https://api.example.com/y", { method: "PUT", body: JSON.stringify(payload) });
  const data = await res.json();
  for (const item of data.value) console.log(item.id, item.name);
  return data.next;
}`);
    expect(only(found).read).toEqual({
      type: "object",
      properties: {
        value: { type: "array", items: { type: "object", properties: { id: {}, name: {} }, required: [] } },
        next: {},
      },
      required: [],
    });
    expect(found.filter((fact) => fact.fact === "unread")).toMatchObject([
      { kind: "shape", detail: "body sent of PUT https://api.example.com/y" },
    ]);
  });
});
