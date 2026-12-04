export type PrismaRelation = {
  toModel: string;
  toTable?: string;
  fields?: string[];
  references?: string[];
};

export type PrismaField = {
  name: string;
  type: string;
  pk?: boolean;
  unique?: boolean;
  optional?: boolean;
  list?: boolean;
  fk?: string;
  relation?: PrismaRelation;
};

/** A Prisma model: its name in the schema, its client property, and the table it lives in. */
export type PrismaModel = { name: string; delegate: string; table: string };

/** A Prisma model with its parsed fields and relations. */
export type PrismaModelDetail = PrismaModel & { fields: PrismaField[] };

/** Reads the models of a Prisma schema: `model User { … @@map("users") }`. */
export function prismaModels(text: string): PrismaModel[] {
  return prismaModelDetails(text).map(({ name, delegate, table }) => ({ name, delegate, table }));
}

/**
 * Reads the models, fields, and relations of a Prisma schema: `model User { … @@map("users") }`.
 */
export function prismaModelDetails(text: string): PrismaModelDetail[] {
  return prismaSchemaDetails([text]);
}

/**
 * Reads and resolves models, fields, and cross-file relations across one or more Prisma schema files.
 */
export function prismaSchemaDetails(texts: readonly string[]): PrismaModelDetail[] {
  const models: PrismaModelDetail[] = [];
  for (const text of texts) {
    const source = text.replace(/\/\/.*$/gm, "");
    const block = /^\s*model\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{([^}]*)\}/gm;
    for (let match = block.exec(source); match !== null; match = block.exec(source)) {
      const name = match[1] ?? "";
      const body = match[2] ?? "";
      const map = /@@map\(\s*(?:name\s*:\s*)?"([^"]+)"\s*\)/.exec(body);
      const compositePk = parseIdList(body, /@@id\(\s*\[([^\]]+)\]/);
      const fields = parseFields(body, compositePk);
      models.push({ name, delegate: name.charAt(0).toLowerCase() + name.slice(1), table: map?.[1] ?? name, fields });
    }
  }

  const byName = new Map(models.map((m) => [m.name, m]));
  for (const model of models) {
    const fieldMap = new Map(model.fields.map((f) => [f.name, f]));
    for (const field of model.fields) {
      const target = byName.get(field.type);
      if (target === undefined) continue;
      const rel: PrismaRelation = field.relation ?? { toModel: target.name };
      rel.toTable = target.table;
      field.relation = rel;
      if (rel.fields !== undefined && rel.references !== undefined) {
        for (let i = 0; i < rel.fields.length; i++) {
          const fkName = rel.fields[i];
          const refCol = rel.references[i] ?? rel.references[0];
          const scalar = fkName === undefined ? undefined : fieldMap.get(fkName);
          if (scalar !== undefined && refCol !== undefined) {
            scalar.fk = `${target.table}.${refCol}`;
          }
        }
      }
    }
  }
  return models;
}

function joinModelLines(body: string): string[] {
  const joined: string[] = [];
  let buf = "";
  let depth = 0;
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    buf = buf === "" ? line : `${buf} ${line}`;
    for (const ch of line) {
      if (ch === "(" || ch === "[") depth++;
      else if ((ch === ")" || ch === "]") && depth > 0) depth--;
    }
    if (depth === 0) {
      joined.push(buf);
      buf = "";
    }
  }
  if (buf !== "") joined.push(buf);
  return joined;
}

function parseFields(body: string, compositePk: Set<string>): PrismaField[] {
  const fields: PrismaField[] = [];
  for (const line of joinModelLines(body)) {
    if (line.startsWith("@@")) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)(\[\]|\?)?(.*)$/.exec(line);
    if (match === null) continue;
    const name = match[1] ?? "";
    const type = match[2] ?? "";
    const mod = match[3] ?? "";
    const attrs = match[4] ?? "";
    const field: PrismaField = { name, type };
    if (mod === "?") field.optional = true;
    if (mod === "[]") field.list = true;
    if (/\B@id\b/.test(attrs) || compositePk.has(name)) field.pk = true;
    if (/\B@unique\b/.test(attrs)) field.unique = true;
    const rel = parseRelationAttr(type, attrs);
    if (rel !== undefined) field.relation = rel;
    fields.push(field);
  }
  return fields;
}

function parseRelationAttr(toModel: string, attrs: string): PrismaRelation | undefined {
  const relMatch = /@relation\(([^)]*)\)/.exec(attrs);
  if (relMatch === null) return undefined;
  const inner = relMatch[1] ?? "";
  const rel: PrismaRelation = { toModel };
  const fields = parseIdList(inner, /fields\s*:\s*\[([^\]]+)\]/);
  const refs = parseIdList(inner, /references\s*:\s*\[([^\]]+)\]/);
  if (fields.size > 0) rel.fields = [...fields];
  if (refs.size > 0) rel.references = [...refs];
  return rel;
}

function parseIdList(text: string, pattern: RegExp): Set<string> {
  const match = pattern.exec(text);
  if (match === null) return new Set();
  return new Set(
    (match[1] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
  );
}

/** Parses `enum Name { ... }` blocks from a Prisma schema. */
export function prismaEnums(text: string): Record<string, string[]> {
  const enums: Record<string, string[]> = {};
  const source = text.replace(/\/\/.*$/gm, "");
  const block = /^\s*enum\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{([^}]*)\}/gm;
  for (let match = block.exec(source); match !== null; match = block.exec(source)) {
    const name = match[1] ?? "";
    const body = match[2] ?? "";
    const values = body
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("@@"))
      .map((line) => line.split(/\s+/)[0] ?? "")
      .filter((val) => val !== "");
    if (name !== "" && values.length > 0) enums[name] = values;
  }
  return enums;
}

/** Parses `provider = "..."` inside a Prisma `datasource` block. */
export function prismaProvider(text: string): string | undefined {
  const source = text.replace(/\/\/.*$/gm, "");
  const block = /^\s*datasource\s+[A-Za-z_][A-Za-z0-9_]*\s*\{([^}]*)\}/gm.exec(source);
  if (block === null) return undefined;
  const prov = /provider\s*=\s*"([^"]+)"/.exec(block[1] ?? "");
  return prov?.[1];
}
