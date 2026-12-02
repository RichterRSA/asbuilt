import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadDesign } from "../design/load.ts";
import { diff } from "./diff.ts";
import { scanRepo } from "./run.ts";

const PYTHON = fileURLToPath(new URL("../../examples/python", import.meta.url));

describe("the Python example", async () => {
  const loaded = await loadDesign(`${PYTHON}/docs/design`);
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.problems));
  const scan = await scanRepo(PYTHON, loaded.design);
  const result = diff(loaded.design, scan);

  it("matches its design: nothing planned, nothing drifted, nothing unchecked", () => {
    const states = new Set([...result.items, ...result.connections].map((item) => item.state));
    expect([...states]).toEqual(["both"]);
    expect(result.problems).toEqual([]);
  });

  it("reaches the carrier, the table and the queue through names read from other modules", () => {
    expect(Object.keys(scan.datastores.parcels?.collections ?? {})).toEqual(["${PARCEL_TABLE}"]);
    expect(scan.datastores.parcels?.collections["${PARCEL_TABLE}"]?.ops).toEqual(["write", "read", "delete"]);
    expect(Object.keys(scan.datastores.events?.collections ?? {})).toEqual(["${EVENTS_QUEUE_NAME}"]);
    expect(scan.externals.carrier?.evidence.map((evidence) => evidence.file)).toContain("app/carrier.py");
  });

  it("finds the imports between the modules as component connections", () => {
    const pairs = scan.inner.map((connection) => `${connection.from} -> ${connection.to}`);
    expect(pairs).toContain("component:tracker/entry -> component:tracker/store");
    expect(pairs).toContain("component:tracker/notify -> component:tracker/config");
  });
});
