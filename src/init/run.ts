import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Design } from "../design/check.ts";
import { extractRepo } from "../scan/run.ts";
import { type Drafted, draftDesign } from "./draft.ts";
import { bareName } from "./names.ts";
import { writeDesign } from "./write.ts";

/** What `init` wrote. */
export type Written = { files: string[]; design: Design; skipped: string[] };

/** A repository's name for its design, and the name its root app goes by: package.json's, or app.json's (AL). */
async function names(root: string): Promise<{ name: string; app?: string }> {
  const read = async (file: string): Promise<string | undefined> => {
    try {
      const parsed: unknown = JSON.parse((await readFile(join(root, file), "utf8")).replace(/^﻿/, ""));
      const name = typeof parsed === "object" && parsed !== null && "name" in parsed ? parsed.name : undefined;
      return typeof name === "string" && name.trim() !== "" ? bareName(name.trim()) : undefined;
    } catch {
      return undefined;
    }
  };
  const app = (await read("package.json")) ?? (await read("app.json"));
  const name = app ?? basename(root);
  return app === undefined ? { name } : { name, app };
}

/** Drafts a design from a repository's code: the built-in extractors' facts, since a design's programs come with it. */
export async function draftRepo(root: string): Promise<Drafted> {
  const { files, facts, covers } = await extractRepo(root);
  const { name, app } = await names(root);
  return draftDesign({ files, facts, covers, name, ...(app === undefined ? {} : { appNames: { "": app } }) });
}

/** Writes a repository's drafted design into a folder. */
export async function initRepo(root: string, dir: string): Promise<Written> {
  const { design, skipped } = await draftRepo(root);
  return { files: await writeDesign(dir, design), design, skipped };
}
