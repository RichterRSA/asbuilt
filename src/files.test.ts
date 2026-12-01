import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadDesign } from "./design/load.ts";
import { guardedReader, NotReadable } from "./files.ts";
import { extractRepo } from "./scan/run.ts";

describe("reading an untrusted repository", async () => {
  const base = await mkdtemp(join(tmpdir(), "asbuilt-"));
  const repo = join(base, "repo");
  const secret = join(base, "secret.yaml");
  await mkdir(join(repo, "docs/design/services"), { recursive: true });
  await writeFile(secret, 'asbuilt: "0.1"\nsystem: secret-name\nservices: {}\n');
  await writeFile(join(repo, "package.json"), JSON.stringify({ dependencies: { fastify: "5" } }));
  await writeFile(join(repo, "a.ts"), 'f.get("/a", () => 1);');
  await symlink(secret, join(repo, "docs/design/system.yaml"));
  await symlink(join(base, "secret.yaml"), join(repo, "b.ts"));
  afterAll(() => rm(base, { recursive: true, force: true }));

  it("refuses links, wherever they point", async () => {
    const read = await guardedReader(repo);
    await expect(read("a.ts")).resolves.toContain("/a");
    await expect(read("b.ts")).rejects.toBeInstanceOf(NotReadable);
  });

  it("leaves links out of a scan", async () => {
    const { files, facts } = await extractRepo(repo);
    expect(files).not.toContain("b.ts");
    expect(facts.map((fact) => fact.at.file)).toEqual(["a.ts"]);
  });

  it("doesn't load a design through a link when told the repository", async () => {
    const loaded = await loadDesign(join(repo, "docs/design"), { within: repo });
    expect(loaded).toEqual({
      ok: false,
      problems: [{ file: "system.yaml", path: [], message: "docs/design/system.yaml isn't a regular file." }],
    });
  });
});
