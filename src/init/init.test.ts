import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../cli.ts";
import { suffixed } from "../design/ids.ts";
import { loadDesign } from "../design/load.ts";
import type { Fact } from "../facts/fact.ts";
import { diff } from "../scan/diff.ts";
import { scanRepo } from "../scan/run.ts";
import { addDrift } from "./add.ts";
import { appRoots, appsOf } from "./apps.ts";
import { addToItem, appendItem, insertEntry } from "./edit.ts";
import { storeKindFromPackage, viaOfExternal } from "./guess.ts";
import { externalIdFromEnv, externalIdFromHost, serviceId, storeIdFromEnv, storeIdFromPackage } from "./names.ts";
import { draftOutside } from "./outside.ts";
import { draftRepos, initRepo } from "./run.ts";
import { sdkExternal } from "./sdks.ts";

const EXAMPLES = join(import.meta.dirname, "..", "..", "examples");
const dirs: string[] = [];
const scratch = async () => {
  const dir = await mkdtemp(join(tmpdir(), "asbuilt-init-"));
  dirs.push(dir);
  return dir;
};
afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function driftOf(root: string, design: string) {
  const loaded = await loadDesign(design);
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.problems));
  const result = diff(loaded.design, await scanRepo(root, loaded.design, { programs: false }));
  const found = [...result.items, ...result.connections].filter((item) => item.state === "drift");
  return { drift: found.map((item) => item.ref), problems: result.problems };
}

async function loaded(dir: string) {
  const result = await loadDesign(dir);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.design;
}

describe("init on each example", async () => {
  const names = await readdir(EXAMPLES);
  it.each(names)("%s drafts a design with no drift and no problems", async (name) => {
    const dir = await scratch();
    await initRepo(join(EXAMPLES, name), dir);
    expect(await driftOf(join(EXAMPLES, name), dir)).toEqual({ drift: [], problems: [] });
  });

  it("writes the same bytes twice", async () => {
    const [a, b] = [await scratch(), await scratch()];
    await initRepo(join(EXAMPLES, "shop"), a);
    await initRepo(join(EXAMPLES, "shop"), b);
    for (const file of ["system.yaml", "services/api.yaml", "services/web.yaml"]) {
      expect(await readFile(join(a, file), "utf8")).toBe(await readFile(join(b, file), "utf8"));
    }
  });

  it("drafts the style of a small design", async () => {
    const dir = await scratch();
    await initRepo(join(EXAMPLES, "functions"), dir);
    expect(await readFile(join(dir, "system.yaml"), "utf8")).toMatchSnapshot();
    expect(await readFile(join(dir, "services", "functions.yaml"), "utf8")).toMatchSnapshot();
  });

  it("drafts a contract in the style of the designs", async () => {
    const dir = await scratch();
    await initRepo(join(EXAMPLES, "shop"), dir);
    expect(await readFile(join(dir, "system.yaml"), "utf8")).toMatchSnapshot();
  });
});

describe("the command", () => {
  it("refuses a folder that has a design, and writes nothing", async () => {
    const dir = await scratch();
    await writeFile(join(dir, "system.yaml"), "x: 1\n");
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await main(["init", join(EXAMPLES, "notes"), "--design", dir])).toBe(2);
    expect(error.mock.calls.flat().join("\n")).toContain("already exists");
    expect(await readdir(dir)).toEqual(["system.yaml"]);
  });

  it("refuses --add where there is no design", async () => {
    const dir = await scratch();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await main(["init", join(EXAMPLES, "notes"), "--design", dir, "--add"])).toBe(2);
  });
});

describe("names", () => {
  it("makes ids from env names, packages and hosts", () => {
    expect(storeIdFromEnv("ORDERS_DB_URL")).toBe("orders");
    expect(storeIdFromEnv("STORAGE_CONNECTION_STRING")).toBe("storage");
    expect(storeIdFromEnv("MONGO_URL")).toBe("mongo");
    expect(storeIdFromEnv("URL")).toBe("url");
    expect(externalIdFromEnv("PAYMENTS_BASE_URL")).toBe("payments");
    expect(externalIdFromEnv("Tracker Setup.Carrier Api Url")).toBe("carrier");
    expect(storeIdFromPackage("pkg:npm/@prisma/client")).toBe("prisma");
    expect(storeIdFromPackage("pkg:npm/mongodb")).toBe("mongodb");
    expect(storeIdFromPackage("pkg:generic/acme/parcels")).toBe("parcels-tables");
    expect(externalIdFromHost("api.stripe.com")).toBe("stripe");
    expect(externalIdFromHost("service.example.co.uk")).toBe("example");
    expect(externalIdFromHost("vision.cognitiveservices.azure.com")).toBe("cognitiveservices");
    expect(externalIdFromHost("graph.microsoft.com")).toBe("graph");
    expect(externalIdFromHost("www.googleapis.com")).toBe("googleapis");
    expect(serviceId("apps/web-app/", "root")).toBe("web-app");
    expect(serviceId("", "My App")).toBe("my-app");
  });

  it("shortens an id with a suffix as it does a made id", () => {
    const long = "get-api-convos-parent-conversation-id-subagents-thread-id-tasks";
    expect(suffixed("get-orders", "api")).toBe("get-orders-api");
    expect(suffixed(long, "packages")).toMatch(/^get-api-convos-parent-conversation-id-subagents-thread-[0-9a-f]{8}$/);
    expect(suffixed(long, "packages")).not.toBe(suffixed(long, "api"));
  });
});

describe("apps", () => {
  const fact = (file: string, by: string): Fact => ({ fact: "import", to: "x.ts", at: { file, line: 1 }, by });
  it("counts a root as an app only for the facts of the extractors that cover it", () => {
    const covers = [
      { kind: "import" as const, root: "", by: "python" },
      { kind: "import" as const, root: "api/", by: "imports" },
      { kind: "import" as const, root: "web/", by: "imports" },
    ];
    expect(appRoots([fact("api/a.ts", "imports"), fact("config/b.js", "imports")], covers)).toEqual(["api/"]);
    expect(appRoots([fact("api/a.ts", "imports"), fact("tools/c.py", "python")], covers)).toEqual([""]);
  });

  it("puts a library one app uses in that app, and keeps one several apps use apart", () => {
    const imports = (file: string, to: string): Fact => ({ fact: "import", to, at: { file, line: 1 }, by: "imports" });
    const roots = ["api/", "web/", "packages/db/", "packages/server/", "packages/types/"];
    const covers = roots.map((root) => ({ kind: "import" as const, root, by: "imports" }));
    const facts = [
      imports("api/main.ts", "packages/server/package.json"),
      imports("packages/server/a.ts", "packages/db/package.json"),
      imports("packages/db/a.ts", "packages/types/package.json"),
      imports("api/main.ts", "packages/types/package.json"),
      imports("web/app.ts", "packages/types/package.json"),
      imports("packages/types/index.ts", "packages/types/ids.ts"),
      imports("config/x.js", "packages/db/package.json"),
    ];
    expect(appsOf(facts, covers)).toEqual([
      { root: "api/", libraries: ["packages/db/", "packages/server/"] },
      { root: "packages/types/", libraries: [] },
      { root: "web/", libraries: [] },
    ]);
  });
});

describe("guesses", () => {
  it("guesses a datastore's kind from its client", () => {
    expect(storeKindFromPackage("pkg:npm/@prisma/client")).toBe("relational");
    expect(storeKindFromPackage("pkg:npm/mongodb")).toBe("document");
    expect(storeKindFromPackage("pkg:pypi/azure-data-tables")).toBe("key-value");
    expect(storeKindFromPackage("pkg:npm/@azure/storage-blob")).toBe("blob");
    expect(storeKindFromPackage("pkg:npm/@azure/service-bus")).toBe("queue");
    expect(storeKindFromPackage("pkg:generic/acme/app")).toBe("relational");
    expect(storeKindFromPackage("pkg:npm/unknown")).toBe("other");
  });

  it("guesses how a connection to an external is made", () => {
    expect(viaOfExternal([{ host: "a.example" }])).toBe("http");
    expect(viaOfExternal([{ package: "pkg:npm/stripe" }])).toBe("sdk");
    expect(viaOfExternal([{ package: "pkg:generic/a/b" }])).toBe("other");
  });
});

describe("the SDK list", () => {
  it("names the services of known SDKs, and not datastore clients", () => {
    expect(sdkExternal("pkg:npm/stripe")).toBe("stripe");
    expect(sdkExternal("pkg:pypi/anthropic")).toBe("anthropic");
    expect(sdkExternal("pkg:npm/@sendgrid/mail")).toBe("sendgrid");
    expect(sdkExternal("pkg:npm/@aws-sdk/client-ses")).toBe("aws-ses");
    expect(sdkExternal("pkg:npm/@azure/msal-node")).toBe("microsoft-identity");
    expect(sdkExternal("pkg:pypi/azure-ai-textanalytics")).toBe("azure-ai-textanalytics");
    expect(sdkExternal("pkg:npm/@sentry/node")).toBe("sentry");
    expect(sdkExternal("pkg:npm/@google-cloud/storage")).toBeUndefined();
    expect(sdkExternal("pkg:npm/fastify")).toBeUndefined();
    expect(sdkExternal("pkg:npm/stripe-mock-helper")).toBeUndefined();
  });
});

describe("a URL from an environment variable named for a service", () => {
  it("points that service at it, not a new external", () => {
    const at = { file: "web/app/page.ts", line: 3 };
    const facts: Fact[] = [
      { fact: "http", method: "GET", url: { env: "API_BASE_URL", path: "/orders" }, at, by: "t" },
      { fact: "http", method: "GET", url: { env: "MAPS_URL" }, at, by: "t" },
    ];
    const outside = draftOutside(facts, ["api", "web"]);
    expect(outside.services).toEqual({ api: [{ env: "API_BASE_URL" }] });
    expect(outside.externals).toEqual({ maps: { detect: [{ env: "MAPS_URL" }] } });
  });
});

describe("one system, one external", () => {
  const at = { file: "api/src/clients.ts", line: 2 };
  it("puts a host a listed service answers on with its SDK, or names it for the service", () => {
    const facts: Fact[] = [
      { fact: "package", package: "pkg:pypi/msal", at, by: "t" },
      { fact: "http", method: "POST", url: { literal: "https://login.microsoftonline.com/x/token" }, at, by: "t" },
      { fact: "http", method: "POST", url: { literal: "https://api.stripe.com/v1/charges" }, at, by: "t" },
      { fact: "http", method: "GET", url: { literal: "https://api.carrier.example/track" }, at, by: "t" },
    ];
    expect(draftOutside(facts).externals).toEqual({
      carrier: { detect: [{ host: "api.carrier.example" }] },
      "microsoft-identity": { detect: [{ package: "pkg:pypi/msal" }, { host: "login.microsoftonline.com" }] },
      stripe: { detect: [{ host: "api.stripe.com" }] },
    });
  });

  it("makes one external of a domain's hosts, and one datastore of Mongoose and its driver", () => {
    const facts: Fact[] = [
      { fact: "http", method: "GET", url: { literal: "https://api.github.com/repos" }, at, by: "t" },
      { fact: "http", method: "GET", url: { literal: "https://github.com/login/oauth" }, at, by: "t" },
      { fact: "data", store: { package: "pkg:npm/mongoose" }, collection: "users", op: "read", at, by: "t" },
      { fact: "data", store: { package: "pkg:npm/mongodb" }, collection: "jobs", op: "write", at, by: "t" },
    ];
    const outside = draftOutside(facts);
    expect(outside.externals).toEqual({ github: { detect: [{ host: "api.github.com" }, { host: "github.com" }] } });
    expect(outside.datastores).toEqual({
      mongodb: {
        kind: "document",
        detect: [{ package: "pkg:npm/mongodb" }, { package: "pkg:npm/mongoose" }],
        collections: { jobs: {}, users: {} },
      },
    });
  });

  it("counts Microsoft's own apps as part of Business Central", () => {
    const facts: Fact[] = [
      { fact: "package", package: "pkg:generic/microsoft/system-application", at, by: "al" },
      { fact: "package", package: "pkg:generic/acme/shipping-base", at, by: "al" },
    ];
    expect(draftOutside(facts).externals).toEqual({
      "business-central": {
        name: "Microsoft Dynamics 365 Business Central",
        detect: [{ package: "pkg:generic/microsoft/system-application" }],
      },
      "shipping-base": { detect: [{ package: "pkg:generic/acme/shipping-base" }] },
    });
  });

  it("names the Functions host's own storage", () => {
    expect(storeIdFromEnv("AzureWebJobsStorage")).toBe("function-storage");
  });
});

describe("collisions", () => {
  it("gives two externals that make the same id different ones", async () => {
    const root = await scratch();
    const code = 'fetch("https://api.acme.com/v1");\nfetch("https://api.acme.io/v1");\n';
    await writeFile(join(root, "package.json"), '{"name":"x"}');
    await writeFile(join(root, "a.ts"), code);
    const dir = await scratch();
    const { design } = await initRepo(root, dir);
    expect(Object.keys(design.system.externals ?? {})).toEqual(["acme", "api-acme-io"]);
    expect(await driftOf(root, dir)).toEqual({ drift: [], problems: [] });
  });
});

describe("edits", () => {
  it("appends a line and leaves the rest of the text alone", () => {
    const source = "a: 1 # one\nendpoints:\n  - { route: GET /a, component: x } # note\n  # end\nb: 2\n";
    const out = appendItem(source, "endpoints", { route: "GET /b", component: "x" });
    expect(out).toBe(
      "a: 1 # one\nendpoints:\n  - { route: GET /a, component: x } # note\n  - { route: GET /b, component: x }\n  # end\nb: 2\n",
    );
  });

  it("adds an entry under a nested map, or makes the map", () => {
    const source = "datastores:\n  db:\n    kind: relational\n    collections:\n      A: {} # a\n";
    expect(insertEntry(source, ["datastores", "db", "collections"], "B", {})).toBe(`${source}      B: {}\n`);
    expect(insertEntry("a: 1\n", ["externals"], "x", { detect: [{ host: "h" }] })).toBe(
      "a: 1\n\nexternals:\n  x:\n    detect: [{ host: h }]\n",
    );
  });
});

describe("--add", () => {
  it("adds the drift, keeps what is there, and adds nothing the second time", async () => {
    const root = await scratch();
    await cp(join(EXAMPLES, "shop"), root, { recursive: true });
    const dir = join(root, "docs", "design");
    const api = join(dir, "services", "api.yaml");
    const comment = "# kept: the API\n";
    const before = await readFile(api, "utf8");
    await writeFile(api, comment + before);

    const added = await addDrift(root, dir, await loaded(dir), { programs: false });
    expect(added.items).toContain("endpoint:api/post-admin-reindex");
    expect(added.items).toContain("external:fx-rates");
    const after = await readFile(api, "utf8");
    expect(after.startsWith(comment)).toBe(true);
    for (const line of before.split("\n")) expect(after).toContain(line);
    expect((await driftOf(root, dir)).drift).toEqual([]);

    const second = await addDrift(root, dir, await loaded(dir), { programs: false });
    expect(second.items).toEqual([]);
    expect(await readFile(api, "utf8")).toBe(after);
  });

  it("makes a component for a route whose file is in none", async () => {
    const root = await scratch();
    await mkdir(join(root, "src", "a"), { recursive: true });
    await writeFile(join(root, "package.json"), '{"name":"x","dependencies":{"fastify":"5.0.0"}}');
    await writeFile(join(root, "src", "a", "x.ts"), 'app.get("/a", async () => 1);\n');
    const dir = join(root, "docs", "design");
    await initRepo(root, dir);
    await mkdir(join(root, "src", "b"));
    await writeFile(join(root, "src", "b", "y.ts"), 'app.get("/b", async () => 1);\n');
    const added = await addDrift(root, dir, await loaded(dir), { programs: false });
    expect(added.items).toEqual(["component:x/b", "endpoint:x/get-b"]);
    expect((await driftOf(root, dir)).drift).toEqual([]);
  });
});

describe("contracts", () => {
  const CONTRACTS = join(EXAMPLES, "contracts");
  const roots = [join(CONTRACTS, "bc"), join(CONTRACTS, "func-py"), join(CONTRACTS, "func-node")];
  const ROUTE = "GET /api/harbourline/yard/v1.0/companies({companyId})/containers";
  const response = {
    "@odata.context?": "string",
    value: [{ "@odata.etag?": "string", containerNo: "string", slot: "string", kind: "string" }],
  };

  it("drafts a contract on an http connection from the receiver's shapes and the version it states", async () => {
    const { design } = await draftRepos(roots);
    const connections = design.system.connections ?? [];
    const found = connections.filter((connection) => connection.contract !== undefined);
    expect(found.map((connection) => `${connection.from} ${connection.to}`)).toEqual([
      "service:func-node service:yard-planner",
      "service:func-py service:yard-planner",
    ]);
    for (const connection of found) {
      expect(connection.contract).toEqual({ version: "v1.0", operations: { [ROUTE]: { response } } });
    }
    // The call to the external has no route of its own to draft from.
    expect(connections.find((connection) => connection.to === "external:business-central")?.contract).toBeUndefined();
  });

  it("adds no mismatch to the ones the code shows", async () => {
    const { design } = await draftRepos(roots);
    const keys = (problems: ReturnType<typeof diff>["problems"]) =>
      problems.map((p) => `${p.contract?.kind} ${p.contract?.from} ${p.contract?.path}`).sort();
    const without = structuredClone(design);
    for (const connection of without.system.connections ?? []) delete connection.contract;
    const options = { repos: { "func-py": roots[1] ?? "", "func-node": roots[2] ?? "" }, programs: false };
    const drafted = diff(design, await scanRepo(roots[0] ?? "", design, options));
    const bare = diff(without, await scanRepo(roots[0] ?? "", without, options));
    expect(keys(drafted.problems)).toEqual(keys(bare.problems));
    expect([...drafted.items, ...drafted.connections].filter((item) => item.state === "drift")).toEqual([]);
  });

  it("drafts a contract for a call to an external from the call's own method and path, and between services", async () => {
    const dir = await scratch();
    await initRepo(join(EXAMPLES, "shop"), dir);
    const design = await loaded(dir);
    const byEnds = (to: string) => design.system.connections?.find((connection) => connection.to === to);
    expect(byEnds("external:fx-rates")?.contract).toEqual({
      operations: { "GET /latest": { response: { rate: "number" } } },
    });
    expect(Object.keys(byEnds("service:api")?.contract?.operations ?? {})).toEqual(["GET /orders/{id}"]);
    expect(byEnds("datastore:mongodb")?.contract).toBeUndefined();
    expect(await readFile(join(dir, "system.yaml"), "utf8")).toContain("    contract:\n      operations:\n");
  });

  it("with --add, adds a contract to the connections that have none and changes nothing else", async () => {
    const root = await scratch();
    await cp(CONTRACTS, root, { recursive: true });
    const dir = join(root, "bc", "docs", "design");
    const file = join(dir, "system.yaml");
    const written = await readFile(file, "utf8");
    const head = written.slice(0, written.indexOf("connections:"));
    const kept = written.slice(written.indexOf("  - from: service:func-node"));
    await writeFile(
      file,
      `${head}# the connections\nconnections:\n  - { from: service:func-py, to: service:bc, via: http } # keep\n${kept}`,
    );
    const options = {
      repos: { "func-py": join(root, "func-py"), "func-node": join(root, "func-node") },
      programs: false,
    };
    const added = await addDrift(join(root, "bc"), dir, await loaded(dir), options);
    expect(added.items.filter((one) => one.startsWith("contract:"))).toEqual(["contract:service:func-py service:bc"]);
    const after = await readFile(file, "utf8");
    expect(after.startsWith(`${head}# the connections\nconnections:\n`)).toBe(true);
    expect(after).toContain(kept);
    const design = await loaded(dir);
    const py = design.system.connections?.find((connection) => connection.from === "service:func-py");
    expect(py?.via).toBe("http");
    expect(Object.keys(py?.contract?.operations ?? {})).toEqual([ROUTE]);
    expect(py?.contract?.version).toBe("v1.0");
    const second = await addDrift(join(root, "bc"), dir, design, options);
    expect(second.items).toEqual([]);
    expect(await readFile(file, "utf8")).toBe(after);
  });

  it("adds a key to a connection written in a block or on one line, and to nothing that has it", () => {
    const value = { operations: { "GET /a": { response: { id: "string" } } } };
    const block =
      "connections:\n  - from: service:a\n    to: service:b\n    via: http\n  - from: service:a\n    to: service:c\n";
    const match = (to: string) => (item: Record<string, unknown>) => item.to === to;
    const done = addToItem(block, "connections", match("service:b"), "contract", value);
    expect(done).toBe(
      "connections:\n  - from: service:a\n    to: service:b\n    via: http\n    contract:\n      operations:\n        GET /a:\n          response:\n            id: string\n  - from: service:a\n    to: service:c\n",
    );
    expect(addToItem(done, "connections", match("service:b"), "contract", value)).toBe(done);
    expect(addToItem(block, "connections", match("service:z"), "contract", value)).toBe(block);
    const flow =
      "connections:\n  - { from: service:a, to: service:b, via: http }\n  - { from: service:a, to: service:c }\n";
    const flowed = addToItem(flow, "connections", match("service:b"), "contract", value);
    expect(flowed).toBe(
      "connections:\n  - from: service:a\n    to: service:b\n    via: http\n    contract:\n      operations:\n        GET /a:\n          response:\n            id: string\n  - { from: service:a, to: service:c }\n",
    );
  });
});
