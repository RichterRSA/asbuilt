import { describe, expect, it } from "vitest";
import { al } from "./al.ts";

const APP_JSON = JSON.stringify({ id: "00000000-0000-0000-0000-000000000001", name: "Kiln", publisher: "Ember" });

async function routes(files: Record<string, string>) {
  const input = { root: "/repo", files: Object.keys(files).sort(), read: async (file: string) => files[file] ?? "" };
  const { facts } = await al.extract(input);
  return facts.filter((fact) => fact.fact === "route");
}

const TABLE = `table 70000 Firing
{
    fields
    {
        field(1; "Firing No."; Code[20]) { }
        field(2; Temperature; Decimal) { }
        field(3; Cycles; Integer) { }
        field(4; Done; Boolean) { }
        field(5; Started; DateTime) { }
        field(6; Kind; Enum "Firing Kind") { }
    }
}
tableextension 70001 FiringExt extends Firing
{
    fields { field(50000; Notes; Text[100]) { } }
}
`;

const PAGE = `page 70100 "Firing API"
{
    PageType = API;
    APIPublisher = 'ember';
    APIGroup = 'kilns';
    APIVersion = 'v1.0';
    EntityName = 'firing';
    EntitySetName = 'firings';
    SourceTable = Firing;
    layout
    {
        area(Content)
        {
            repeater(Group)
            {
                field(firingNo; Rec."Firing No.") { }
                field(temperature; Rec.Temperature) { }
                field(cycles; Rec.Cycles) { }
                field(done; Rec.Done) { }
                field(started; Rec.Started) { }
                field(kind; Rec.Kind) { }
                field(notes; Rec.Notes) { }
                field(id; Rec.SystemId) { }
                field(label; Label) { }
                part(lines; "Line API") { EntityName = 'line'; EntitySetName = 'lines'; }
            }
        }
    }
}
`;

describe("al: the shape of an API page", () => {
  it("types each field of the layout from the source table, and from its extensions", async () => {
    const found = await routes({ "app.json": APP_JSON, "src/t.al": TABLE, "src/p.al": PAGE });
    const get = found.find((f) => f.fact === "route" && f.method === "GET" && f.path.endsWith("({id})"));
    if (get?.fact !== "route") throw new Error("no route");
    const properties = (get.response as { properties: Record<string, unknown> }).properties;
    expect(properties).toEqual({
      "@odata.etag": { type: "string" },
      firingNo: { type: "string" },
      temperature: { type: "number" },
      cycles: { type: "integer" },
      done: { type: "boolean" },
      started: { type: "string" },
      kind: { type: "string" },
      notes: { type: "string" },
      id: { type: "string" },
      label: {},
      lines: { type: "array" },
    });
    expect((get.response as { required: string[] }).required).toContain("firingNo");
    expect(get.version).toBe("v1.0");
    expect(get.request).toBeUndefined();
  });

  it("answers a collection with the list OData wraps it in, and takes the entity's fields to create or change one", async () => {
    const found = await routes({ "app.json": APP_JSON, "src/t.al": TABLE, "src/p.al": PAGE });
    const shape = (method: string, list: boolean) => {
      const fact = found.find((f) => f.fact === "route" && f.method === method && f.path.endsWith("({id})") !== list);
      if (fact?.fact !== "route") throw new Error("no route");
      return fact;
    };
    const list = shape("GET", true).response as { properties: Record<string, { items?: { properties: object } }> };
    expect(Object.keys(list.properties)).toEqual(["@odata.context", "value"]);
    expect(Object.keys(list.properties.value?.items?.properties ?? {})).toContain("firingNo");
    const post = shape("POST", true);
    expect((post.request as { required: string[] }).required).toEqual([]);
    expect(Object.keys((post.response as { properties: object }).properties)).toContain("firingNo");
    expect(shape("PATCH", false).request).toBeDefined();
    expect(shape("DELETE", false).request).toBeUndefined();
    expect(shape("DELETE", false).response).toBeUndefined();
  });

  it("names the fields but not their types when the table isn't the app's", async () => {
    const page = PAGE.replace("SourceTable = Firing", "SourceTable = Customer");
    const found = await routes({ "app.json": APP_JSON, "src/p.al": page });
    const get = found.find((f) => f.fact === "route" && f.method === "GET" && f.path.endsWith("({id})"));
    const properties = (get?.fact === "route" ? get.response : undefined) as { properties: Record<string, unknown> };
    expect(properties.properties.temperature).toEqual({});
  });
});

describe("al: a call that sends or reads JSON", () => {
  it("is reported as unread, since the fields AL builds with JsonObject calls aren't read", async () => {
    const code = `codeunit 70200 "Sender"
{
    procedure Send()
    var
        Client: HttpClient;
        Content: HttpContent;
        Response: HttpResponseMessage;
        Body: JsonObject;
    begin
        Body.Add('containerNo', 'X');
        Client.Post('https://f.example.com/api/Classify', Content, Response);
    end;

    procedure Ping()
    var
        Client: HttpClient;
        Response: HttpResponseMessage;
    begin
        Client.Get('https://f.example.com/api/ping', Response);
    end;
}
`;
    const input = {
      root: "/repo",
      files: ["app.json", "src/s.al"],
      read: async (file: string) => (file === "app.json" ? APP_JSON : code),
    };
    const { facts } = await al.extract(input);
    expect(facts.filter((fact) => fact.fact === "unread")).toMatchObject([
      { kind: "shape", detail: "body or answer of POST https://f.example.com/api/Classify", at: { line: 11 } },
    ]);
  });
});
