import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Design } from "../design/check.ts";
import { prismaEnums, prismaModelDetails, prismaProvider } from "../extract/prisma-schema.ts";

export type MapTableField = {
  name: string;
  type: string;
  pk?: boolean;
  unique?: boolean;
  fk?: string;
};

export type MapTableRelation = {
  fromTable: string;
  fromField: string;
  toTable: string;
  toField: string;
};

export type MapTableSchema = {
  table: string;
  model: string;
  fields: MapTableField[];
  relations: MapTableRelation[];
};

export type MapDatastoreSchema = {
  tables: MapTableSchema[];
  enums?: Record<string, string[]>;
  provider?: string;
};

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", ".next"]);

/** Reads `.prisma` files in `root` and maps parsed table schemas, enums, and provider to matching datastores. */
export async function readRepoSchemas(root: string, design: Design): Promise<Record<string, MapDatastoreSchema>> {
  const prismaFiles = await findPrismaFiles(root);
  if (prismaFiles.length === 0) return {};

  const parsedModels = [];
  const allEnums: Record<string, string[]> = {};
  let provider: string | undefined;

  for (const file of prismaFiles) {
    const text = await readFile(file, "utf8");
    parsedModels.push(...prismaModelDetails(text));
    Object.assign(allEnums, prismaEnums(text));
    provider ??= prismaProvider(text);
  }
  if (parsedModels.length === 0) return {};

  const modelNames = new Set(parsedModels.map((m) => m.name));
  const tables: MapTableSchema[] = parsedModels.map((model) => {
    const fields: MapTableField[] = [];
    const relations: MapTableRelation[] = [];

    for (const f of model.fields) {
      if (f.relation !== undefined || (f.list === true && modelNames.has(f.type))) {
        const rel = f.relation;
        if (rel?.toTable !== undefined && rel.fields !== undefined && rel.references !== undefined) {
          for (let i = 0; i < rel.fields.length; i++) {
            const fromField = rel.fields[i];
            const toField = rel.references[i] ?? rel.references[0];
            if (fromField !== undefined && toField !== undefined) {
              relations.push({ fromTable: model.table, fromField, toTable: rel.toTable, toField });
            }
          }
        }
        continue;
      }
      const field: MapTableField = {
        name: f.name,
        type: f.optional === true ? `${f.type}?` : f.list === true ? `${f.type}[]` : f.type,
      };
      if (f.pk === true) field.pk = true;
      if (f.unique === true) field.unique = true;
      if (f.fk !== undefined) field.fk = f.fk;
      fields.push(field);
    }

    return { table: model.table, model: model.name, fields, relations };
  });

  const tableNames = new Set(tables.map((t) => t.table));
  const result: Record<string, MapDatastoreSchema> = {};

  for (const [id, datastore] of Object.entries(design.system.datastores ?? {})) {
    const hasPrismaDetect = (datastore.detect ?? []).some(
      (d) => "package" in d && d.package === "pkg:npm/@prisma/client",
    );
    const hasOverlap = Object.keys(datastore.collections ?? {}).some((c) => tableNames.has(c));
    if (hasPrismaDetect || hasOverlap) {
      const entry: MapDatastoreSchema = { tables };
      if (Object.keys(allEnums).length > 0) entry.enums = allEnums;
      if (provider !== undefined) entry.provider = provider;
      result[id] = entry;
    }
  }
  return result;
}

async function findPrismaFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        found.push(...(await findPrismaFiles(join(dir, entry.name))));
      } else if (entry.isFile() && entry.name.endsWith(".prisma")) {
        found.push(join(dir, entry.name));
      }
    }
  } catch {
    return found;
  }
  return found;
}
