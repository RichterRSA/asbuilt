import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../cli.ts";
import type { Design } from "../design/check.ts";
import { loadDesign } from "../design/load.ts";
import { failsCheck } from "./base.ts";
import { compareDiffs } from "./change.ts";
import { compareContracts, contractExchanges } from "./contracts.ts";
import { diff } from "./diff.ts";
import { scanRepo } from "./run.ts";

const ROOT = fileURLToPath(new URL("../../examples/contracts", import.meta.url));
const BC = join(ROOT, "bc");
const repos = { "func-py": join(ROOT, "func-py"), "func-node": join(ROOT, "func-node") };
const ROUTE = "GET /api/harbourline/yard/v1.0/companies({companyId})/containers";

async function load(): Promise<Design> {
  const loaded = await loadDesign(join(BC, "docs/design"));
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.problems));
  return loaded.design;
}

describe("a mismatch between a BC API page and the Functions that read it", () => {
  afterEach(() => vi.restoreAllMocks());

  it("catches the Python function reading a field the page and the design don't have", async () => {
    const design = await load();
    const result = diff(design, await scanRepo(BC, design, { repos }));
    const found = result.problems.find((p) => p.contract?.from === "service:func-py");
    expect(found?.message).toBe(
      `contract service:func-py -> service:bc ${ROUTE}: response field value[].containerNumber is needed by the caller but not sent by the design.`,
    );
    expect(found?.contract).toMatchObject({ kind: "missing", direction: "response", path: "value[].containerNumber" });
    expect(found?.contract?.sides).toEqual([
      { side: "design", file: "system.yaml" },
      { side: "caller", file: "func-py:function_app.py", line: 12 },
      { side: "receiver", file: "src/Pages/ContainerApi.Page.al", line: 8 },
    ]);
  });

  it("catches the Node function reading a field as another type", async () => {
    const design = await load();
    const result = diff(design, await scanRepo(BC, design, { repos }));
    const found = result.problems.find((p) => p.contract?.from === "service:func-node");
    expect(found?.message).toContain("response field value[].slot is string for the design but number for the caller.");
    expect(found?.contract?.sides.map((s) => s.side)).toEqual(["design", "caller", "receiver"]);
    expect(found?.file).toBe("func-node:src/slots.ts");
    expect(found?.line).toBe(11);
  });

  it("compares the callers with the page itself when the design has no contract", async () => {
    const design = await load();
    design.system.connections = (design.system.connections ?? []).map(({ contract: _, ...rest }) => rest);
    const result = diff(design, await scanRepo(BC, design, { repos }));
    const kinds = result.problems.map((p) => `${p.contract?.from} ${p.contract?.kind} ${p.contract?.path}`);
    expect(kinds).toEqual(["service:func-node type value[].slot", "service:func-py missing value[].containerNumber"]);
    expect(result.items.some((i) => i.ref.startsWith("contract:"))).toBe(false);
  });

  it("states each designed operation as an item", async () => {
    const design = await load();
    const result = diff(design, await scanRepo(BC, design, { repos }));
    const items = result.items.filter((i) => i.ref.startsWith("contract:"));
    expect(items.map((i) => i.state)).toEqual(["both", "both"]);
  });

  it("flags a version the design and the page differ in", async () => {
    const design = await load();
    for (const connection of design.system.connections ?? []) {
      if (connection.contract !== undefined) connection.contract.version = "v2.0";
    }
    const result = diff(design, await scanRepo(BC, design, { repos }));
    const versions = result.problems.filter((p) => p.contract?.kind === "version");
    expect(versions).toHaveLength(2);
    expect(versions[0]?.message).toContain("the design says version v2.0, the code v1.0");
  });

  it("fails check, naming both sides", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const code = await main([
      "check",
      BC,
      "--repo",
      `func-py=${repos["func-py"]}`,
      "--repo",
      `func-node=${repos["func-node"]}`,
    ]);
    expect(code).toBe(1);
    const out = log.mock.calls.join("\n");
    expect(out).toContain("response field value[].containerNumber is needed by the caller");
    expect(out).toContain(
      "(design system.yaml; caller func-py:function_app.py:12; receiver src/Pages/ContainerApi.Page.al:8)",
    );
  });

  it("leaves a contract unchecked where a repo isn't there, and reports no mismatch it can't see", async () => {
    const design = await load();
    const result = diff(design, await scanRepo(BC, design));
    expect(result.problems.filter((p) => p.contract !== undefined)).toEqual([]);
    expect(result.items.filter((i) => i.ref.startsWith("contract:")).map((i) => i.state)).toEqual([
      "unchecked",
      "unchecked",
    ]);
  });

  it("fails a change only for the mismatch it brings, not one the base already had", async () => {
    const design = await load();
    const after = diff(design, await scanRepo(BC, design, { repos }));
    const before = { ...after, problems: after.problems.filter((p) => p.contract?.from !== "service:func-node") };
    const change = compareDiffs(before, after);
    expect(change.problems.map((p) => p.contract?.from)).toEqual(["service:func-node"]);
    expect(failsCheck(change)).toBe(true);
    expect(failsCheck(compareDiffs(after, after))).toBe(false);
  });
});

describe("the sides of each contract", () => {
  it("gives the design, the receiver and each caller of a route, with the evidence of each", async () => {
    const design = await load();
    const scan = await scanRepo(BC, design, { repos });
    const exchanges = contractExchanges(design, scan);
    expect(exchanges.map((e) => `${e.from} ${e.to}`)).toEqual([
      "service:func-py service:bc",
      "service:func-node service:bc",
    ]);
    const py = exchanges[0];
    expect(py).toMatchObject({
      ref: `contract:service:func-py service:bc ${ROUTE}`,
      route: ROUTE,
      state: "both",
      version: { design: "v1.0", code: { value: "v1.0", at: { file: "src/Pages/ContainerApi.Page.al", line: 8 } } },
    });
    expect(py?.design?.response?.properties?.value?.items?.properties).toHaveProperty("containerNo");
    expect(py?.design?.request).toBeUndefined();
    expect(py?.receiver?.response?.at).toMatchObject({ file: "src/Pages/ContainerApi.Page.al", line: 8 });
    expect(py?.callers).toHaveLength(1);
    expect(py?.callers[0]).toMatchObject({
      service: "func-py",
      method: "GET",
      at: { file: "func-py:function_app.py", line: 12 },
    });
    expect(py?.callers[0]?.read).toBeDefined();
    expect(py?.callers[0]).not.toHaveProperty("sent");
  });

  it("is what the contract items and problems of the diff are made of", async () => {
    const design = await load();
    const scan = await scanRepo(BC, design, { repos });
    const { items, problems } = compareContracts(design, scan);
    expect(items.map((i) => [i.ref, i.state])).toEqual(contractExchanges(design, scan).map((e) => [e.ref, e.state]));
    expect(problems.length).toBeGreaterThan(0);
    expect(diff(design, scan).problems.filter((p) => p.contract !== undefined)).toEqual(problems);
  });

  it("has an exchange with no ref for a call the design has no contract for", async () => {
    const design = await load();
    for (const connection of design.system.connections ?? []) delete connection.contract;
    const scan = await scanRepo(BC, design, { repos });
    const exchanges = contractExchanges(design, scan);
    expect(exchanges.length).toBe(2);
    for (const exchange of exchanges) {
      expect(exchange.ref).toBeUndefined();
      expect(exchange.state).toBeUndefined();
      expect(exchange.design).toBeUndefined();
      expect(exchange.receiver?.response).toBeDefined();
      expect(exchange.route).toBe(ROUTE);
    }
  });
});
