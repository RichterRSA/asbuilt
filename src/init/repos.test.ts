import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../cli.ts";
import type { Design } from "../design/check.ts";
import { loadDesign } from "../design/load.ts";
import { diff } from "../scan/diff.ts";
import { scanRepo } from "../scan/run.ts";
import { mergeDrafts, type RepoDraft } from "./merge.ts";
import { draftRepos } from "./run.ts";

const YARD = join(import.meta.dirname, "..", "..", "examples", "yard");
const PLANNER = join(YARD, "yard-planner");
const SCANNER = join(YARD, "scan-function");

const dirs: string[] = [];
const scratch = async () => {
  const dir = await mkdtemp(join(tmpdir(), "asbuilt-repos-"));
  dirs.push(dir);
  return dir;
};
afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** A design without the `about`s and system id a person adds to a draft. */
function unwritten(design: Design): unknown {
  return JSON.parse(
    JSON.stringify({ ...design, system: { ...design.system, system: "-" } }, (key, value: unknown) =>
      key === "about" ? undefined : value,
    ),
  );
}

describe("init of several repos", () => {
  it("drafts the yard example's design: each service in its repo, the calls between them drawn", async () => {
    const { design, skipped } = await draftRepos([PLANNER, SCANNER]);
    expect(skipped).toEqual([]);
    expect(design.system.repos).toEqual({
      "yard-planner": { primary: true },
      "scan-function": { path: "../scan-function" },
    });
    expect(design.system.services["yard-planner"]?.detect).toEqual([
      { host: "api.businesscentral.dynamics.com", route: true },
    ]);
    expect(design.system.services["scan-function"]?.detect).toEqual([{ env: "Yard Setup.Scanner Api Url" }]);
    // The setting named the Function App, so it is no external of its own; Business Central is one, from both repos.
    expect(Object.keys(design.system.externals ?? {})).toEqual(["business-central"]);
    const committed = await loadDesign(join(PLANNER, "docs/design"));
    if (!committed.ok) throw new Error(JSON.stringify(committed.problems));
    expect(unwritten(design)).toEqual(unwritten(committed.design));
  });

  it("drafts the same design each time, which the scan of both repos finds no drift in", async () => {
    const [a, b] = [await draftRepos([PLANNER, SCANNER]), await draftRepos([PLANNER, SCANNER])];
    expect(a).toEqual(b);
    const result = diff(a.design, await scanRepo(PLANNER, a.design, { repos: { "scan-function": SCANNER } }));
    expect([...result.items, ...result.connections].filter((item) => item.state !== "both")).toEqual([]);
    expect(result.problems).toEqual([]);
  });

  it("writes it with the command, in the first repo's design folder, and check reads both", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const root = await scratch();
    await cp(YARD, root, { recursive: true, filter: (source) => !source.includes(join("docs", "design")) });
    const planner = join(root, "yard-planner");
    expect(await main(["init", planner, join(root, "scan-function")])).toBe(0);
    expect(log.mock.calls.flat()).toContain(
      "2 services, 4 components, 7 endpoints, 1 datastore, 1 external, 14 connections",
    );
    log.mockClear();
    expect(await main(["check", planner])).toBe(0);
    expect(log.mock.calls.join("\n")).toContain("drift 0, planned 0, unchecked 0");
  });

  it("adds nothing to the yard design with --add, reading the other repo at its path", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const dir = await scratch();
    await cp(join(PLANNER, "docs", "design"), dir, { recursive: true });
    expect(await main(["init", PLANNER, "--design", dir, "--add"])).toBe(0);
    expect(log.mock.calls.flat().join("\n")).toContain("has no drift");
  });

  it("refuses --add or --repo with several repos", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const dir = await scratch();
    expect(await main(["init", PLANNER, SCANNER, "--design", dir, "--add"])).toBe(2);
    expect(await main(["init", PLANNER, SCANNER, "--design", dir, "--repo", `scan-function=${SCANNER}`])).toBe(2);
    expect(error).toHaveBeenCalled();
  });
});

describe("mergeDrafts", () => {
  const repo = (id: string, design: Design, path?: string): RepoDraft => ({
    id,
    ...(path === undefined ? {} : { path }),
    files: [],
    facts: [],
    covers: [],
    drafted: { design, skipped: [] },
  });
  const system = (services: Design["system"]["services"], rest: Partial<Design["system"]> = {}): Design => ({
    system: { asbuilt: "0.1", system: "s", services, ...rest },
    services: Object.fromEntries(Object.keys(services).map((id) => [id, {}])),
  });

  it("tells apart services of one id, and datastores of one id but another kind", () => {
    const a = system(
      { api: { kind: "service", paths: ["**"] } },
      { datastores: { main: { kind: "relational", detect: [{ package: "pkg:npm/pg" }] } } },
    );
    const b = system(
      { api: { kind: "function", paths: ["**"] } },
      {
        datastores: { main: { kind: "document", detect: [{ package: "pkg:npm/mongodb" }] } },
        externals: { stripe: { detect: [{ host: "api.stripe.com" }] } },
      },
    );
    const c = system(
      { web: { kind: "web", paths: ["**"] } },
      {
        externals: { stripe: { name: "Stripe", detect: [{ package: "pkg:npm/stripe" }, { host: "api.stripe.com" }] } },
      },
    );
    const { design } = mergeDrafts([repo("one", a), repo("two", b, "../two"), repo("three", c, "../three")]);
    expect(Object.entries(design.system.services).map(([id, s]) => `${id} ${s.repo}`)).toEqual([
      "api one",
      "api-2 two",
      "web three",
    ]);
    expect(Object.keys(design.system.datastores ?? {})).toEqual(["main", "main-2"]);
    expect(design.system.externals).toEqual({
      stripe: { name: "Stripe", detect: [{ host: "api.stripe.com" }, { package: "pkg:npm/stripe" }] },
    });
  });
});
