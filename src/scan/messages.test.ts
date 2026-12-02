import { describe, expect, it } from "vitest";
import type { Design } from "../design/check.ts";
import { ServiceFile, SystemFile } from "../design/schema.ts";
import type { Coverage } from "../extract/extractor.ts";
import type { Fact } from "../facts/fact.ts";
import { type Diff, diff } from "./diff.ts";
import { buildScan } from "./scan.ts";

function design(system: Record<string, unknown>, api: Record<string, unknown>): Design {
  const base = { asbuilt: "0.1", system: "s", services: { api: { kind: "function", paths: ["api/**"] } } };
  return { system: SystemFile.parse({ ...base, ...system }), services: { api: ServiceFile.parse(api) } };
}

function states(result: Diff): Record<string, string> {
  return Object.fromEntries([...result.items, ...result.connections].map((item) => [item.ref, item.state]));
}

const at = (line: number) => ({ file: "api/functions.py", line });
const FILES = ["api/functions.py"];
const COMPONENTS = { functions: { paths: ["api/**"] } };

describe("auth and once, stated by both", () => {
  const d = design(
    {},
    {
      components: COMPONENTS,
      endpoints: [
        { route: "POST /api/mail", component: "functions", auth: "key" },
        { route: "GET /api/health", component: "functions", auth: "none" },
        { route: "GET /api/docs", component: "functions" },
        { schedule: "reminders", component: "functions", once: true },
      ],
    },
  );
  const covers: Coverage[] = [
    { kind: "route", root: "" },
    { kind: "schedule", root: "" },
  ];

  it("is a problem where the code says otherwise, at the line that does", () => {
    const facts: Fact[] = [
      { fact: "route", method: "POST", path: "/api/mail", auth: "none", at: at(3), by: "t" },
      { fact: "route", method: "GET", path: "/api/health", auth: "none", at: at(9), by: "t" },
      { fact: "route", method: "GET", path: "/api/docs", auth: "key", at: at(12), by: "t" },
      { fact: "schedule", name: "reminders", once: false, cron: "0 0 * * * *", at: at(20), by: "t" },
    ];
    const result = diff(d, buildScan(d, FILES, facts, covers));
    expect(result.problems).toEqual([
      {
        message: "endpoint:api/post-api-mail: the design says auth: key, the code auth: none.",
        file: "api/functions.py",
        line: 3,
      },
      {
        message: "endpoint:api/schedule-reminders: the design says once: true, the code once: false.",
        file: "api/functions.py",
        line: 20,
      },
    ]);
  });

  it("isn't compared where the code doesn't say", () => {
    const facts: Fact[] = [{ fact: "route", method: "POST", path: "/api/mail", at: at(3), by: "t" }];
    expect(diff(d, buildScan(d, FILES, facts, covers)).problems).toEqual([]);
  });

  it("can't be written where it means nothing", () => {
    const parse = (endpoint: Record<string, unknown>) =>
      ServiceFile.safeParse({ endpoints: [{ component: "c", ...endpoint }] }).error?.issues.map((i) => i.message);
    expect(parse({ route: "GET /x", once: true })).toEqual(["Only a schedule runs once."]);
    expect(parse({ schedule: "x", once: true, cron: "0 * * * *" })).toEqual(["A schedule that runs once has no cron."]);
    expect(parse({ route: "GET /x", source: "queue" })).toEqual(["Only a topic has a source."]);
  });
});

describe("a topic's source", () => {
  const d = design(
    {},
    { components: COMPONENTS, endpoints: [{ topic: "invoices", source: "queue", component: "functions" }] },
  );
  const covers: Coverage[] = [{ kind: "subscribe", root: "" }];

  it("is part of the match when both say it", () => {
    const subscribe = (source?: "queue" | "storage"): Fact => ({
      fact: "subscribe",
      topic: "invoices",
      ...(source === undefined ? {} : { source }),
      at: at(1),
      by: "t",
    });
    expect(states(diff(d, buildScan(d, FILES, [subscribe("queue")], covers)))).toMatchObject({
      "endpoint:api/topic-invoices": "both",
    });
    expect(states(diff(d, buildScan(d, FILES, [subscribe()], covers)))).toMatchObject({
      "endpoint:api/topic-invoices": "both",
    });
    const scan = buildScan(d, FILES, [subscribe("storage")], covers);
    expect(states(diff(d, scan))).toMatchObject({
      "endpoint:api/topic-invoices": "planned",
      "endpoint:api/topic-invoices-2": "drift",
    });
    expect(scan.services.api?.endpoints["topic-invoices-2"]?.source).toBe("storage");
  });
});

describe("messages and queues", () => {
  const d = design(
    {
      datastores: {
        queues: { kind: "queue", collections: { "mail-in": {}, "mail-out": {}, unused: {} } },
        blobs: { kind: "blob", detect: [{ env: "BLOB_CONNECTION" }], collections: { inbox: {} } },
      },
      connections: [{ from: "service:api", to: "datastore:queues", via: "queue" }],
    },
    {
      components: COMPONENTS,
      endpoints: [
        { topic: "mail-in", component: "functions" },
        { topic: "inbox", source: "storage", component: "functions" },
        { topic: "order-released", source: "event", component: "functions" },
      ],
      connections: [
        { from: "component:api/functions", to: "collection:queues/mail-in" },
        { from: "component:api/functions", to: "collection:queues/mail-out" },
      ],
    },
  );
  const facts: Fact[] = [
    { fact: "subscribe", topic: "mail-in", at: at(1), by: "t" },
    { fact: "publish", topic: "mail-out", at: at(2), by: "t" },
    { fact: "subscribe", topic: "inbox", source: "storage", store: { env: "BLOB_CONNECTION" }, at: at(3), by: "t" },
    { fact: "subscribe", topic: "order-released", source: "event", at: at(4), by: "t" },
    { fact: "publish", topic: "nowhere", at: at(5), by: "t" },
  ];
  const covers: Coverage[] = [
    { kind: "subscribe", root: "" },
    { kind: "publish", root: "" },
  ];
  const scan = buildScan(d, FILES, facts, covers);
  const result = diff(d, scan);

  it("reach the queue that lists the topic, or the store the fact names", () => {
    expect(states(result)).toEqual({
      "service:api": "both",
      "component:api/functions": "both",
      "endpoint:api/topic-mail-in": "both",
      "endpoint:api/topic-inbox": "both",
      "endpoint:api/topic-order-released": "both",
      "datastore:queues": "both",
      "collection:queues/mail-in": "both",
      "collection:queues/mail-out": "both",
      "collection:queues/unused": "planned",
      "datastore:blobs": "both",
      "collection:blobs/inbox": "both",
      "service:api datastore:queues": "both",
      "service:api datastore:blobs": "drift",
      "component:api/functions collection:queues/mail-in": "both",
      "component:api/functions collection:queues/mail-out": "both",
      "component:api/functions collection:blobs/inbox": "drift",
    });
    expect(scan.datastores.queues?.collections["mail-in"]?.ops).toEqual(["read"]);
    expect(scan.datastores.queues?.collections["mail-out"]?.ops).toEqual(["write"]);
  });

  it("reach the queue listing the topic when no datastore detects their store", () => {
    const fact: Fact = {
      fact: "publish",
      topic: "mail-out",
      store: { env: "AzureWebJobsStorage" },
      at: at(1),
      by: "t",
    };
    const found = buildScan(d, FILES, [fact], covers);
    expect(Object.keys(found.datastores)).toEqual(["queues"]);
    const elsewhere: Fact = { ...fact, topic: "unlisted" };
    expect(Object.keys(buildScan(d, FILES, [elsewhere], covers).datastores)).toEqual(["~env:AzureWebJobsStorage"]);
  });

  it("are unchecked where nothing looked for messages", () => {
    const quiet = diff(d, buildScan(d, FILES, [], []));
    expect(states(quiet)["datastore:queues"]).toBe("unchecked");
    expect(states(quiet)["service:api datastore:queues"]).toBe("unchecked");
  });
});
