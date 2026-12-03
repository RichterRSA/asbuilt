import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "./cli.ts";

const SHOP = join(import.meta.dirname, "..", "examples", "shop");

describe("the command's --design", () => {
  afterEach(() => vi.restoreAllMocks());

  it("is a folder from the current one, not from the repository", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const design = relative(process.cwd(), join(SHOP, "docs", "design"));
    expect(await main(["diff", SHOP, "--design", design, "--no-programs"])).toBe(0);
    expect(log.mock.calls.join("\n")).toContain("In both");
  });

  it("names the file it looked for when the design is missing, for facts too", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const missing = join(SHOP, "no-design");
    const shown = `${relative(process.cwd(), join(missing, "system.yaml"))}:1: system.yaml is missing.`;
    for (const command of ["diff", "facts"]) {
      error.mockClear();
      expect(await main([command, SHOP, "--design", missing])).toBe(2);
      expect(error.mock.calls.flat()).toContain(shown);
    }
  });

  it("must be inside the repository with --base", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await main(["check", SHOP, "--base", "HEAD", "--design", join(SHOP, "..", "notes", "docs", "design")])).toBe(
      2,
    );
    expect(error.mock.calls.flat().join("\n")).toContain("With --base, the design must be inside the repository");
  });
});

describe("the map command", () => {
  afterEach(() => vi.restoreAllMocks());

  it("prints self-contained HTML from the design by default", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(await main(["map", SHOP])).toBe(0);
    const out = log.mock.calls.flat().join("\n");
    expect(out).toContain("<!doctype html>");
    expect(out).toContain('"hasDiff":false');
  });

  it("overlays diff when --diff is passed", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(await main(["map", SHOP, "--diff", "--no-programs"])).toBe(0);
    const out = log.mock.calls.flat().join("\n");
    expect(out).toContain('"hasDiff":true');
  });

  it("writes HTML to --out when given", async () => {
    const dir = await mkdtemp(join(tmpdir(), "asbuilt-map-"));
    try {
      const file = join(dir, "nested", "map.html");
      expect(await main(["map", SHOP, "--out", file])).toBe(0);
      const written = await readFile(file, "utf8");
      expect(written).toContain("<!doctype html>");
      expect(written).toContain("shop — asbuilt map");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects --out on non-map commands and missing designs", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await main(["diff", SHOP, "--out", "foo.html"])).toBe(2);
    expect(error.mock.calls.flat().join("\n")).toContain("--diff, --design-only, --depth and --out go with map.");

    error.mockClear();
    expect(await main(["map", SHOP, "--depth", "0"])).toBe(2);
    expect(error.mock.calls.flat().join("\n")).toContain("--depth 0: must be a positive integer.");

    error.mockClear();
    expect(await main(["map", SHOP, "--design", join(SHOP, "no-design")])).toBe(2);
    expect(error.mock.calls.flat().join("\n")).toContain("system.yaml is missing.");
  });

  it("refuses an option it doesn't know, or one without its value, with the usage", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await main(["scan", SHOP, "--bogus"])).toBe(2);
    expect(error.mock.calls.flat().join("\n")).toContain("Unknown option '--bogus'");
    expect(error.mock.calls.flat().join("\n")).toContain("Usage: asbuilt");
    expect(await main(["scan", SHOP, "--design"])).toBe(2);
  });
});
