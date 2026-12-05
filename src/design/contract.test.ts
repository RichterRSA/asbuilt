import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Loaded, loadDesign } from "./load.ts";

const HEAD = `asbuilt: "0.1"
system: yard
services:
  planner: { kind: extension, paths: [al/**] }
  scanner: { kind: function, paths: [fn/**] }
externals:
  bc: { detect: [{ host: api.example.com }] }
datastores:
  main: { kind: relational }
connections:
`;

async function load(connections: string, files: Record<string, string> = {}): Promise<Loaded> {
  const dir = await mkdtemp(join(tmpdir(), "asbuilt-"));
  await mkdir(join(dir, "services"));
  await writeFile(join(dir, "system.yaml"), HEAD + connections);
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  return loadDesign(dir);
}

const messages = (loaded: Loaded) => (loaded.ok ? [] : loaded.problems.map((p) => `${p.file}:${p.line} ${p.message}`));

const CONTRACT = `  - from: service:scanner
    to: service:planner
    via: http
    contract:
      version: v1.0
      operations:
        "GET /api/containers":
          response:
            value:
              - containerNo: string
                slot?: string
                tags: string[]
                owner:
                  name: string
            "@odata.etag?": string
        "POST /api/scan":
          request: { containerNo: string, weight?: number }
`;

describe("contracts in a design", () => {
  it("loads a contract on an http connection", async () => {
    const loaded = await load(CONTRACT);
    expect(messages(loaded)).toEqual([]);
    expect(loaded.ok && loaded.design.system.connections?.[0]?.contract?.version).toBe("v1.0");
  });

  it("takes a contract on a connection to an external", async () => {
    const loaded = await load(
      "  - { from: service:scanner, to: external:bc, via: http, contract: { operations: { 'GET /v2.0/companies': { response: { value: any } } } } }\n",
    );
    expect(messages(loaded)).toEqual([]);
  });

  it("refuses a contract on a connection that isn't http, or isn't to a service or an external", async () => {
    const sdk = await load(
      "  - { from: service:scanner, to: service:planner, via: sdk, contract: { operations: { 'GET /a': { request: { a: string } } } } }\n",
    );
    expect(messages(sdk)).toEqual([expect.stringContaining("needs via: http")]);
    const store = await load(
      "  - { from: service:scanner, to: datastore:main, via: http, contract: { operations: { 'GET /a': { request: { a: string } } } } }\n",
    );
    expect(messages(store)).toEqual([expect.stringContaining("to a service or an external")]);
  });

  it("refuses a contract in a service file", async () => {
    const loaded = await load("  - { from: service:scanner, to: service:planner }\n", {
      "services/scanner.yaml": `components:
  main: { paths: [fn/**] }
connections:
  - from: component:scanner/main
    to: service:planner
    via: http
    contract: { operations: { "GET /a": { request: { a: string } } } }
`,
    });
    expect(messages(loaded)).toEqual([expect.stringContaining("written on a connection in system.yaml")]);
  });

  it("refuses unknown types, wildcards, empty operations and the same route twice", async () => {
    const op = (body: string) => `  - from: service:scanner
    to: service:planner
    via: http
    contract:
      operations:
${body}`;
    expect(messages(await load(op("        'GET /a': { request: { a: text } }\n")))[0]).toContain("one of string");
    expect(messages(await load(op("        'GET /a/**': { request: { a: string } }\n")))[0]).toContain("no wildcard");
    expect(messages(await load(op("        'GET /a': {}\n")))[0]).toContain("a request, a response, or both");
    expect(messages(await load(op("        'bad': { request: { a: string } }\n")))[0]).toContain(
      "An operation is a route",
    );
    expect(
      messages(
        await load(
          op("        'GET /a/{id}': { request: { a: string } }\n        'GET /a/{key}': { request: { a: string } }\n"),
        ),
      ),
    ).toEqual([expect.stringContaining("Same route as GET /a/{id}")]);
  });
});
