import { describe, expect, it } from "vitest";
import type { ExtractInput } from "./extractor.ts";
import { python } from "./python.ts";

function memory(files: Record<string, string>): ExtractInput {
  return { root: "/repo", files: Object.keys(files).sort(), read: async (file) => files[file] ?? "" };
}

/** Each fact of the given kinds on a line: what it is, its fields and where it was found. */
async function lines(files: Record<string, string>, ...kinds: string[]): Promise<string[]> {
  const { facts } = await python.extract(memory(files));
  return facts
    .filter((fact) => kinds.includes(fact.fact))
    .map((fact) => {
      const { at, by: _by, fact: kind, ...rest } = fact;
      return `${kind} ${JSON.stringify(rest)} ${at.file}:${at.line}`;
    })
    .sort();
}

const REQUIREMENTS = `# the service
requests==2.32.3
azure-data-tables==12.5.0
azure-storage-blob>=12
azure-storage-queue
Pillow[extra]==11; python_version > "3"
-r more.txt
`;

describe("python: projects", () => {
  it("reads nothing from a repository without Python", async () => {
    const result = await python.extract(memory({ "requirements.txt": "requests", "index.js": "fetch('x')" }));
    expect(result).toEqual({ facts: [], covers: [] });
  });

  it("covers what it reads in each project with Python, and the stores of the SDKs the project declares", async () => {
    const files = { "a/requirements.txt": REQUIREMENTS, "a/m.py": "x = 1", "b/pyproject.toml": "", "b/n.py": "y = 2" };
    const { covers } = await python.extract(memory({ ...files, "c/requirements.txt": "requests" }));
    expect(covers.filter((cover) => cover.root === "a/")).toEqual([
      { kind: "import", root: "a/" },
      { kind: "package", root: "a/" },
      { kind: "http", root: "a/" },
      { kind: "env", root: "a/" },
      { kind: "data", root: "a/", store: { package: "pkg:pypi/azure-data-tables" } },
      { kind: "data", root: "a/", store: { package: "pkg:pypi/azure-storage-blob" } },
      { kind: "publish", root: "a/", store: { package: "pkg:pypi/azure-storage-queue" } },
    ]);
    // `c` has no Python, and `b` declares nothing.
    expect(covers.filter((cover) => cover.root === "c/")).toEqual([]);
    expect(covers.filter((cover) => cover.root === "b/")).toHaveLength(4);
  });

  it("leaves out the root's folder when other projects share the repository", async () => {
    const files = { "requirements.txt": "x", "t.py": "", "app/requirements.txt": "x", "app/m.py": "" };
    const { covers } = await python.extract(memory(files));
    expect(new Set(covers.map((cover) => cover.root))).toEqual(new Set(["app/"]));
  });

  it("skips virtualenvs and installed packages", async () => {
    const files = { "requirements.txt": "requests", ".venv/lib/x.py": "import requests", "m.py": "x = 1" };
    expect(await lines(files, "package")).toEqual([]);
  });
});

describe("python: imports", () => {
  const files = {
    "requirements.txt": "",
    "app/__init__.py": "",
    "app/a.py": "from .b import thing\nfrom . import c\nfrom .. import nothing\nimport app.d\nfrom app.d import x, y\n",
    "app/b.py": "thing = 1",
    "app/c.py": "import app.a as a\nimport app\n",
    "app/d/__init__.py": "x = 1\ny = 2",
    "tools/run.py": "import helper\nfrom app import a, b\nfrom app.c import *\n",
    "tools/helper.py": "",
    "src/pkg/__init__.py": "",
    "src/pkg/core.py": "",
    "main.py": "from pkg.core import go\nimport json\nimport requests\n",
  };

  it("resolves relative and absolute imports, once per pair of files", async () => {
    expect(await lines(files, "import")).toEqual([
      'import {"to":"app/__init__.py"} app/c.py:2',
      'import {"to":"app/a.py"} app/c.py:1',
      'import {"to":"app/a.py"} tools/run.py:2',
      'import {"to":"app/b.py"} app/a.py:1',
      'import {"to":"app/b.py"} tools/run.py:2',
      'import {"to":"app/c.py"} app/a.py:2',
      'import {"to":"app/c.py"} tools/run.py:3',
      'import {"to":"app/d/__init__.py"} app/a.py:4',
      'import {"to":"src/pkg/core.py"} main.py:1',
      'import {"to":"tools/helper.py"} tools/run.py:1',
    ]);
  });

  it("finds a package of a project's own code by a sibling import, and a src layout from the project's root", async () => {
    const found = await lines(files, "import");
    expect(found).toContain('import {"to":"tools/helper.py"} tools/run.py:1');
    expect(found).toContain('import {"to":"src/pkg/core.py"} main.py:1');
  });

  it("reports unresolved relative imports as unread", async () => {
    const found = await lines(files, "unread");
    expect(found).toContain('unread {"kind":"import","detail":"..","reason":"unresolved"} app/a.py:3');
  });
});

describe("python: packages", () => {
  const code = (imports: string) => ({
    "requirements.txt": REQUIREMENTS,
    "more.txt": "yaml\npyyaml==6\nGoogle_Cloud-Storage",
    "m.py": imports,
  });

  it("reports declared distributions, by the longest dotted prefix, and not the standard library or the undeclared", async () => {
    const found = await lines(
      code(
        "import os, json\nimport requests\nimport azure.data.tables\nfrom azure.storage.blob import BlobClient\nimport numpy\nfrom azure.core import x\n",
      ),
      "package",
    );
    expect(found).toEqual([
      'package {"package":"pkg:pypi/azure-data-tables"} m.py:3',
      'package {"package":"pkg:pypi/azure-storage-blob"} m.py:4',
      'package {"package":"pkg:pypi/requests"} m.py:2',
    ]);
  });

  it("maps the well-known names that differ", async () => {
    const files = {
      "requirements.txt":
        "Pillow\nPyYAML\npython-dateutil\nbeautifulsoup4\nPyJWT\npython-dotenv\nscikit-learn\nopencv-python-headless\npython-docx\npymupdf\ngoogle-cloud-storage",
      "m.py":
        "from PIL import Image\nimport yaml\nimport dateutil.parser\nimport bs4\nimport jwt\nimport dotenv\nimport sklearn.svm\nimport cv2\nimport docx\nimport fitz\nfrom google.cloud import storage\nimport google.cloud.storage\n",
    };
    expect((await lines(files, "package")).map((line) => line.split(" ")[1])).toEqual(
      [
        '{"package":"pkg:pypi/pillow"}',
        '{"package":"pkg:pypi/pyyaml"}',
        '{"package":"pkg:pypi/python-dateutil"}',
        '{"package":"pkg:pypi/beautifulsoup4"}',
        '{"package":"pkg:pypi/pyjwt"}',
        '{"package":"pkg:pypi/python-dotenv"}',
        '{"package":"pkg:pypi/scikit-learn"}',
        '{"package":"pkg:pypi/opencv-python-headless"}',
        '{"package":"pkg:pypi/python-docx"}',
        '{"package":"pkg:pypi/pymupdf"}',
        '{"package":"pkg:pypi/google-cloud-storage"}',
      ].sort(),
    );
  });

  it("reads the declarations of pyproject.toml, setup.cfg and setup.py", async () => {
    const files = {
      "a/pyproject.toml": `[project]\nname = "a"\ndependencies = [\n  "httpx>=0.27",\n  'rich',\n]\n[project.optional-dependencies]\ndev = ["pytest"]\n[tool.poetry.dependencies]\npython = "^3.11"\nflask = "^3"\n`,
      "a/m.py": "import httpx, rich, flask, pytest, python\n",
      "b/setup.cfg": "[options]\ninstall_requires =\n    click\n    attrs>=2\npackages = find:\n",
      "b/m.py": "import click, attrs, packages\n",
      "c/setup.py": "setup(name='c', install_requires=['tqdm', \"toml\"])\n",
      "c/m.py": "import tqdm, toml\n",
    };
    expect((await lines(files, "package")).map((line) => line.split(" ")[1]).sort()).toEqual(
      ["httpx", "rich", "flask", "pytest", "click", "attrs", "tqdm", "toml"]
        .map((name) => `{"package":"pkg:pypi/${name}"}`)
        .sort(),
    );
  });
});

describe("python: environment", () => {
  it("reads os.environ, os.environ.get and os.getenv, however os is imported", async () => {
    const code = `import os
import os as system
from os import environ, getenv as read

A = os.environ["A"]
B = os.environ.get("B", "x")
C = os.getenv("C")
D = system.environ["D"]
E = environ.get("E")
F = read("F")
os.environ["SET"] = "1"
G = os.environ[name]
`;
    expect((await lines({ "m.py": code }, "env")).map((line) => line.split(" ")[1])).toEqual(
      ["A", "B", "C", "D", "E", "F"].map((name) => `{"name":"${name}"}`),
    );
  });
});

describe("python: http", () => {
  const http = (code: string, extra: Record<string, string> = {}) =>
    lines({ "requirements.txt": "", "m.py": code, ...extra }, "http");

  it("reports module functions with their method and a literal URL", async () => {
    const code = `import requests, httpx
import urllib.request as ur
requests.get("https://api.example.com/a")
requests.post(url="https://api.example.com/b", json={})
httpx.request("DELETE", "https://api.example.com/c")
httpx.get(some_url)
ur.urlopen("https://api.example.com/d")
ur.urlopen("https://api.example.com/e", data=b"x")
ur.Request("https://api.example.com/f", method="PUT")
`;
    expect(await http(code)).toEqual(
      [
        'http {"method":"GET","url":{"literal":"https://api.example.com/a"}} m.py:3',
        'http {"method":"POST","url":{"literal":"https://api.example.com/b"}} m.py:4',
        'http {"method":"DELETE","url":{"literal":"https://api.example.com/c"}} m.py:5',
        'http {"method":"GET","url":{"literal":"https://api.example.com/d"}} m.py:7',
        'http {"method":"POST","url":{"literal":"https://api.example.com/e"}} m.py:8',
        'http {"method":"PUT","url":{"literal":"https://api.example.com/f"}} m.py:9',
      ].sort(),
    );
  });

  it("follows sessions and clients through locals, with, self and a base URL", async () => {
    const code = `import requests, httpx, aiohttp

class Api:
    def __init__(self):
        self.session = requests.Session()

    def one(self, id):
        return self.session.put(f"https://api.example.com/items/{id}")

def two():
    with httpx.Client(base_url="https://b.example.com") as client:
        client.get("/things")
        client.request("PATCH", "/x")

async def three():
    async with aiohttp.ClientSession() as session:
        await session.post("https://c.example.com/z")
`;
    expect(await http(code)).toEqual([
      'http {"method":"GET","url":{"literal":"https://b.example.com/things"}} m.py:12',
      'http {"method":"PATCH","url":{"literal":"https://b.example.com/x"}} m.py:13',
      'http {"method":"POST","url":{"literal":"https://c.example.com/z"}} m.py:17',
      'http {"method":"PUT","url":{"literal":"https://api.example.com/items/{}"}} m.py:8',
    ]);
  });

  it("reads an environment variable and what follows it, through constants, f-strings, + and urljoin", async () => {
    const code = `import os, requests
from urllib.parse import urljoin
BASE = os.environ["API_URL"]
HOST = "https://h.example.com"
requests.get(os.environ["API"] + "/x")
requests.get(f"{BASE}/y/{id}")
requests.get(urljoin(BASE, "/z"))
requests.get(BASE)
requests.get(os.getenv("OTHER", "").rstrip("/") + "/" + part)
requests.get(f"{HOST}/k")
requests.get("https://m.example.com/%s/v" % id)
requests.get("https://n.example.com/{}".format(id))
requests.get(f"{unknown}/q")
`;
    expect(await http(code)).toEqual(
      [
        'http {"method":"GET","url":{"env":"API","path":"/x"}} m.py:5',
        'http {"method":"GET","url":{"env":"API_URL","path":"/y/{}"}} m.py:6',
        'http {"method":"GET","url":{"env":"API_URL","path":"/z"}} m.py:7',
        'http {"method":"GET","url":{"env":"API_URL"}} m.py:8',
        'http {"method":"GET","url":{"env":"OTHER","path":"/{}"}} m.py:9',
        'http {"method":"GET","url":{"literal":"https://h.example.com/k"}} m.py:10',
        'http {"method":"GET","url":{"literal":"https://m.example.com/{}/v"}} m.py:11',
        'http {"method":"GET","url":{"literal":"https://n.example.com/{}"}} m.py:12',
        'http {"url":{"literal":"https://h.example.com"}} m.py:4',
      ].sort(),
    );
  });

  it("follows names assigned once in the function, parameterless methods and other files' constants", async () => {
    const files = {
      "app/__init__.py": "",
      "app/config.py": 'import os\nROOT = os.environ["ROOT_URL"]\nOWN = "https://own.example.com/v1"\n',
      "app/client.py": `import requests
from app import config
from .config import ROOT, OWN

class C:
    def base(self):
        return f"{ROOT}/api"

    def go(self):
        url = self.base() + "/go"
        requests.get(url)
        again = "https://a.example.com"
        again = "https://b.example.com"
        requests.get(again)
        requests.get(config.OWN + "/c")
        requests.get(self.base2() + "/d")
`,
    };
    expect(await lines({ "requirements.txt": "", ...files }, "http")).toEqual([
      'http {"method":"GET","url":{"env":"ROOT_URL","path":"/api/go"}} app/client.py:11',
      'http {"method":"GET","url":{"literal":"https://own.example.com/v1/c"}} app/client.py:15',
      'http {"url":{"literal":"https://own.example.com/v1"}} app/config.py:3',
    ]);
  });

  it("reports a base URL held by a module-level name or a parameter default, with no method", async () => {
    const code = `API = "https://api.example.com/v2"
RELATIVE = "/local"
def f(host="https://d.example.com", other=None):
    pass
`;
    expect(await http(code)).toEqual([
      'http {"url":{"literal":"https://api.example.com/v2"}} m.py:1',
      'http {"url":{"literal":"https://d.example.com"}} m.py:3',
    ]);
  });
});

describe("python: Azure SDK clients", () => {
  const code = (body: string) => ({ "requirements.txt": REQUIREMENTS, "m.py": body });
  const TABLES = '"package":"pkg:pypi/azure-data-tables"';
  const BLOBS = '"package":"pkg:pypi/azure-storage-blob"';

  it("reads tables made by a connection string or a service, with the operation of each call", async () => {
    const body = `from azure.data.tables import TableClient, TableServiceClient
import os

CONN = os.environ["CONN"]
a = TableClient.from_connection_string(CONN, table_name="Orders")
a.create_entity({})
a.get_entity("p", "r")
b = TableServiceClient.from_connection_string(CONN).get_table_client("Items")
b.delete_entity("p", "r")
for row in b.query_entities("x"):
    pass
c = TableServiceClient.from_connection_string(CONN).create_table_if_not_exists(os.environ["TABLE"])
c.upsert_entity({})
d = TableClient.from_connection_string(CONN, "Never")
`;
    expect(await lines(code(body), "data")).toEqual(
      [
        `data {"store":{${TABLES}},"collection":"${"$"}{TABLE}","op":"write","verb":"upsert"} m.py:13`,
        `data {"store":{${TABLES}},"collection":"Items","op":"delete","verb":"delete"} m.py:9`,
        `data {"store":{${TABLES}},"collection":"Items","op":"read"} m.py:10`,
        `data {"store":{${TABLES}},"collection":"Never"} m.py:14`,
        `data {"store":{${TABLES}},"collection":"Orders","op":"write","verb":"insert"} m.py:6`,
        `data {"store":{${TABLES}},"collection":"Orders","op":"read"} m.py:7`,
      ].sort(),
    );
  });

  it("follows a client held in an attribute and returned by a property, in a function-local import", async () => {
    const body = `import os

class Store:
    def __init__(self, table_name=None):
        self.table_name = table_name or os.environ.get("LEDGER", "ledger")
        self._client = None

    @property
    def client(self):
        if self._client is None:
            from azure.data.tables import TableServiceClient

            service = TableServiceClient.from_connection_string("x")
            self._client = service.create_table_if_not_exists(self.table_name)
        return self._client

    def put(self):
        self.client.upsert_entity({})
`;
    expect(await lines(code(body), "data")).toEqual([
      `data {"store":{${TABLES}},"collection":"\${LEDGER}","op":"write","verb":"upsert"} m.py:18`,
    ]);
  });

  it("reads containers and the blobs taken from them, by the container's name", async () => {
    const body = `from azure.storage.blob import BlobServiceClient, BlobClient
service = BlobServiceClient.from_connection_string("x")
container = service.get_container_client("docs")
container.upload_blob("a", b"")
blob = container.get_blob_client("a")
blob.download_blob()
BlobClient.from_connection_string("x", container_name="other", blob_name="b").delete_blob()
service.get_blob_client("third", "b").upload_blob(b"")
for item in container.list_blobs():
    pass
`;
    expect(await lines(code(body), "data")).toEqual([
      `data {"store":{${BLOBS}},"collection":"docs","op":"read"} m.py:6`,
      `data {"store":{${BLOBS}},"collection":"docs","op":"read"} m.py:9`,
      `data {"store":{${BLOBS}},"collection":"docs","op":"write","verb":"upload"} m.py:4`,
      `data {"store":{${BLOBS}},"collection":"other","op":"delete","verb":"delete"} m.py:7`,
      `data {"store":{${BLOBS}},"collection":"third","op":"write","verb":"upload"} m.py:8`,
    ]);
  });

  it("reads a queue send as a publish, with the queue's name", async () => {
    const body = `from azure.storage.queue import QueueClient, QueueServiceClient
q = QueueClient.from_connection_string("x", "jobs")
q.send_message("a")
r = QueueServiceClient.from_connection_string("x").get_queue_client(queue="other")
r.send_message("b")
r.receive_messages()
QueueClient.from_connection_string("x", unknown()).send_message("c")
`;
    expect(await lines(code(body), "publish")).toEqual([
      'publish {"topic":"jobs","store":{"package":"pkg:pypi/azure-storage-queue"}} m.py:3',
      'publish {"topic":"other","store":{"package":"pkg:pypi/azure-storage-queue"}} m.py:5',
    ]);
  });

  it("says nothing of a name it can't state, or a client it doesn't follow", async () => {
    const body = `from azure.data.tables import TableClient
def f(name, client):
    TableClient.from_connection_string("x", table_name=name).get_entity("p", "r")
    client.get_entity("p", "r")
`;
    expect(await lines(code(body), "data", "publish")).toEqual([]);
  });
});
