import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../cli.ts";
import { loadDesign } from "../design/load.ts";
import { type Diff, diff } from "./diff.ts";
import { checkouts } from "./repos.ts";
import { checkRepo, scanRepo } from "./run.ts";

const YARD = fileURLToPath(new URL("../../examples/yard", import.meta.url));
const PLANNER = join(YARD, "yard-planner");
const SCANNER = join(YARD, "scan-function");

function states(result: Diff): Record<string, string> {
  return Object.fromEntries([...result.items, ...result.connections].map((item) => [item.ref, item.state]));
}

describe("the yard example: one design of two repos", async () => {
  const loaded = await loadDesign(join(PLANNER, "docs/design"));
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.problems));
  const design = loaded.design;

  it("finds the other repo at its path from the primary one, or where it is given", () => {
    expect(checkouts(PLANNER, design)).toEqual({ "scan-function": SCANNER });
    expect(checkouts(PLANNER, design, { "scan-function": "/elsewhere" })).toEqual({ "scan-function": "/elsewhere" });
  });

  it("checks both repos: each service's globs match its own repo's files", async () => {
    const scan = await scanRepo(PLANNER, design, { repos: { "scan-function": SCANNER } });
    const result = diff(design, scan);
    expect(scan.absent).toBeUndefined();
    expect(scan.conflicts).toEqual([]);
    expect(result.problems).toEqual([]);
    expect(Object.values(states(result)).every((state) => state === "both")).toBe(true);
    expect(scan.services["scan-function"]?.files).toBe(3);
  });

  it("draws the calls each way, and the product's own API stays the product's", async () => {
    const scan = await scanRepo(PLANNER, design, { repos: { "scan-function": SCANNER } });
    const between = (from: string, to: string) =>
      scan.connections.find((c) => c.from === from && c.to === to)?.evidence.map((e) => `${e.file}:${e.line}`);
    expect(between("service:yard-planner", "service:scan-function")).toEqual([
      "src/Codeunits/ScanClient.Codeunit.al:11",
      "src/Codeunits/ScanClient.Codeunit.al:22",
    ]);
    expect(between("service:scan-function", "service:yard-planner")).toEqual(["scan-function:function_app.py:12"]);
    expect(between("service:scan-function", "external:business-central")).toEqual(["scan-function:function_app.py:13"]);
  });

  it("leaves a repo with no checkout unchecked, and what only it reaches", async () => {
    const scan = await scanRepo(PLANNER, design);
    const result = diff(design, scan);
    expect(scan.absent).toEqual(["scan-function"]);
    expect(states(result)).toMatchObject({
      "service:scan-function": "unchecked",
      "endpoint:scan-function/post-api-classify-scan": "unchecked",
      "service:scan-function service:yard-planner": "unchecked",
      "service:yard-planner service:scan-function": "both",
      "external:business-central": "both",
    });
    expect(Object.values(states(result))).not.toContain("planned");
    expect(Object.values(states(result))).not.toContain("drift");
  });

  it("reads other repos for an embedder only from the folders given, never the design's paths", async () => {
    const alone = await checkRepo(PLANNER);
    expect(alone.ok && alone.scan.absent).toEqual(["scan-function"]);
    const both = await checkRepo(PLANNER, { repos: { "scan-function": SCANNER } });
    expect(both.ok && both.scan.absent).toBeUndefined();
  });
});

describe("the command across repos", () => {
  afterEach(() => vi.restoreAllMocks());

  it("checks the other repo at its path, or at --repo", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(await main(["check", PLANNER])).toBe(0);
    expect(log.mock.calls.join("\n")).toContain("drift 0, planned 0, unchecked 0");
    log.mockClear();
    expect(await main(["check", PLANNER, "--repo", `scan-function=${SCANNER}`])).toBe(0);
    expect(log.mock.calls.join("\n")).toContain("unchecked 0");
  });

  it("warns of a --repo folder that isn't there, and leaves that repo unchecked", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const missing = join(YARD, "no-such-checkout");
    expect(await main(["check", PLANNER, "--repo", `scan-function=${missing}`])).toBe(0);
    expect(error.mock.calls.flat()).toContain(
      `Repo scan-function: no folder at ${missing}, so its services aren't checked.`,
    );
    expect(log.mock.calls.join("\n")).toContain("drift 0, planned 0");
  });

  it("refuses a --repo the design has no other repo for, or written wrongly", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await main(["check", PLANNER, "--repo", `billing=${SCANNER}`])).toBe(2);
    expect(error.mock.calls.flat()).toContain("--repo billing: the design has no such other repo to scan.");
    expect(await main(["check", PLANNER, "--repo", "scan-function"])).toBe(2);
    expect(await main(["check", PLANNER, SCANNER])).toBe(2);
  });
});
