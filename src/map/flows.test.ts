import { describe, expect, it } from "vitest";
import type { Design } from "../design/check.ts";
import { ServiceFile, SystemFile } from "../design/schema.ts";
import { al } from "../extract/al.ts";
import type { ExtractInput } from "../extract/extractor.ts";
import type { Fact } from "../facts/fact.ts";
import { traceFlows } from "./flows.ts";
import { alGraph } from "./graph-al.ts";

const design: Design = {
  system: SystemFile.parse({
    asbuilt: "0.1",
    system: "s",
    services: { api: { kind: "function", paths: ["api/**"] } },
    datastores: {
      docs: { kind: "key-value", detect: [{ package: "pkg:pypi/azure-data-tables" }], collections: { Documents: {} } },
      jobs: { kind: "queue", collections: { ingest: {} } },
    },
  }),
  services: { api: ServiceFile.parse({}) },
};

const at = (line: number, endLine?: number) => ({
  file: "api/app.py",
  line,
  ...(endLine === undefined ? {} : { endLine }),
});
const TABLES = { package: "pkg:pypi/azure-data-tables" };

const facts: Fact[] = [
  { fact: "subscribe", topic: "ingest", source: "queue", at: at(3, 8), by: "t" },
  { fact: "data", store: TABLES, collection: "Documents", op: "write", at: at(5), by: "t" },
  { fact: "publish", topic: "done", at: at(6), by: "t" },
  { fact: "subscribe", topic: "Codeunit::Sales-Post#OnAfterPost", source: "event", at: at(20, 24), by: "t" },
  { fact: "data", store: TABLES, collection: "Documents", op: "read", at: at(22), by: "t" },
];

describe("traceFlows: tables and their stores", () => {
  const { flows, tableImpact } = traceFlows(design, facts);
  const flow = (value: string) => flows.find((f) => f.value === value);

  it("names each table's datastore, and a queue flow reads its own queue", () => {
    expect(flow("ingest")?.tables).toEqual([
      { table: "Documents", store: "docs", ops: ["write"] },
      { table: "done", ops: ["write"] },
      { table: "ingest", store: "jobs", ops: ["read"] },
    ]);
  });

  it("keeps an event subscriber's event as what starts it, not as a table", () => {
    expect(flow("Codeunit::Sales-Post#OnAfterPost")).toMatchObject({
      trigger: "topic",
      source: "event",
      tables: [{ table: "Documents", store: "docs", ops: ["read"] }],
    });
    expect(Object.keys(tableImpact).sort()).toEqual(["Documents", "done", "ingest"]);
  });
});

function memory(files: Record<string, string>): ExtractInput {
  return { root: "/repo", files: Object.keys(files).sort(), read: async (file) => files[file] ?? "" };
}

describe("traceFlows: per-handler scoping, field detail, and cross-repo stitching", () => {
  it("scopes tables per handler, formats AL field labels, and stitches cross-repo HTTP calls", async () => {
    const appJson = JSON.stringify({ id: "00000000-0000-0000-0000-000000000001", name: "Doc", publisher: "Acme" });
    const pageAl = `page 50100 "Review Card"
{
    actions
    {
        area(Processing)
        {
            action(Approve)
            {
                trigger OnAction()
                var
                    Review: Record "Incoming Doc Review";
                    Check: Record "Incoming Doc Check";
                    Client: HttpClient;
                    Resp: HttpResponseMessage;
                begin
                    Check.SetRange("Review No.", Review."No.");
                    if Check.FindFirst() then;
                    Review.Status := Review.Status::Approved;
                    Review.Validate("Approved By", UserId());
                    Review.Modify(true);
                    Client.Post('https://fn.example.test/api/SetSharePointMetadata', Resp);
                end;
            }
            action(Archive)
            {
                trigger OnAction()
                var
                    Log: Record "Archive Log";
                    Client: HttpClient;
                    Setup: Record "Sync Setup";
                    Resp: HttpResponseMessage;
                begin
                    Log.Insert();
                    Client.Post(Setup."Function URL", Resp);
                end;
            }
        }
    }
}`;
    const input = memory({ "app.json": appJson, "src/ReviewCard.Page.al": pageAl });
    const extracted = await al.extract(input);
    const graph = await alGraph(input);

    const fnFact: Fact = {
      fact: "route",
      method: "POST",
      path: "/api/SetSharePointMetadata",
      handler: "set_metadata",
      at: { file: "fn:function_app.py", line: 10, endLine: 15 },
      by: "python-azure-functions",
    };

    const twoRepoDesign: Design = {
      system: SystemFile.parse({
        asbuilt: "0.1",
        system: "doc",
        repos: { bc: { primary: true }, fn: { path: "../fn" } },
        services: {
          bc: { repo: "bc", kind: "extension", paths: ["src/**"] },
          fn: {
            repo: "fn",
            kind: "function",
            paths: ["**"],
            detect: [{ host: "fn.example.test", route: true }, { env: "FUNCTION_URL" }],
          },
        },
        datastores: {
          "bc-tables": { kind: "relational", detect: [{ package: "pkg:generic/acme/doc" }] },
        },
      }),
      services: { bc: ServiceFile.parse({}), fn: ServiceFile.parse({}) },
    };

    const dynamicHttpFact: Fact = {
      fact: "http",
      method: "POST",
      url: { env: "FUNCTION_URL" },
      at: { file: "src/ReviewCard.Page.al", line: 34 },
      by: "al",
    };

    const { flows } = traceFlows(twoRepoDesign, [...extracted.facts, fnFact, dynamicHttpFact], undefined, graph, {
      fold: false,
    });
    const approve = flows.find((f) => f.value === "Approve");
    const archive = flows.find((f) => f.value === "Archive");

    expect(approve?.tables.map((t) => t.table)).toEqual(["Incoming Doc Check", "Incoming Doc Review"]);
    expect(archive?.tables.map((t) => t.table)).toEqual(["Archive Log"]);

    expect(approve?.steps?.map((s) => s.label)).toEqual([
      "Read Incoming Doc Check by Review No.",
      "Update Incoming Doc Review (Approved By, Status)",
      "POST /api/SetSharePointMetadata",
    ]);
    expect(approve?.steps?.[2]).toMatchObject({
      kind: "external",
      target: "POST /api/SetSharePointMetadata",
    });

    expect(archive?.steps?.map((s) => s.label)).toEqual(["Insert Archive Log", "Call fn (dynamic URL)"]);
  });

  it("stitches publish facts to queue subscribe flows and synthesizes API page steps", () => {
    const qDesign: Design = {
      system: SystemFile.parse({
        asbuilt: "0.1",
        system: "q",
        services: {
          listener: { kind: "worker", paths: ["listener/**"] },
          worker: { kind: "function", paths: ["worker/**"] },
          bc: { kind: "extension", paths: ["bc/**"] },
        },
        datastores: {
          jobs: { kind: "queue", collections: { "${INGEST_QUEUE}": {} } },
          db: { kind: "relational", detect: [{ package: "pkg:generic/acme/db" }] },
        },
      }),
      services: {
        listener: ServiceFile.parse({}),
        worker: ServiceFile.parse({}),
        bc: ServiceFile.parse({}),
      },
    };
    const qFacts: Fact[] = [
      { fact: "schedule", name: "poll", at: { file: "listener/main.py", line: 1, endLine: 10 }, by: "t" },
      { fact: "publish", topic: "${INGEST_QUEUE}", at: { file: "listener/main.py", line: 5 }, by: "t" },
      {
        fact: "subscribe",
        topic: "${INGEST_QUEUE}",
        source: "queue",
        at: { file: "worker/app.py", line: 1, endLine: 5 },
        by: "t",
      },
      { fact: "route", method: "GET", path: "/api/v1/items", at: { file: "bc/Items.Page.al", line: 1 }, by: "al" },
      {
        fact: "data",
        store: { package: "pkg:generic/acme/db" },
        collection: "Item",
        op: "read",
        at: { file: "bc/Items.Page.al", line: 2 },
        by: "al",
      },
    ];
    const { flows } = traceFlows(qDesign, qFacts);
    const poll = flows.find((f) => f.value === "poll");
    const api = flows.find((f) => f.value === "GET /api/v1/items");
    expect(poll?.steps?.[0]).toMatchObject({
      kind: "external",
      label: "Queue ingest queue",
      target: "ingest queue",
    });
    expect(api?.steps?.[0]).toMatchObject({
      kind: "db",
      label: "Data API over Item (read)",
    });

    const settings = new Map([["INGEST_QUEUE", "waymark-email-ingestion"]]);
    const resolved = traceFlows(qDesign, qFacts, undefined, undefined, { settings });
    const resolvedPoll = resolved.flows.find((f) => f.value === "poll");
    const resolvedSub = resolved.flows.find((f) => f.trigger === "topic");
    expect(resolvedSub?.value).toBe("waymark-email-ingestion");
    expect(resolvedPoll?.steps?.[0]).toMatchObject({
      kind: "external",
      label: "Queue waymark-email-ingestion",
      target: "waymark-email-ingestion",
    });
  });

  it("formats Insert, Update, and Upsert DB step labels using explicit verbs", () => {
    const vDesign: Design = {
      system: SystemFile.parse({
        asbuilt: "0.1",
        system: "v",
        services: { api: { kind: "service", paths: ["src/**"] } },
        datastores: { db: { kind: "relational", detect: [{ package: "pkg:generic/acme/db" }] } },
      }),
      services: { api: ServiceFile.parse({}) },
    };
    const vFacts: Fact[] = [
      { fact: "route", method: "POST", path: "/items", at: { file: "src/app.py", line: 1, endLine: 10 }, by: "t" },
      {
        fact: "data",
        store: { package: "pkg:generic/acme/db" },
        collection: "Event",
        op: "write",
        verb: "insert",
        at: { file: "src/app.py", line: 2 },
        by: "t",
      },
      {
        fact: "data",
        store: { package: "pkg:generic/acme/db" },
        collection: "State",
        op: "write",
        verb: "upsert",
        at: { file: "src/app.py", line: 3 },
        by: "t",
      },
      {
        fact: "data",
        store: { package: "pkg:generic/acme/db" },
        collection: "Order",
        op: "write",
        verb: "update",
        at: { file: "src/app.py", line: 4 },
        by: "t",
      },
    ];
    const { flows } = traceFlows(vDesign, vFacts);
    expect(flows[0]?.steps?.map((s) => s.label)).toEqual(["Insert Event", "Upsert State", "Update Order"]);
  });

  it("includes decorator-line publish handoffs in decorated Python handler flows", async () => {
    const { pythonGraph } = await import("./graph-python.ts");
    const { pythonAzureFunctions } = await import("../extract/python-azure-functions.ts");
    const pyFiles: Record<string, string> = {
      "host.json": '{"version":"2.0"}',
      "requirements.txt": "azure-functions\n",
      "function_app.py": `import os
import azure.functions as func

app = func.FunctionApp()
QUEUE = os.environ.get("INGESTION_QUEUE_NAME", "waymark-email-ingestion")

@app.route(route="MailListener", methods=["POST"])
@app.queue_output(arg_name="q", queue_name=QUEUE, connection="AzureWebJobsStorage")
def mail_listener(req, q):
    q.set(["msg-1"])
    return func.HttpResponse(status_code=202)

@app.queue_trigger(arg_name="msg", queue_name=QUEUE, connection="AzureWebJobsStorage")
def process_email(msg):
    pass
`,
    };
    const input = { root: "/mem", files: Object.keys(pyFiles), read: async (f: string) => pyFiles[f] ?? "" };
    const extracted = await pythonAzureFunctions.extract(input);
    const graph = await pythonGraph(input);
    const d: Design = {
      system: SystemFile.parse({
        asbuilt: "0.1",
        system: "fn",
        services: { fn: { kind: "function", paths: ["**"] } },
        datastores: { q: { kind: "queue", collections: { "${INGESTION_QUEUE_NAME}": {} } } },
      }),
      services: { fn: ServiceFile.parse({}) },
    };
    const settings = new Map([["INGESTION_QUEUE_NAME", "waymark-email-ingestion"]]);
    const { flows } = traceFlows(d, extracted.facts, undefined, graph, { settings });
    const listener = flows.find((f) => f.value.includes("/MailListener"));
    const worker = flows.find((f) => f.trigger === "topic");
    expect(worker?.value).toBe("waymark-email-ingestion");
    expect(
      listener?.steps?.some(
        (s) =>
          s.kind === "external" &&
          s.label === "Queue waymark-email-ingestion" &&
          s.target === "waymark-email-ingestion",
      ),
    ).toBe(true);
  });
});
