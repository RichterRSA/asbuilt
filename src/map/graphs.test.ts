import { describe, expect, it } from "vitest";
import type { ExtractInput } from "../extract/extractor.ts";
import { alGraph } from "./graph-al.ts";
import { pythonGraph } from "./graph-python.ts";
import { type CodeGraph, entryFn, graphSteps, graphUnder } from "./trace-graph.ts";

function memory(files: Record<string, string>): ExtractInput {
  return { root: "/repo", files: Object.keys(files).sort(), read: async (file) => files[file] ?? "" };
}

/** Each call as `caller -> callee`, by the functions' names. */
function edges(graph: CodeGraph): string[] {
  const out: string[] = [];
  for (const fn of graph.fns.values()) {
    for (const call of fn.calls) out.push(`${fn.name} -> ${graph.fns.get(call.to)?.name ?? `? ${call.to}`}`);
  }
  return out.sort();
}

const STORE = `from typing import Protocol


class InvoiceStore(Protocol):
    def put(self, record: dict) -> None: ...


class TableStore:
    def __init__(self, client):
        self.client = client

    def put(self, record: dict) -> None:
        self.client.upsert_entity(record)


class Notes:
    def get(self):
        return None
`;

const SERVICE = `from abc import ABC, abstractmethod
from dataclasses import dataclass

from store import InvoiceStore, TableStore


class Notifier(ABC):
    @abstractmethod
    def send(self, text): ...


class MailNotifier(Notifier):
    def send(self, text):
        print(text)


@dataclass
class Matcher:
    store: InvoiceStore

    def match(self, record):
        self.store.put(record)
        return tidy(record)


def tidy(record):
    return record


def build() -> Matcher:
    return Matcher(store=TableStore(None))


def run(record, notifier: Notifier):
    matcher = build()
    matcher.match(record)
    notifier.send("matched")
`;

describe("pythonGraph", () => {
  it("follows calls through imports, return hints, field hints, protocols and abstract classes", async () => {
    const graph = await pythonGraph(memory({ "requirements.txt": "", "store.py": STORE, "service.py": SERVICE }));
    expect(edges(graph)).toEqual([
      "Matcher.match -> TableStore.put",
      "Matcher.match -> tidy",
      "build -> TableStore.__init__",
      "run -> MailNotifier.send",
      "run -> Matcher.match",
      "run -> build",
    ]);
  });
});

const APP_JSON = JSON.stringify({ id: "00000000-0000-0000-0000-000000000001", name: "Yard", publisher: "Quay Works" });

const TABLE = `table 50100 Container
{
    fields
    {
        field(1; "No."; Code[20]) { }
    }

    procedure Release()
    begin
        Modify();
    end;
}
`;

const EXTENSION = `tableextension 50103 "Container Ext" extends Container
{
    procedure Archive()
    begin
    end;
}
`;

const CODEUNIT = `codeunit 50101 "Scan Client"
{
    trigger OnRun()
    begin
        Classify();
    end;

    procedure Classify()
    var
        Box: Record Container;
    begin
        Box.Release();
        Box.Archive();
    end;
}
`;

const PAGE = `page 50102 "Container Card"
{
    SourceTable = Container;

    actions
    {
        area(Processing)
        {
            action(Release)
            {
                trigger OnAction()
                begin
                    Rec.Release();
                    Codeunit.Run(Codeunit::"Scan Client");
                end;
            }
        }
    }
}
`;

describe("alGraph", () => {
  const input = memory({
    "app.json": APP_JSON,
    "src/Container.Table.al": TABLE,
    "src/ContainerExt.TableExt.al": EXTENSION,
    "src/ScanClient.Codeunit.al": CODEUNIT,
    "src/ContainerCard.Page.al": PAGE,
  });

  it("follows Rec to the source table, Codeunit.Run to OnRun, and records to their table and its extensions", async () => {
    expect(edges(await alGraph(input))).toEqual([
      "Container Card.Release.OnAction -> Container.Release",
      "Container Card.Release.OnAction -> Scan Client.OnRun",
      "Scan Client.Classify -> Container Ext.Archive",
      "Scan Client.Classify -> Container.Release",
      "Scan Client.OnRun -> Scan Client.Classify",
    ]);
  });

  it("takes an action's OnAction as the function its entry point is, and draws its steps through the calls", async () => {
    const graph = await alGraph(input);
    // The action is declared on line 9 and ends on line 16; its trigger starts within it.
    const entry = entryFn(graph, "src/ContainerCard.Page.al", 9, 16);
    expect(entry?.name).toBe("Container Card.Release.OnAction");
    if (entry === undefined) return;
    const steps = graphSteps(graph, entry, {
      dataByFile: new Map([["src/Container.Table.al", [{ line: 10, table: "Container", op: "write" }]]]),
      externalsByFile: new Map(),
      formatDb: (entry, file) => ({ kind: "db", label: `Write ${entry.table}`, file, line: entry.line }),
    });
    expect(steps.map((step) => [step.label, (step.children ?? []).map((child) => child.label)])).toEqual([
      ["Container.Release", ["Write Container"]],
      ["Scan Client.OnRun", ["Scan Client.Classify"]],
    ]);
    const classify = steps[1]?.children?.[0];
    expect(classify?.children?.[0]?.children?.[0]?.label).toBe("Write Container");
  });

  it("respects configurable maxDepth and terminates on cycles", async () => {
    const graph = await alGraph(input);
    const entry = entryFn(graph, "src/ContainerCard.Page.al", 9, 16);
    expect(entry).toBeDefined();
    if (entry === undefined) return;
    const sources = {
      dataByFile: new Map([["src/Container.Table.al", [{ line: 10, table: "Container", op: "write" }]]]),
      externalsByFile: new Map(),
      formatDb: (e: { table: string; line: number }, file: string) => ({
        kind: "db" as const,
        label: `Write ${e.table}`,
        file,
        line: e.line,
      }),
    };
    const shallow = graphSteps(graph, entry, sources, 1);
    expect(shallow.map((s) => s.label)).toEqual(["Container.Release", "Scan Client.OnRun"]);

    const cyclic = await alGraph(
      memory({
        "app.json": APP_JSON,
        "src/Loop.Codeunit.al": `codeunit 50105 Loop
{
    trigger OnRun()
    begin
        Ping();
    end;

    procedure Ping()
    begin
        Pong();
    end;

    procedure Pong()
    begin
        Ping();
    end;
}`,
      }),
    );
    const loopEntry = entryFn(cyclic, "src/Loop.Codeunit.al", 3, 6);
    expect(loopEntry).toBeDefined();
    if (loopEntry !== undefined) {
      expect(() => graphSteps(cyclic, loopEntry, sources)).not.toThrow();
    }
  });

  it("extracts AL guard, validate, and ui effects", async () => {
    const graph = await alGraph(
      memory({
        "app.json": APP_JSON,
        "src/Review.Codeunit.al": `codeunit 50106 "Review Actions"
{
    procedure Approve(var Review: Record "Incoming Doc Review")
    begin
        Review.TestField(Status, Review.Status::Pending);
        if Review.Status <> Review.Status::Pending then
            Error('Must be pending');
        Page.Run(Page::"Incoming Doc Review", Review);
    end;
}`,
      }),
    );
    const fn = [...graph.fns.values()].find((f) => f.name === "Review Actions.Approve");
    expect(fn?.effects?.map((e) => [e.kind, e.label])).toEqual([
      ["validate", "Require Status = Pending"],
      ["guard", "Stop unless Status = Pending"],
      ["ui", "Open Incoming Doc Review"],
    ]);
  });

  it("extracts Python guard and validate effects", async () => {
    const graph = await pythonGraph(
      memory({
        "requirements.txt": "",
        "handler.py": `def handle(req):
    if not req.body:
        return HttpResponse(status_code=400)
    if req.amount < 0:
        raise ValueError("bad amount")
    assert req.user_id
    Payload.model_validate(req.body)
`,
      }),
    );
    const fn = [...graph.fns.values()].find((f) => f.name === "handle");
    expect(fn?.effects?.map((e) => [e.kind, e.label])).toEqual([
      ["validate", "Stop unless req.body"],
      ["guard", "Stop if req.amount < 0"],
      ["validate", "Assert req.user_id"],
      ["validate", "Validate Payload"],
    ]);
  });

  it("excludes test-file implementations, marks except blocks onError, and prunes constant boolean branches", async () => {
    const pyGraph = await pythonGraph(
      memory({
        "requirements.txt": "",
        "repo.py": `from typing import Protocol
class Repo(Protocol):
    def save(self) -> None: ...
class SqlRepo:
    def save(self) -> None:
        pass
def run(r: Repo):
    try:
        r.save()
    except Exception:
        log_err()
def log_err():
    pass
`,
        "tests/test_repo.py": `class FakeRepo:
    def save(self) -> None:
        pass
`,
      }),
    );
    expect(edges(pyGraph)).not.toContain("run -> FakeRepo.save");
    expect(edges(pyGraph)).toContain("run -> SqlRepo.save");
    const runFn = [...pyGraph.fns.values()].find((f) => f.name === "run");
    expect(runFn).toBeDefined();
    if (runFn !== undefined) {
      const steps = graphSteps(pyGraph, runFn, {
        dataByFile: new Map(),
        externalsByFile: new Map(),
        formatDb: (e, file) => ({ kind: "db", label: e.table, file, line: e.line }),
      });
      const errStep = steps.find((s) => s.label === "log_err");
      expect(errStep?.onError).toBe(true);
    }

    const alG = await alGraph(
      memory({
        "app.json": APP_JSON,
        "src/Plan.Codeunit.al": `codeunit 50107 Planner
{
    procedure Preview()
    begin
        PlanWrite(false);
    end;

    procedure ApplyWrite()
    begin
        PlanWrite(true);
    end;

    procedure PlanWrite(Apply: Boolean)
    var
        Order: Record "Purchase Header";
    begin
        if Apply then
            Order.Modify();
    end;
}`,
      }),
    );
    const previewFn = [...alG.fns.values()].find((f) => f.name === "Planner.Preview");
    const applyFn = [...alG.fns.values()].find((f) => f.name === "Planner.ApplyWrite");
    const src = {
      dataByFile: new Map([["src/Plan.Codeunit.al", [{ line: 18, table: "Purchase Header", op: "write" }]]]),
      externalsByFile: new Map(),
      formatDb: (e: { table: string; line: number }, file: string) => ({
        kind: "db" as const,
        label: `Write ${e.table}`,
        file,
        line: e.line,
      }),
    };
    expect(previewFn).toBeDefined();
    expect(applyFn).toBeDefined();
    if (previewFn !== undefined && applyFn !== undefined) {
      const previewSteps = graphSteps(alG, previewFn, src);
      const applySteps = graphSteps(alG, applyFn, src);
      expect(previewSteps[0]?.children ?? []).toEqual([]);
      expect(applySteps[0]?.children?.map((c) => c.label)).toEqual(["Write Purchase Header"]);
    }
  });

  it("excludes InMemory/Fake/Mock test doubles in non-test files when a production implementation exists", async () => {
    const withFactory = await pythonGraph(
      memory({
        "requirements.txt": "",
        "store.py": `from typing import Protocol
class StateStore(Protocol):
    def save(self) -> None: ...
class InMemoryStateStore:
    def save(self) -> None:
        pass
class TableStateStore:
    @classmethod
    def from_env(cls) -> "TableStateStore":
        return cls()
    def save(self) -> None:
        pass
def make_store():
    return TableStateStore.from_env()
def run(s: StateStore):
    s.save()
`,
      }),
    );
    expect(edges(withFactory)).not.toContain("run -> InMemoryStateStore.save");
    expect(edges(withFactory)).toContain("run -> TableStateStore.save");

    const withoutFactory = await pythonGraph(
      memory({
        "requirements.txt": "",
        "store.py": `from typing import Protocol
class StateStore(Protocol):
    def save(self) -> None: ...
class InMemoryStateStore:
    def save(self) -> None:
        pass
class TableStateStore:
    def save(self) -> None:
        pass
def run(s: StateStore):
    s.save()
`,
      }),
    );
    expect(edges(withoutFactory)).not.toContain("run -> InMemoryStateStore.save");
    expect(edges(withoutFactory)).toContain("run -> TableStateStore.save");
  });

  it("puts a repo's graph under its id when several repos are scanned as one", async () => {
    const moved = graphUnder("planner", await alGraph(input));
    const fn = [...moved.fns.values()].find((f) => f.name === "Scan Client.OnRun");
    expect(fn?.file).toBe("planner:src/ScanClient.Codeunit.al");
    expect(fn?.calls.every((call) => call.to.startsWith("planner:") && moved.fns.has(call.to))).toBe(true);
  });
});
