import { describe, expect, it } from "vitest";
import type { ExtractInput } from "./extractor.ts";
import { pythonAzureFunctions } from "./python-azure-functions.ts";

function memory(files: Record<string, string>): ExtractInput {
  return { root: "/repo", files: Object.keys(files).sort(), read: async (file) => files[file] ?? "" };
}

const HEAD = "import azure.functions as func\n";
const APP = `${HEAD}app = func.FunctionApp()\n`;

async function run(code: string, files: Record<string, string> = {}) {
  return pythonAzureFunctions.extract(memory({ "api/host.json": "{}", "api/function_app.py": code, ...files }));
}

/** Each fact on a line: what it is, its fields and the line it was found on. */
async function lines(code: string, files: Record<string, string> = {}) {
  const { facts } = await run(code, files);
  return facts.map((fact) => {
    const { at, by: _by, fact: kind, ...rest } = fact;
    return `${kind} ${JSON.stringify(rest)} @${at.line}`;
  });
}

describe("python-azure-functions: http", () => {
  it("defaults to every method, the function's name as the route, the api prefix and the app's level", async () => {
    const code = `${APP}\n@app.route()\ndef ping(req):\n    pass\n`;
    expect(await lines(code)).toEqual(['route {"method":"ANY","path":"/api/ping","handler":"ping","auth":"key"} @4']);
  });

  it("reads methods, route, function_name and the route's own level", async () => {
    const code = `${APP}
@app.function_name(name="named")
@app.route(route="items/{id:int}/{slug?}", methods=["put", func.HttpMethod.DELETE], auth_level=func.AuthLevel.ANONYMOUS)
def a(req):
    pass

@app.route("files/{*rest}", None, None, ("GET",), "admin")
def b(req):
    pass

@app.route(auth_level="Anonymous")
async def c(req):
    pass

@app.function_name("renamed")
@app.route()
def d(req):
    pass
`;
    expect(await lines(code)).toEqual([
      'route {"method":"PUT","path":"/api/items/{id}/{slug}","handler":"a","auth":"none"} @5',
      'route {"method":"DELETE","path":"/api/items/{id}/{slug}","handler":"a","auth":"none"} @5',
      'route {"method":"GET","path":"/api/files/{...rest}","handler":"b","auth":"key"} @9',
      'route {"method":"ANY","path":"/api/c","handler":"c","auth":"none"} @13',
      'route {"method":"ANY","path":"/api/renamed","handler":"d","auth":"key"} @18',
    ]);
  });

  it("maps the app's level: anonymous is none, function and admin are key", async () => {
    const make = (level: string) =>
      `${HEAD}app = func.FunctionApp(http_auth_level=${level})\n@app.route(route="x")\ndef f(req):\n    pass\n`;
    expect(await lines(make("func.AuthLevel.ANONYMOUS"))).toEqual([
      'route {"method":"ANY","path":"/api/x","handler":"f","auth":"none"} @3',
    ]);
    expect(await lines(make("func.AuthLevel.ADMIN"))).toEqual([
      'route {"method":"ANY","path":"/api/x","handler":"f","auth":"key"} @3',
    ]);
    expect(await lines(make('"ANONYMOUS"'))).toEqual([
      'route {"method":"ANY","path":"/api/x","handler":"f","auth":"none"} @3',
    ]);
    // The library indexes the app's string by member name, so this raises there: not stated.
    expect(await lines(make('"anonymous"'))).toEqual(['route {"method":"ANY","path":"/api/x","handler":"f"} @3']);
    expect(await lines(make("os.environ.get('LEVEL', 'ANONYMOUS')"))).toEqual([
      'route {"method":"ANY","path":"/api/x","handler":"f"} @3',
    ]);
  });

  it("takes the prefix from host.json, which may be empty", async () => {
    const code = `${APP}@app.route(route="v/{x}")\ndef f(req):\n    pass\n`;
    const host = (prefix: unknown) => ({
      "api/host.json": JSON.stringify({ extensions: { http: { routePrefix: prefix } } }),
    });
    expect(await lines(code, host(""))).toEqual([
      'route {"method":"ANY","path":"/v/{x}","handler":"f","auth":"key"} @3',
    ]);
    expect(await lines(code, host("v2"))).toEqual([
      'route {"method":"ANY","path":"/v2/v/{x}","handler":"f","auth":"key"} @3',
    ]);
    expect(await lines(code, host(7))).toEqual([]);
  });

  it("resolves a constant assigned once, and leaves out what isn't a string", async () => {
    const code = `${HEAD}from azure.functions import AuthLevel as L
ROUTE = "r/{id}"
TWICE = "a"
TWICE = "b"
app = func.FunctionApp(http_auth_level=L.ANONYMOUS)

@app.route(route=ROUTE, methods=["GET"])
def a(req):
    pass

@app.route(route=TWICE)
def b(req):
    pass

@app.route(route=os.environ.get("R", "x"))
def c(req):
    pass

@app.route(route=f"x/{ROUTE}")
def d(req):
    pass

@app.route(route="e", methods=METHODS)
def e(req):
    pass

@app.route(route="g", methods=["GET", verb])
def g(req):
    pass

@app.route(route="h", auth_level=compute())
def h(req):
    pass

@app.route(route=ROUTE, **extra)
def i(req):
    pass
`;
    expect(await lines(code)).toEqual([
      'route {"method":"GET","path":"/api/r/{id}","handler":"a","auth":"none"} @8',
      'route {"method":"ANY","path":"/api/h","handler":"h"} @32',
    ]);
  });

  it("ignores decorators of objects that aren't a FunctionApp or Blueprint", async () => {
    const code = `${HEAD}app = something()\n@app.route(route="x")\ndef f(req):\n    pass\n`;
    expect(await lines(code)).toEqual([]);
  });
});

describe("python-azure-functions: blueprints", () => {
  it("treats a blueprint's functions as the app's, with the app's level", async () => {
    const bp = `${HEAD}bp = func.Blueprint()\n@bp.route(route="b")\ndef b(req):\n    pass\n\n@bp.route(route="c", auth_level=func.AuthLevel.FUNCTION)\ndef c(req):\n    pass\n`;
    const app = `${HEAD}import blueprints\napp = func.FunctionApp(http_auth_level=func.AuthLevel.ANONYMOUS)\napp.register_functions(blueprints.bp)\n`;
    const out = await lines(app, { "api/blueprints.py": bp });
    expect(out).toEqual([
      'route {"method":"ANY","path":"/api/b","handler":"b","auth":"none"} @3',
      'route {"method":"ANY","path":"/api/c","handler":"c","auth":"key"} @7',
    ]);
  });

  it("is read whether or not register_functions is called, and leaves the level out when the apps disagree", async () => {
    const bp = `${HEAD}bp = func.Blueprint()\n@bp.route(route="b")\ndef b(req):\n    pass\n`;
    const two = `${HEAD}a = func.FunctionApp()\nb = func.FunctionApp(http_auth_level=func.AuthLevel.ANONYMOUS)\n`;
    expect(await lines(two, { "api/bp.py": bp })).toEqual(['route {"method":"ANY","path":"/api/b","handler":"b"} @3']);
    expect(await lines(bp)).toEqual(['route {"method":"ANY","path":"/api/b","handler":"b"} @3']);
  });
});

describe("python-azure-functions: timers and triggers", () => {
  it("reports a timer's schedule as written, named for the function", async () => {
    const code = `${APP}
@app.timer_trigger(arg_name="t", schedule="0 */5 * * * *", run_on_startup=True)
def tick(t):
    pass

@app.function_name(name="nightly")
@app.timer_trigger("t", "%NIGHTLY%")
def night(t):
    pass

@app.timer_trigger(arg_name="t", schedule=os.environ["S"])
def dynamic(t):
    pass
`;
    expect(await lines(code)).toEqual([
      'schedule {"name":"tick","cron":"0 */5 * * * *","once":false,"handler":"tick"} @4',
      'schedule {"name":"nightly","cron":"${NIGHTLY}","once":false,"handler":"night"} @9',
      'schedule {"name":"dynamic","cron":"${S}","once":false,"handler":"dynamic"} @13',
    ]);
  });

  it("reads each trigger's name, source and connection", async () => {
    const code = `${APP}
@app.queue_trigger(arg_name="m", queue_name="jobs", connection="JOBS")
def q(m):
    pass

@app.queue_trigger(arg_name="m", queue_name="local")
def q2(m):
    pass

@app.service_bus_queue_trigger(arg_name="m", queue_name="orders", connection="SB")
def sbq(m):
    pass

@app.service_bus_topic_trigger(arg_name="m", topic_name="events", subscription_name="s", connection="SB")
def sbt(m):
    pass

@app.event_hub_message_trigger(arg_name="m", event_hub_name="hub", connection="EH")
def eh(m):
    pass

@app.blob_trigger(arg_name="b", path="uploads/{name}", connection="")
def blob(b):
    pass

@app.cosmos_db_trigger(arg_name="d", database_name="db", container_name="items", connection="COSMOS")
def cosmos(d):
    pass
`;
    expect(await lines(code)).toEqual([
      'subscribe {"topic":"jobs","source":"queue","store":{"env":"JOBS"},"handler":"q"} @4',
      'subscribe {"topic":"local","source":"queue","store":{"env":"AzureWebJobsStorage"},"handler":"q2"} @8',
      'subscribe {"topic":"orders","source":"queue","store":{"env":"SB"},"handler":"sbq"} @12',
      'subscribe {"topic":"events","source":"pubsub","store":{"env":"SB"},"handler":"sbt"} @16',
      'subscribe {"topic":"hub","source":"stream","store":{"env":"EH"},"handler":"eh"} @20',
      'subscribe {"topic":"uploads/{name}","source":"storage","store":{"env":"AzureWebJobsStorage"},"handler":"blob"} @24',
      'subscribe {"topic":"items","source":"database","store":{"env":"COSMOS"},"handler":"cosmos"} @28',
    ]);
  });

  it("skips names that aren't strings and keeps an unstated connection out of the store", async () => {
    const code = `${APP}
@app.queue_trigger(arg_name="m", queue_name=NAME, connection="X")
def a(m):
    pass

@app.queue_trigger(arg_name="m", queue_name="jobs", connection=os.getenv("C"))
def b(m):
    pass

@app.service_bus_queue_trigger(arg_name="m", queue_name="orders", connection="SB")
@app.event_grid_trigger(arg_name="e")
def c(m):
    pass
`;
    expect(await lines(code)).toEqual([
      'subscribe {"topic":"jobs","source":"queue","handler":"b"} @8',
      'subscribe {"topic":"orders","source":"queue","store":{"env":"SB"},"handler":"c"} @12',
    ]);
  });
});

describe("python-azure-functions: outputs", () => {
  it("reports each output decorator of a function with a trigger", async () => {
    const code = `${APP}
@app.route(route="go")
@app.queue_output(arg_name="o", queue_name="jobs", connection="JOBS")
@app.service_bus_queue_output(arg_name="o2", queue_name="orders", connection="SB")
@app.service_bus_topic_output(arg_name="o3", topic_name="events", connection="SB")
@app.event_hub_output(arg_name="o4", event_hub_name="hub", connection="EH")
@app.queue_output(arg_name="o5", queue_name="local", connection="")
@app.queue_output(arg_name="o6", queue_name=name_of(), connection="X")
@app.blob_output(arg_name="o7", path="p", connection="X")
def go(req, o):
    pass

@app.queue_output(arg_name="o", queue_name="alone", connection="X")
def lonely(o):
    pass
`;
    expect(await lines(code)).toEqual([
      'route {"method":"ANY","path":"/api/go","handler":"go","auth":"key"} @4',
      'publish {"topic":"jobs","store":{"env":"JOBS"}} @5',
      'publish {"topic":"orders","store":{"env":"SB"}} @6',
      'publish {"topic":"events","store":{"env":"SB"}} @7',
      'publish {"topic":"hub","store":{"env":"EH"}} @8',
      'publish {"topic":"local","store":{"env":"AzureWebJobsStorage"}} @9',
    ]);
  });
});

describe("python-azure-functions: v1 and apps", () => {
  it("reads function.json folders of an app, with the v1 defaults", async () => {
    const files = {
      "api/requirements.txt": "azure-functions==1.20.0\nrequests\n",
      "api/ping/function.json": JSON.stringify({
        bindings: [{ type: "httpTrigger", direction: "in", name: "req" }],
      }),
      "api/ping/__init__.py": "def main(req):\n    pass\n",
    };
    const { facts } = await pythonAzureFunctions.extract(memory({ "api/host.json": "{}", ...files }));
    expect(facts.map((fact) => ({ ...fact, at: undefined }))).toEqual([
      { fact: "route", method: "ANY", path: "/api/ping", auth: "key", at: undefined },
    ]);
  });

  it("finds an app by its import or its requirements, and nothing else", async () => {
    const plain = { "svc/host.json": "{}", "svc/app.py": "import flask\n" };
    expect(await pythonAzureFunctions.extract(memory(plain))).toEqual({ facts: [], covers: [], warnings: [] });
    const durable = { "svc/host.json": "{}", "svc/requirements.txt": "azure-functions-durable\n" };
    expect((await pythonAzureFunctions.extract(memory(durable))).covers).toEqual([]);
    const named = { "svc/host.json": "{}", "svc/requirements.txt": "Azure_Functions>=1\n" };
    expect((await pythonAzureFunctions.extract(memory(named))).covers.map((cover) => cover.root)).toEqual([
      "svc/",
      "svc/",
      "svc/",
      "svc/",
    ]);
    const code = { "host.json": "{}", "function_app.py": `${APP}@app.route()\ndef f(r):\n    pass\n` };
    expect((await pythonAzureFunctions.extract(memory(code))).facts).toHaveLength(1);
  });

  it("covers the four kinds in the app's folder, and skips virtual environments", async () => {
    const venv = { ".venv/lib/azure/functions/x.py": `${APP}@app.route()\ndef f(r):\n    pass\n` };
    const out = await run(`${APP}@app.route()\ndef f(r):\n    pass\n`, venv);
    expect(out.covers).toEqual([
      { kind: "route", root: "api/" },
      { kind: "schedule", root: "api/" },
      { kind: "subscribe", root: "api/" },
      { kind: "publish", root: "api/" },
    ]);
    expect(out.facts).toHaveLength(1);
  });
});

describe("app settings", () => {
  it("writes a name read from the environment as ${Name}, but not a route or a connection", async () => {
    const code = `${APP}import os
from os import environ, getenv

@app.queue_trigger(arg_name="m", queue_name=os.environ.get("JOBS_QUEUE", "jobs"))
def a(m):
    pass

@app.service_bus_topic_trigger(arg_name="m", topic_name=environ["EVENTS"], subscription_name="s", connection="BUS")
def b(m):
    pass

@app.queue_trigger(arg_name="m", queue_name=getenv("MAIL"), connection=os.environ["STORAGE"])
def c(m):
    pass

@app.route(route=os.environ.get("R"))
def d(req):
    pass
`;
    expect(await lines(code)).toEqual([
      'subscribe {"topic":"${JOBS_QUEUE}","source":"queue","store":{"env":"AzureWebJobsStorage"},"handler":"a"} @6',
      'subscribe {"topic":"${EVENTS}","source":"pubsub","store":{"env":"BUS"},"handler":"b"} @10',
      'subscribe {"topic":"${MAIL}","source":"queue","handler":"c"} @14',
    ]);
  });
});

describe("what it can't read", () => {
  it("says so, at the decorator, instead of reporting nothing in silence", async () => {
    const code = `${APP}@app.queue_trigger(arg_name="m", queue_name=names.jobs)
def work(m):
    pass
`;
    const out = await run(code);
    expect(out.facts).toEqual([]);
    const line = APP.split("\n").length;
    expect(out.warnings).toEqual([
      `api/function_app.py:${line}: @queue_trigger isn't stated in literals the extractor can read, so it isn't reported.`,
    ]);
  });
});

describe("python-azure-functions: shapes", () => {
  async function route(code: string, method = "POST") {
    const { facts } = await run(code);
    const found = facts.find((fact) => fact.fact === "route" && fact.method === method);
    if (found?.fact !== "route") throw new Error("no route");
    return { found, facts };
  }

  it("reads the keys a handler takes from get_json and the dict it answers with", async () => {
    const { found } = await route(`${APP}
@app.route(route="ClassifyScan", methods=["POST"])
def classify(req: func.HttpRequest) -> func.HttpResponse:
    body = req.get_json()
    scan = body["scanId"]
    label = body.get("containerNo", "")
    for item in body["items"]:
        print(item["sku"])
    result = {"kind": "dry", "slot": 4, "tags": ["a"], "ok": True}
    return func.HttpResponse(json.dumps(result), status_code=200)
`);
    expect(found.request).toEqual({
      type: "object",
      properties: {
        scanId: {},
        containerNo: {},
        items: { type: "array", items: { type: "object", properties: { sku: {} }, required: [] } },
      },
      required: [],
    });
    expect(found.response).toEqual({
      type: "object",
      properties: {
        kind: { type: "string" },
        slot: { type: "integer" },
        tags: { type: "array", items: { type: "string" } },
        ok: { type: "boolean" },
      },
      required: ["kind", "slot", "tags", "ok"],
    });
  });

  it("reads a pydantic model or dataclass the body is validated with", async () => {
    const { found } = await route(`${APP}
class Scan(BaseModel):
    container_no: str
    weight: float | None = None
    scan_id: int
    tags: list[str] = []

@app.route(route="s", methods=["POST"])
def s(req):
    scan = Scan(**req.get_json())
    return func.HttpResponse("ok")
`);
    expect(found.request).toEqual({
      type: "object",
      properties: {
        container_no: { type: "string" },
        weight: { type: ["number", "null"] },
        scan_id: { type: "integer" },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["container_no", "scan_id"],
    });
    expect(found.response).toBeUndefined();
  });

  it("leaves error answers out, and reports an upstream body passed on as unread", async () => {
    const { found, facts } = await route(
      `${APP}
@app.route(route="p", methods=["GET"])
def p(req):
    r = requests.get("https://x.example/api")
    if r.status_code != 200:
        return func.HttpResponse(json.dumps({"error": "bad"}), status_code=502)
    return func.HttpResponse(r.text, status_code=200)
`,
      "GET",
    );
    expect(found.response).toBeUndefined();
    expect(facts.filter((fact) => fact.fact === "unread")).toMatchObject([
      { kind: "shape", detail: "response of GET /api/p", at: { line: 4 } },
    ]);
  });
});
