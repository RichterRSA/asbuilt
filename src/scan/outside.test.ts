import { describe, expect, it } from "vitest";
import { report } from "../cli.ts";
import type { Design } from "../design/check.ts";
import { ServiceFile, SystemFile } from "../design/schema.ts";
import type { Fact } from "../facts/fact.ts";
import { hostOf } from "./detect.ts";
import { type Diff, diff } from "./diff.ts";
import { buildScan } from "./scan.ts";

function design(system: Record<string, unknown>): Design {
  const base = { asbuilt: "0.1", system: "s", services: { api: { kind: "service", paths: ["api/**"] } } };
  return { system: SystemFile.parse({ ...base, ...system }), services: { api: ServiceFile.parse({}) } };
}

function states(result: Diff): Record<string, string> {
  return Object.fromEntries([...result.items, ...result.connections].map((item) => [item.ref, item.state]));
}

describe("callers from outside", () => {
  const d = design({
    externals: {
      scheduler: { name: "A cron outside the repo" },
      webhooks: { name: "Payment webhooks", detect: [{ env: "PAYMENTS_KEY" }] },
      mailer: { name: "Mail API" },
    },
    connections: [
      { from: "external:scheduler", to: "service:api", via: "http" },
      { from: "external:webhooks", to: "service:api", via: "http" },
      { from: "service:api", to: "external:mailer", via: "http" },
    ],
  });

  it("are outside, with their connections in; what the code could show stays unchecked", () => {
    const result = diff(d, buildScan(d, ["api/index.ts"], [], []));
    expect(states(result)).toEqual({
      "service:api": "both",
      "external:scheduler": "outside",
      "external:webhooks": "unchecked",
      "external:mailer": "unchecked",
      "external:scheduler service:api": "outside",
      "external:webhooks service:api": "outside",
      "service:api external:mailer": "unchecked",
    });
  });

  it("are counted in the summary only when there are some", () => {
    const result = diff(d, buildScan(d, ["api/index.ts"], [], []));
    expect(report(result, false).split("\n")[0]).toBe("drift 0, planned 0, unchecked 3, outside 3, both 1");
    const plain = design({});
    expect(report(diff(plain, buildScan(plain, ["api/index.ts"], [], [])), false).split("\n")[0]).toBe(
      "drift 0, planned 0, unchecked 0, both 1",
    );
  });
});

describe("data without an op", () => {
  it("finds the collection, with only the ops the code states", () => {
    const d = design({
      datastores: { main: { kind: "relational", detect: [{ env: "DB" }], collections: { Parcel: {}, Customer: {} } } },
    });
    const facts: Fact[] = [
      { fact: "data", store: { env: "DB" }, collection: "Parcel", at: { file: "api/a.ts", line: 3 }, by: "t" },
      {
        fact: "data",
        store: { env: "DB" },
        collection: "Customer",
        op: "read",
        at: { file: "api/a.ts", line: 4 },
        by: "t",
      },
    ];
    const scan = buildScan(d, ["api/a.ts"], facts, [{ kind: "data", root: "", store: { env: "DB" } }]);
    expect(scan.datastores.main?.collections).toMatchObject({ Parcel: { ops: [] }, Customer: { ops: ["read"] } });
    expect(states(diff(d, scan))).toMatchObject({
      "collection:main/Parcel": "both",
      "collection:main/Customer": "both",
    });
  });
});

describe("a datastore in an external", () => {
  const d = design({
    externals: { erp: { name: "The ERP the extension runs in" } },
    datastores: {
      tables: { kind: "relational", in: "external:erp", detect: [{ package: "pkg:generic/acme/erp" }] },
    },
  });

  it("finds the external where it finds the datastore", () => {
    const facts: Fact[] = [
      {
        fact: "data",
        store: { package: "pkg:generic/acme/erp" },
        collection: "Customer",
        op: "read",
        at: { file: "api/a.al", line: 2 },
        by: "t",
      },
    ];
    const covers = [{ kind: "data" as const, root: "", store: { package: "pkg:generic/acme/erp" } }];
    const result = diff(d, buildScan(d, ["api/a.al"], facts, covers));
    expect(states(result)).toMatchObject({ "datastore:tables": "both", "external:erp": "both" });
  });
});

describe("hosts", () => {
  it("leaves out a name of one label, as a placeholder or a local machine", () => {
    expect(hostOf("http://sp/sites/x")).toBeUndefined();
    expect(hostOf("https://localhost:3000/x")).toBeUndefined();
    expect(hostOf("https://api.stripe.com/v1")).toBe("api.stripe.com");
  });
});
