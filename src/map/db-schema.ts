import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Design } from "../design/check.ts";
import { prismaEnums, prismaProvider, prismaSchemaDetails } from "../extract/prisma-schema.ts";
import { sqlTableDetails } from "./sql-schema.ts";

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

/** Reads `.prisma` and `.sql` files in `root` and maps parsed table schemas, enums, and provider to matching datastores. */
export async function readRepoSchemas(root: string, design: Design): Promise<Record<string, MapDatastoreSchema>> {
  const { prismaFiles, sqlFiles } = await findSchemaFiles(root);
  if (prismaFiles.length === 0 && sqlFiles.length === 0) return {};

  const prismaTexts: string[] = [];
  const allEnums: Record<string, string[]> = {};
  let provider: string | undefined;

  for (const file of prismaFiles.sort()) {
    const text = await readFile(file, "utf8");
    prismaTexts.push(text);
    Object.assign(allEnums, prismaEnums(text));
    provider ??= prismaProvider(text);
  }

  const parsedModels = prismaTexts.length > 0 ? prismaSchemaDetails(prismaTexts) : [];
  const modelNames = new Set(parsedModels.map((m) => m.name));
  const prismaTables: MapTableSchema[] = parsedModels.map((model) => {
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

  const sqlTexts: string[] = [];
  for (const file of sqlFiles.sort()) {
    sqlTexts.push(await readFile(file, "utf8"));
  }
  const sqlTables = sqlTexts.length > 0 ? sqlTableDetails(sqlTexts) : [];
  if (prismaTables.length === 0 && sqlTables.length === 0) return {};

  const prismaTableNames = new Set(prismaTables.map((t) => t.table));
  const sqlTableNames = new Set(sqlTables.flatMap((t) => [t.table, t.table.split(".").pop() ?? t.table]));
  const relationalIds = Object.entries(design.system.datastores ?? {})
    .filter(([, ds]) => ds.kind === "relational")
    .map(([id]) => id);

  const result: Record<string, MapDatastoreSchema> = {};
  for (const [id, datastore] of Object.entries(design.system.datastores ?? {})) {
    const collections = Object.keys(datastore.collections ?? {});
    const hasPrismaDetect = (datastore.detect ?? []).some(
      (d) => "package" in d && d.package === "pkg:npm/@prisma/client",
    );
    const hasPrismaOverlap = collections.some((c) => prismaTableNames.has(c));
    if (prismaTables.length > 0 && (hasPrismaDetect || hasPrismaOverlap)) {
      const entry: MapDatastoreSchema = { tables: prismaTables };
      if (Object.keys(allEnums).length > 0) entry.enums = allEnums;
      if (provider !== undefined) entry.provider = provider;
      result[id] = entry;
      continue;
    }
    const hasSqlOverlap = collections.some((c) => sqlTableNames.has(c) || sqlTableNames.has(c.split(".").pop() ?? c));
    const singleRelational = relationalIds.length === 1 && datastore.kind === "relational";
    if (sqlTables.length > 0 && (hasSqlOverlap || singleRelational)) {
      result[id] = { tables: sqlTables };
    }
  }
  return result;
}

async function findSchemaFiles(dir: string): Promise<{ prismaFiles: string[]; sqlFiles: string[] }> {
  const prismaFiles: string[] = [];
  const sqlFiles: string[] = [];
  const visit = async (cur: string) => {
    try {
      const entries = await readdir(cur, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) {
          if (SKIP_DIRS.has(entry.name)) continue;
          await visit(join(cur, entry.name));
        } else if (entry.isFile()) {
          if (entry.name.endsWith(".prisma")) prismaFiles.push(join(cur, entry.name));
          else if (entry.name.endsWith(".sql") && !entry.name.endsWith(".down.sql"))
            sqlFiles.push(join(cur, entry.name));
        }
      }
    } catch {
      // Unreadable directories are skipped.
    }
  };
  await visit(dir);
  return { prismaFiles, sqlFiles };
}
