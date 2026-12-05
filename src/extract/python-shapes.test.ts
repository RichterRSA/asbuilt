import { describe, expect, it } from "vitest";
import type { ExtractInput } from "./extractor.ts";
import { python } from "./python.ts";

function memory(files: Record<string, string>): ExtractInput {
  return { root: "/repo", files: Object.keys(files).sort(), read: async (file) => files[file] ?? "" };
}

async function calls(code: string) {
  const { facts } = await python.extract(memory({ "requirements.txt": "requests\nhttpx\n", "m.py": code }));
  return facts;
}

const http = (facts: Awaited<ReturnType<typeof calls>>, method: string) => {
  const found = facts.find((fact) => fact.fact === "http" && fact.method === method);
  if (found?.fact !== "http") throw new Error(`no ${method}`);
  return found;
};

describe("python: the shapes of HTTP calls", () => {
  it("reads the dict sent as json= and the keys used of the answer", async () => {
    const found = http(
      await calls(`import requests

def classify(container_no):
    payload = {"containerNo": container_no, "scanId": 7, "tags": ["a"]}
    r = requests.post("https://f.example.com/api/ClassifyScan", json=payload, timeout=5)
    data = r.json()
    return data["kind"], data.get("slot")
`),
      "POST",
    );
    expect(found.sent).toEqual({
      type: "object",
      properties: { containerNo: {}, scanId: { type: "integer" }, tags: { type: "array", items: { type: "string" } } },
      required: ["containerNo", "scanId", "tags"],
    });
    expect(found.read).toEqual({ type: "object", properties: { kind: {}, slot: {} }, required: [] });
  });

  it("follows .json() on the call itself, keys into lists, and loops over items", async () => {
    const found = http(
      await calls(`import requests

def containers(tenant, company):
    for c in requests.get(f"https://bc.example.com/v2.0/{tenant}/production/api/h/y/v1.0/companies({company})/containers").json()["value"]:
        print(c["containerNo"], c.get("slot"))
`),
      "GET",
    );
    expect(found.read).toEqual({
      type: "object",
      properties: {
        value: { type: "array", items: { type: "object", properties: { containerNo: {}, slot: {} }, required: [] } },
      },
      required: [],
    });
  });

  it("works through a session, and for httpx; and reads nothing where the answer isn't used as JSON", async () => {
    const facts = await calls(`import requests
import httpx

def a():
    s = requests.Session()
    r = s.get("https://api.example.com/a")
    return r.json()["id"]

def b():
    r = httpx.get("https://api.example.com/b")
    return r.text
`);
    expect(http(facts, "GET").read).toEqual({ type: "object", properties: { id: {} }, required: [] });
    const b = facts
      .filter((fact) => fact.fact === "http")
      .find((fact) => "literal" in fact.url && fact.url.literal.endsWith("/b"));
    expect(b?.fact === "http" && b.read).toBeUndefined();
  });

  it("reports a body sent that isn't built in place as unread", async () => {
    const facts = await calls(`import requests

def go(payload):
    requests.put("https://api.example.com/x", json=payload)
`);
    expect(facts.filter((fact) => fact.fact === "unread")).toMatchObject([
      { kind: "shape", detail: "body sent of PUT https://api.example.com/x" },
    ]);
    expect(http(facts, "PUT").sent).toBeUndefined();
  });
});
