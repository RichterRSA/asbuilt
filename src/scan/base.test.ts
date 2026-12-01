import { execFileSync } from "node:child_process";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { main } from "../cli.ts";
import { GitFailed } from "../git.ts";
import { checkAgainst } from "./base.ts";

const run = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", ...args], { cwd, stdio: "pipe" });

describe("checking a change against its base", async () => {
  const parent = await mkdtemp(join(tmpdir(), "asbuilt-base-test-"));
  const repo = join(parent, "shop");
  await cp(join(import.meta.dirname, "../../examples/shop"), repo, { recursive: true });
  run(repo, "init", "-q", "-b", "main");
  run(repo, "add", ".");
  run(repo, "commit", "-qm", "base");
  await writeFile(
    join(repo, "api/src/routes/extra.ts"),
    'import type { FastifyInstance } from "fastify";\nexport async function extraRoutes(app: FastifyInstance) {\n  app.delete("/orders/:id", async () => null);\n}\n',
  );
  afterAll(() => rm(parent, { recursive: true, force: true }));

  it("reports only what the work since the base moved", async () => {
    const checked = await checkAgainst(repo, "main");
    if (!checked.ok) throw new Error("the design should load");
    expect(checked.base.designed).toBe(true);
    expect(checked.change.drift.map((item) => item.ref)).toEqual(["endpoint:api/delete-orders-id"]);
    expect(checked.change.removed).toEqual([]);
    // The base's own drift is still drift, but not this change's.
    expect(checked.diff.items.filter((item) => item.state === "drift").length).toBeGreaterThan(1);
  });

  it("leaves no worktree behind", async () => {
    await checkAgainst(repo, "main");
    expect(run(repo, "worktree", "list").toString().trim().split("\n")).toHaveLength(1);
  });

  it("checks a folder inside the repository in the same folder at the base", async () => {
    const outer = join(parent, "outer");
    await cp(join(import.meta.dirname, "../../examples/shop"), join(outer, "shop"), { recursive: true });
    run(outer, "init", "-q", "-b", "main");
    run(outer, "add", ".");
    run(outer, "commit", "-qm", "base");
    const checked = await checkAgainst(join(outer, "shop"), "main");
    if (!checked.ok) throw new Error("the design should load");
    expect(checked.base.designed).toBe(true);
    expect(checked.change.drift).toEqual([]);
  });

  it("refuses a base that isn't a commit", async () => {
    await expect(checkAgainst(repo, "no-such-branch")).rejects.toBeInstanceOf(GitFailed);
  });

  it("exits 1 from the command when the change adds drift, and says so in Markdown", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      expect(await main(["check", repo, "--base", "main", "--markdown"])).toBe(1);
      const out = String(log.mock.calls[0]?.[0]);
      expect(out).toContain("### asbuilt: the design and the code part");
      expect(out).toContain("- `endpoint:api/delete-orders-id  DELETE /orders/{id}  api/src/routes/extra.ts:3`");
      expect(out).not.toContain("post-admin-reindex");
    } finally {
      log.mockRestore();
    }
  });

  it("exits 0 once the base has the change", async () => {
    run(repo, "add", ".");
    run(repo, "commit", "-qm", "extra");
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      expect(await main(["check", repo, "--base", "HEAD"])).toBe(0);
    } finally {
      log.mockRestore();
    }
  });
});
