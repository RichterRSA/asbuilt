import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("embedding asbuilt", () => {
  it("runs nothing on import: only the command's own files read the process's arguments", async () => {
    const dir = import.meta.dirname;
    const files = (await readdir(dir, { recursive: true })).filter(
      (file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && file !== "command.ts",
    );
    for (const file of files) {
      const text = await readFile(join(dir, file), "utf8");
      expect(text, file).not.toMatch(/import\.meta\.main|process\.argv/);
    }
  });
});
