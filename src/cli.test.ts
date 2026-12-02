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
