import { describe, expect, it } from "vitest";
import { al } from "./al.ts";
import type { ExtractInput } from "./extractor.ts";

const APP_JSON = JSON.stringify({
  id: "00000000-0000-0000-0000-000000000001",
  name: "Kiln Tracker",
  publisher: "Ember Works",
});

function memory(files: Record<string, string>): ExtractInput {
  return { root: "/repo", files: Object.keys(files).sort(), read: async (file) => files[file] ?? "" };
}

async function run(code: string, files: Record<string, string> = {}) {
  return al.extract(memory({ "app.json": APP_JSON, "src/a.al": code, ...files }));
}

/** Each fact on a line: what it is, its fields and where it was found. */
async function lines(code: string, kinds: string[], files: Record<string, string> = {}) {
  const { facts } = await run(code, files);
  return facts
    .filter((fact) => kinds.includes(fact.fact))
    .map((fact) => {
      const { at, by: _by, fact: kind, ...rest } = fact;
      return `${kind} ${JSON.stringify(rest)} ${at.file}:${at.line}`;
    });
}

const API = (extra: string, body = "") => `page 70100 "Firing API"
{
    PageType = API;
    APIPublisher = 'ember';
    APIGroup = 'kilns';
    APIVersion = 'v1.0';
    EntitySetName = 'firings';
${extra}
${body}}
`;

describe("al: detection", () => {
  it("reads a folder with an app.json and .al files, and covers it", async () => {
    const result = await run("codeunit 70100 Empty { }");
    expect(result.covers.map((c) => `${c.kind}:${c.root}`)).toEqual([
      "route:",
      "subscribe:",
      "schedule:",
      "http:",
      "action:",
      "import:",
      "package:",
      "data:",
      "data:",
    ]);
  });

  it("reports nothing for an app.json with no .al files, or .al files with no app.json", async () => {
    expect(await al.extract(memory({ "app.json": APP_JSON, "a.txt": "" }))).toEqual({
      facts: [],
      covers: [],
      warnings: [],
    });
    expect((await al.extract(memory({ "src/a.al": API("") }))).covers).toEqual([]);
  });

  it("gives an app inside another's folder its own files and roots", async () => {
    const result = await al.extract(
      memory({
        "app.json": APP_JSON,
        "main.al": API(""),
        "tests/app.json": APP_JSON,
        "tests/t.al": API("").replace("firings", "trials"),
      }),
    );
    const routes = result.facts.flatMap((fact) => (fact.fact === "route" ? [`${fact.at.file} ${fact.path}`] : []));
    expect(routes.filter((route) => route.startsWith("main.al"))).toHaveLength(5);
    expect(routes.filter((route) => route.startsWith("tests/t.al"))).toHaveLength(5);
    expect(routes.every((route) => route.includes(route.startsWith("main.al") ? "firings" : "trials"))).toBe(true);
    expect(result.covers.filter((c) => c.kind === "route").map((c) => c.root)).toEqual(["", "tests/"]);
  });
});

describe("al: API pages", () => {
  it("builds the standard OData paths, with the page's name as handler", async () => {
    expect(await lines(API(""), ["route"])).toEqual([
      'route {"method":"GET","path":"/api/ember/kilns/v1.0/companies({companyId})/firings","handler":"Firing API","version":"v1.0"} src/a.al:7',
      'route {"method":"GET","path":"/api/ember/kilns/v1.0/companies({companyId})/firings({id})","handler":"Firing API","version":"v1.0"} src/a.al:7',
      'route {"method":"POST","path":"/api/ember/kilns/v1.0/companies({companyId})/firings","handler":"Firing API","version":"v1.0"} src/a.al:7',
      'route {"method":"PATCH","path":"/api/ember/kilns/v1.0/companies({companyId})/firings({id})","handler":"Firing API","version":"v1.0"} src/a.al:7',
      'route {"method":"DELETE","path":"/api/ember/kilns/v1.0/companies({companyId})/firings({id})","handler":"Firing API","version":"v1.0"} src/a.al:7',
    ]);
  });

  it("leaves out the methods the page turns off, in any case", async () => {
    const methods = async (extra: string) => (await lines(API(extra), ["route"])).map((line) => line.split('"')[3]);
    expect(await methods("    DeleteAllowed = false;\n    insertallowed = FALSE;")).toEqual(["GET", "GET", "PATCH"]);
    expect(await methods("    Editable = false;")).toEqual(["GET", "GET"]);
  });

  it("reports a [ServiceEnabled] procedure as a bound action, and no other", async () => {
    const body = `    [ServiceEnabled]
    procedure Fire(var Context: WebServiceActionContext)
    begin
    end;

    // [ServiceEnabled]
    procedure NotAnAction()
    begin
    end;

    [NonDebuggable]
    [ServiceEnabled]
    local procedure "Fire Twice"()
    begin
    end;
`;
    const found = await lines(API("", body), ["route"]);
    expect(found.slice(5)).toEqual([
      'route {"method":"POST","path":"/api/ember/kilns/v1.0/companies({companyId})/firings({id})/Microsoft.NAV.Fire","handler":"Firing API.Fire","version":"v1.0"} src/a.al:10',
      'route {"method":"POST","path":"/api/ember/kilns/v1.0/companies({companyId})/firings({id})/Microsoft.NAV.Fire Twice","handler":"Firing API.Fire Twice","version":"v1.0"} src/a.al:21',
    ]);
  });

  it("warns for an API page that doesn't state its path in literals, and reports nothing for other pages", async () => {
    const code = `page 70101 "Odd API" { PageType = API; APIPublisher = 'ember'; APIGroup = Group; APIVersion = 'v1.0'; EntitySetName = 'odd'; }
page 70102 "Plain" { PageType = Card; APIPublisher = 'ember'; APIGroup = 'kilns'; APIVersion = 'v1.0'; EntitySetName = 'plain'; }`;
    const result = await run(code);
    expect(result.facts.filter((fact) => fact.fact === "route")).toEqual([]);
    expect(result.warnings).toEqual([
      `src/a.al:1: API page "Odd API" doesn't state APIPublisher, APIGroup, APIVersion and EntitySetName as literals, so its routes aren't reported.`,
    ]);
  });
});

describe("al: event subscribers", () => {
  const code = `codeunit 70110 "Firing Hooks"
{
    [EventSubscriber(ObjectType::Codeunit, Codeunit::"Sales-Post", 'OnAfterPostSalesDoc', '', false, false)]
    local procedure AfterPost()
    begin
    end;

    [EventSubscriber(ObjectType::Table, Database::"Sales Header", 'OnAfterValidateEvent', 'Sell-to Customer No.', true, true)]
    local procedure AfterValidate(var Rec: Record "Sales Header")
    begin
    end;

    // [EventSubscriber(ObjectType::Codeunit, Codeunit::"Commented Out", 'OnNothing', '', false, false)]
    [EventSubscriber(ObjectType::Page, Page::"Item Card", 'OnAfterGetCurrRecordEvent', '', false, false)]
    procedure "After Get"()
    begin
    end;
}`;

  it("is a subscribe on the publisher and the event, from the event source", async () => {
    expect(await lines(code, ["subscribe"])).toEqual([
      'subscribe {"topic":"Codeunit::Sales-Post#OnAfterPostSalesDoc","source":"event","handler":"AfterPost"} src/a.al:3',
      'subscribe {"topic":"Table::Sales Header#OnAfterValidateEvent#Sell-to Customer No.","source":"event","handler":"AfterValidate"} src/a.al:8',
      'subscribe {"topic":"Page::Item Card#OnAfterGetCurrRecordEvent","source":"event","handler":"After Get"} src/a.al:14',
    ]);
  });

  it("warns for a subscriber whose event isn't a literal", async () => {
    const odd = `codeunit 70111 Odd
{
    [EventSubscriber(ObjectType::Codeunit, Codeunit::"Sales-Post", EventName, '', false, false)]
    procedure P()
    begin
    end;
}`;
    const result = await run(odd);
    expect(result.facts).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings?.[0]).toContain("src/a.al:3:");
  });
});

describe("al: packages", () => {
  it("is a package for each dependency, at its name in app.json", async () => {
    const manifest = `{
  "name": "Kiln Tracker",
  "publisher": "Ember Works",
  "dependencies": [
    { "id": "1", "name": "Glaze Base", "publisher": "Ember Works", "version": "1.0.0.0" },
    { "id": "2", "name": "System Application", "publisher": "Microsoft", "version": "26.0.0.0" }
  ]
}`;
    expect(await lines("codeunit 70120 C { }", ["package"], { "app.json": manifest })).toEqual([
      'package {"package":"pkg:generic/ember-works/glaze-base"} app.json:5',
      'package {"package":"pkg:generic/microsoft/system-application"} app.json:6',
    ]);
  });

  it("warns for an app.json that isn't JSON", async () => {
    const result = await run("codeunit 70120 C { }", { "app.json": "{ not json" });
    expect(result.warnings).toEqual([
      "app.json:1: app.json isn't valid JSON, so the app's dependencies aren't reported.",
    ]);
  });
});

describe("al: data", () => {
  const tables = {
    "src/t.al": `table 70130 "Kiln Log"
{
    fields { field(1; Id; Integer) { } }
    keys
    {
        key(PK; Id) { Clustered = true; }
        key(ById; Id) { }
    }
}
table 70131 "Scratch"
{
    TableType = Temporary;
    fields { field(1; Id; Integer) { } }
    keys { key(PK; Id) { } }
}`,
  };

  it("reads and writes a record by its calls, in the store of the table's owner", async () => {
    const code = `codeunit 70131 Worker
{
    var
        Log: Record "Kiln Log";

    procedure Work(var Customer: Record Customer)
    var
        Local: Record "kiln log";
    begin
        Log.Get(1);
        Log.Modify();
        Local.DeleteAll();
        Customer.FindSet();
        Customer.Insert;
        Customer.SetRange(Name, 'x');
    end;
}`;
    expect(await lines(code, ["data"], tables)).toEqual([
      'data {"store":{"package":"pkg:generic/ember-works/kiln-tracker"},"collection":"Kiln Log","op":"read"} src/a.al:10',
      'data {"store":{"package":"pkg:generic/ember-works/kiln-tracker"},"collection":"Kiln Log","op":"write","verb":"update"} src/a.al:11',
      'data {"store":{"package":"pkg:generic/ember-works/kiln-tracker"},"collection":"Kiln Log","op":"delete","verb":"delete"} src/a.al:12',
      'data {"store":{"package":"pkg:generic/microsoft/base-application"},"collection":"Customer","op":"read","fields":{"filter":["Name"]}} src/a.al:13',
      'data {"store":{"package":"pkg:generic/microsoft/base-application"},"collection":"Customer","op":"write","verb":"insert","fields":{"filter":["Name"]}} src/a.al:14',
      'data {"store":{"package":"pkg:generic/ember-works/kiln-tracker"},"collection":"Kiln Log","op":"index"} src/t.al:6',
      'data {"store":{"package":"pkg:generic/ember-works/kiln-tracker"},"collection":"Kiln Log","op":"index"} src/t.al:7',
    ]);
  });

  it("leaves out temporary records and tables, and calls on anything that isn't a record", async () => {
    const code = `codeunit 70132 Worker
{
    procedure Work()
    var
        Buffer: Record "Kiln Log" temporary;
        Scratch: Record Scratch;
        Names: List of [Text];
        Cl: HttpClient;
    begin
        Buffer.Insert();
        Scratch.Insert();
        Names.Get(1);
        Cl.Delete('https://kiln.example.test/x', Response);
    end;
}`;
    expect(await lines(code, ["data"], tables)).toEqual([
      'data {"store":{"package":"pkg:generic/ember-works/kiln-tracker"},"collection":"Kiln Log","op":"index"} src/t.al:6',
      'data {"store":{"package":"pkg:generic/ember-works/kiln-tracker"},"collection":"Kiln Log","op":"index"} src/t.al:7',
    ]);
  });

  it("reads Rec as the table of a table, an extension, a page and a codeunit with TableNo", async () => {
    const code = `table 70133 "Kiln Run"
{
    fields { field(1; Id; Integer) { trigger OnValidate() begin Rec.Modify(); end; } }
}
tableextension 70134 "Customer Kiln" extends Customer
{
    trigger OnInsert() begin Rec.Get(); xRec.Get(); end;
}
page 70135 "Kiln Card"
{
    SourceTable = "Kiln Run";
    trigger OnClosePage() begin Rec.Delete(); end;
}
codeunit 70136 "Kiln Job"
{
    TableNo = "Job Queue Entry";
    trigger OnRun() begin Rec.Modify(); end;
}
codeunit 70137 "Kiln Plain"
{
    trigger OnRun() begin Rec.Modify(); end;
}`;
    expect((await lines(code, ["data"])).map((line) => line.replace(/"store":\{[^}]*\},/, ""))).toEqual([
      'data {"collection":"Kiln Run","op":"write","verb":"update"} src/a.al:3',
      'data {"collection":"Customer","op":"read"} src/a.al:7',
      'data {"collection":"Kiln Run","op":"read"} src/a.al:11',
      'data {"collection":"Kiln Run","op":"write"} src/a.al:11',
      'data {"collection":"Kiln Run","op":"delete","verb":"delete"} src/a.al:12',
      'data {"collection":"Job Queue Entry","op":"write","verb":"update"} src/a.al:17',
    ]);
  });

  it("reads a page's source table, and writes it unless the page is read-only", async () => {
    const page = (props: string) => `page 70138 "Kiln List" { SourceTable = Customer; ${props} }`;
    const ops = async (props: string) =>
      (await lines(page(props), ["data"])).map((line) => /"op":"(\w+)"/.exec(line)?.[1]);
    expect(await ops("")).toEqual(["read", "write"]);
    expect(await ops("Editable = false;")).toEqual(["read"]);
    expect(await ops("InsertAllowed = false; ModifyAllowed = false; DeleteAllowed = false;")).toEqual(["read"]);
    expect(await ops("SourceTableTemporary = true;")).toEqual([]);
  });

  it("warns for a record named by its table's id", async () => {
    const code = `codeunit 70139 Worker { procedure W() var R: Record 18; begin R.Get(); end; }`;
    const result = await run(code);
    expect(result.facts.filter((fact) => fact.fact === "data")).toEqual([]);
    expect(result.warnings).toEqual(["src/a.al:1: a record named by its table's id, not its name, isn't reported."]);
  });
});

describe("al: schedules", () => {
  it("is a one-off schedule for TaskScheduler.CreateTask of a codeunit", async () => {
    const code = `codeunit 70140 Worker
{
    procedure W()
    begin
        TaskScheduler.CreateTask(Codeunit::"Kiln Cooler", 0, true, CompanyName(), CurrentDateTime() + 5000);
        TaskScheduler.CreateTask(CodeunitId, 0, true);
    end;
}`;
    const result = await run(code);
    expect(await lines(code, ["schedule"])).toEqual([
      'schedule {"name":"Kiln Cooler","once":true,"handler":"Kiln Cooler"} src/a.al:5',
    ]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings?.[0]).toContain("src/a.al:6:");
  });

  it("is at the handler's OnRun trigger, or its declaration, when the app defines the codeunit", async () => {
    const code = `codeunit 70142 Worker
{
    procedure W()
    var
        Entry: Record "Job Queue Entry";
    begin
        TaskScheduler.CreateTask(Codeunit::"Kiln Cooler", 0, true);
        TaskScheduler.CreateTask(Codeunit::"Kiln Plain", 0, true);
        TaskScheduler.CreateTask(Codeunit::"Kiln Outside", 0, true);
        Entry."Object ID to Run" := Codeunit::"Kiln Cooler";
    end;
}`;
    const files = {
      "src/b.al": `codeunit 70143 "Kiln Cooler"\n{\n    var\n        X: Integer;\n\n    trigger OnRun()\n    begin\n    end;\n}`,
      "src/c.al": `\ncodeunit 70144 "Kiln Plain"\n{\n    procedure P() begin end;\n}`,
    };
    expect(await lines(code, ["schedule"], files)).toEqual([
      'schedule {"name":"Kiln Cooler","once":true,"handler":"Kiln Cooler"} src/b.al:6',
      'schedule {"name":"Kiln Plain","once":true,"handler":"Kiln Plain"} src/c.al:2',
      'schedule {"name":"Kiln Outside","once":true,"handler":"Kiln Outside"} src/a.al:9',
      'schedule {"name":"Kiln Cooler","handler":"Kiln Cooler"} src/b.al:6',
    ]);
  });

  it("reads a job queue entry's codeunit, whether it recurs, and how often", async () => {
    const entry = (set: string) => `codeunit 70141 Worker
{
    procedure W()
    var
        Entry: Record "Job Queue Entry";
    begin
        Entry."Object ID to Run" := Codeunit::"Kiln Sweep";
${set}
    end;
}`;
    const found = async (set: string) => (await lines(entry(set), ["schedule"]))[0]?.split(" ").slice(1, -1).join(" ");
    expect(await found('Entry."Recurring Job" := true; Entry."No. of Minutes between Runs" := 120;')).toBe(
      '{"name":"Kiln Sweep","cron":"0 */2 * * *","once":false,"handler":"Kiln Sweep"}',
    );
    expect(await found('Entry."Recurring Job" := true; Entry."No. of Minutes between Runs" := 15;')).toBe(
      '{"name":"Kiln Sweep","cron":"*/15 * * * *","once":false,"handler":"Kiln Sweep"}',
    );
    expect(await found('Entry."Recurring Job" := true; Entry."No. of Minutes between Runs" := 90;')).toBe(
      '{"name":"Kiln Sweep","once":false,"handler":"Kiln Sweep"}',
    );
    expect(await found('Entry."Recurring Job" := false;')).toBe(
      '{"name":"Kiln Sweep","once":true,"handler":"Kiln Sweep"}',
    );
    expect(await found("")).toBe('{"name":"Kiln Sweep","handler":"Kiln Sweep"}');
  });
});

describe("al: http", () => {
  it("is an http fact for a literal URL on a client or a request, with the method the code names", async () => {
    const code = `codeunit 70150 Worker
{
    procedure W(var Passed: HttpRequestMessage)
    var
        Client: HttpClient;
        Request: HttpRequestMessage;
        Other: HttpRequestMessage;
    begin
        Client.Post('https://kiln.example.test/fire', Content, Response);
        Request.Method('put');
        Request.SetRequestUri('https://kiln.example.test/temp');
        Other.SetRequestUri('https://kiln.example.test/any');
        Passed.Method := 'DELETE';
        Passed.SetRequestUri('https://kiln.example.test/gone');
        Client.Send(Request, Response);
    end;
}`;
    expect(await lines(code, ["http"])).toEqual([
      'http {"method":"POST","url":{"literal":"https://kiln.example.test/fire"}} src/a.al:9',
      'http {"method":"PUT","url":{"literal":"https://kiln.example.test/temp"}} src/a.al:11',
      'http {"url":{"literal":"https://kiln.example.test/any"}} src/a.al:12',
      'http {"method":"DELETE","url":{"literal":"https://kiln.example.test/gone"}} src/a.al:14',
    ]);
  });

  it("is a setting for a field of a setup record, with the literal text after it", async () => {
    const code = `table 70150 "Kiln Setup" { fields { field(1; "Base Url"; Text[250]) { } } }
codeunit 70151 Worker
{
    var
        Setup: Record "Kiln Setup";

    procedure Direct()
    var
        Client: HttpClient;
    begin
        Setup.Get();
        Client.Get(Setup."Base Url", Response);
        Client.Post(Setup."Base Url" + '/api/' + 'fire', Content, Response);
    end;

    procedure ViaVariable()
    var
        Client: HttpClient;
        Url: Text;
    begin
        Url := Setup."Base Url" + '/api/var';
        Client.Put(Url, Content, Response);
    end;

    procedure ViaProcedure()
    var
        Client: HttpClient;
    begin
        Client.Delete(BaseUrl() + '/api/proc', Response);
    end;

    procedure ViaRequest()
    var
        Request: HttpRequestMessage;
    begin
        Request.Method := 'POST';
        Request.SetRequestUri(Setup."Base Url" + '/api/req');
    end;

    procedure Foreign()
    var
        Other: Record "Other Setup";
        Client: HttpClient;
    begin
        Client.Get(Other."Remote Url" + '/x', Response);
    end;

    procedure OpenTail(Route: Text)
    var
        Client: HttpClient;
    begin
        Client.Get(Setup."Base Url" + '/api/' + Route, Response);
        Client.Get(Setup."Base Url" + Route + '/x', Response);
    end;

    local procedure BaseUrl(): Text
    begin
        Setup.Get();
        exit(Setup."Base Url");
    end;
}`;
    expect(await lines(code, ["http"])).toEqual([
      'http {"method":"GET","url":{"env":"Kiln Setup.Base Url"}} src/a.al:12',
      'http {"method":"POST","url":{"env":"Kiln Setup.Base Url","path":"/api/fire"}} src/a.al:13',
      'http {"method":"PUT","url":{"env":"Kiln Setup.Base Url","path":"/api/var"}} src/a.al:22',
      'http {"method":"DELETE","url":{"env":"Kiln Setup.Base Url","path":"/api/proc"}} src/a.al:29',
      'http {"method":"POST","url":{"env":"Kiln Setup.Base Url","path":"/api/req"}} src/a.al:37',
      'http {"method":"GET","url":{"env":"Other Setup.Remote Url","path":"/x"}} src/a.al:45',
      'http {"method":"GET","url":{"env":"Kiln Setup.Base Url"}} src/a.al:52',
      'http {"method":"GET","url":{"env":"Kiln Setup.Base Url"}} src/a.al:53',
    ]);
  });

  it("warns for a URL it can't follow to a setup field and literal text", async () => {
    const urls = ["Name + '/x'", "'/x' + Setup.\"Base Url\"", "Twice", 'Temp."Base Url"', "Counted()", "Url"];
    const code = `codeunit 70152 Worker
{
    var
        Setup: Record "Kiln Setup";

    procedure W(Name: Text; Suffix: Text)
    var
        Client: HttpClient;
        Temp: Record "Kiln Setup" temporary;
        Twice: Text;
        Url: Text;
    begin
        Twice := Setup."Base Url";
        Twice := Setup."Base Url" + '/b';
${urls.map((url) => `        Client.Get(${url}, Response);`).join("\n")}
    end;

    procedure Counted(): Text
    begin
        if Setup.Get() then
            exit(Setup."Base Url");
        exit('');
    end;
}`;
    const result = await run(code);
    expect(result.facts.filter((fact) => fact.fact === "http")).toEqual([]);
    expect(result.warnings).toHaveLength(urls.length);
    expect(result.warnings?.[0]).toBe(
      "src/a.al:15: an HTTP call whose URL isn't a literal or a setup field isn't reported.",
    );
  });
});

describe("al: imports", () => {
  it("is an import for the first reference from a file to each other file that declares the object", async () => {
    const files = {
      "src/b.al": "codeunit 70160 Helper { }",
      "src/c.al": "table 70161 Thing { }\nenum 70162 Colour { value(0; Red) { } }",
    };
    const code = `codeunit 70163 Worker
{
    var
        Helper: Codeunit helper;
        Thing: Record Thing;
        Again: Codeunit Helper;
    procedure W()
    var
        Colour: Enum Colour;
    begin
        Page.Run(Page::Missing);
    end;
}`;
    expect(await lines(code, ["import"], files)).toEqual([
      'import {"to":"src/b.al"} src/a.al:4',
      'import {"to":"src/c.al"} src/a.al:5',
    ]);
  });
});

describe("al: reading the code", () => {
  it("is deterministic: the same files give the same facts, whatever order they are listed in", async () => {
    const files = { "app.json": APP_JSON, "src/a.al": API(""), "src/b.al": API("").replace("firings", "kilns") };
    const forward = await al.extract({ ...memory(files), files: ["app.json", "src/a.al", "src/b.al"] });
    const backward = await al.extract({ ...memory(files), files: ["src/b.al", "src/a.al", "app.json"] });
    const sorted = (facts: typeof forward.facts) => facts.map((fact) => JSON.stringify(fact)).sort();
    expect(sorted(backward.facts)).toEqual(sorted(forward.facts));
  });

  it("warns for AL the parser can't read, and still reports what it can", async () => {
    const code = `${API("")}\ncodeunit 70170 Broken { procedure ( begin end }\n`;
    const result = await run(code);
    expect(result.facts.filter((fact) => fact.fact === "route")).toHaveLength(5);
    expect(
      result.warnings?.some((warning) => warning.startsWith("src/a.al:") && warning.includes("couldn't read")),
    ).toBe(true);
  });

  it("reads comments, strings and quoted names as AL does", async () => {
    const code = `/* page 70171 "Fake" { PageType = API; } */
codeunit 70171 "It's /* here */"
{
    procedure W()
    var
        Log: Record "Kiln Log"; // Log.Insert();
    begin
        Message('Log.Insert(); it''s ''quoted''');
        Log.Get();
    end;
}`;
    expect((await lines(code, ["data"])).map((line) => line.replace(/"store":\{[^}]*\},/, ""))).toEqual([
      'data {"collection":"Kiln Log","op":"read"} src/a.al:9',
    ]);
  });
});

describe("al: page actions", () => {
  const actions = (code: string) => lines(code, ["action"]);

  it("reports actions with an OnAction trigger or a RunObject, in areas and groups, unquoting names", async () => {
    const code = `page 70200 "Firing Card"
{
    actions
    {
        area(Processing)
        {
            action("Release Order")
            {
                trigger OnAction()
                begin
                end;
            }
            group(More)
            {
                action(Fire) { RunObject = page "Firing List"; }
                action(Idle) { Caption = 'Does nothing'; }
                separator(Sep) { }
            }
        }
        area(Promoted)
        {
            actionref(Fire_Promoted; Fire) { }
        }
    }
}`;
    expect(await actions(code)).toEqual([
      'action {"name":"Release Order","file":"src/a.al"} src/a.al:7',
      'action {"name":"Fire","file":"src/a.al"} src/a.al:15',
    ]);
  });

  it("reads the add blocks of a page extension, and skips modify, customaction and fileuploadaction", async () => {
    const code = `pageextension 70201 "Firing Ext" extends "Firing Card"
{
    actions
    {
        addafter("Release Order")
        {
            action("Re-fire") { trigger OnAction() begin end; }
        }
        addlast(Processing) { action(Last) { RunObject = codeunit X; } }
        addfirst(Processing) { group(G) { action(First) { trigger OnAction() begin end; } } }
        addbefore(Fire) { action(Before) { RunObject = page Y; } customaction(C) { } fileuploadaction(F) { } }
        modify(Fire) { trigger OnAction() begin end; }
    }
}`;
    expect((await actions(code)).map((line) => line.split('"')[3])).toEqual(["Re-fire", "Last", "First", "Before"]);
  });

  it("reports nothing for an action outside a page", async () => {
    expect(await actions("codeunit 70202 C { procedure P() begin end; }")).toEqual([]);
  });
});

describe("al: control add-in events", () => {
  const actions = (code: string) => lines(code, ["action"]);

  it("reports each trigger of a usercontrol, unquoting names, and nothing else on the page", async () => {
    const code = `page 70300 "Review Card"
{
    layout
    {
        area(Content)
        {
            field(Name; Rec.Name) { trigger OnValidate() begin end; }
            usercontrol(Review; "Review Addin")
            {
                ApplicationArea = All;
                trigger ReviewReady() begin end;
                trigger SelectValue(Field: Text) begin end;
                trigger "Odd Event"() begin end;
            }
        }
    }
    trigger OnOpenPage() begin end;
    procedure Reload() begin CurrPage.Review.Load(); end;
}`;
    expect(await actions(code)).toEqual([
      'action {"name":"ReviewReady","file":"src/a.al"} src/a.al:11',
      'action {"name":"SelectValue","file":"src/a.al"} src/a.al:12',
      'action {"name":"Odd Event","file":"src/a.al"} src/a.al:13',
    ]);
  });

  it("reports the same event of two pages once for each file, and a page extension's usercontrol", async () => {
    const facts = await lines(
      `page 70301 A { layout { area(Content) { usercontrol(M; "Map") { trigger MapReady() begin end; } } } }`,
      ["action"],
      {
        "src/b.al": `pageextension 70302 B extends A { layout { addafter(Name) { usercontrol(M2; "Map") { trigger MapReady() begin end; } } } }`,
      },
    );
    expect(facts).toEqual([
      'action {"name":"MapReady","file":"src/a.al"} src/a.al:1',
      'action {"name":"MapReady","file":"src/b.al"} src/b.al:1',
    ]);
  });

  it("doesn't report the procedures or events of a controladdin", async () => {
    const code = `controladdin "Map" { event MapReady(); procedure Show(D: JsonArray); }`;
    expect(await actions(code)).toEqual([]);
  });

  it("emits distinct insert, update, and delete verbs for record operations", async () => {
    const code = `codeunit 70305 Verbs
{
    procedure W()
    var
        Log: Record "Kiln Log";
    begin
        Log.Insert();
        Log.Modify();
        Log.Delete();
    end;
}`;
    const result = await run(code);
    const data = result.facts.filter((f) => f.fact === "data");
    expect(data.map((f) => (f.fact === "data" ? f.verb : undefined))).toEqual(["insert", "update", "delete"]);
  });
});
