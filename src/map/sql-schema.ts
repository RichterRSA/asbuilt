import type { MapTableField, MapTableRelation, MapTableSchema } from "./db-schema.ts";

type TableAcc = {
  table: string;
  fields: Map<string, MapTableField>;
  relations: MapTableRelation[];
  seenRels: Set<string>;
};

const ID = `(?:[A-Za-z_][A-Za-z0-9_]*|"[^"]+"|\`[^\`]+\`|\\[[^\\]]+\\])`;
const TABLE_REF = `(${ID}(?:\\.${ID})?)`;

function unquote(name: string): string {
  return name
    .split(".")
    .map((part) => part.replace(/^["`[]|["`\]]$/g, ""))
    .join(".");
}

function stripComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--.*$/gm, " ");
}

function splitTopLevelCommas(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let quote: string | null = null;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote !== null) {
      if (ch === quote && body[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;
    else if (ch === "," && depth === 0) {
      parts.push(body.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = body.slice(start).trim();
  if (tail !== "") parts.push(tail);
  return parts;
}

function matchingParen(text: string, openIdx: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (quote !== null) {
      if (ch === quote && text[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseColList(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => unquote(s.trim()))
    .filter((s) => s !== "");
}

function addRelation(acc: TableAcc, fromField: string, toTable: string, toField: string): void {
  const key = `${fromField}\u0000${toTable}\u0000${toField}`;
  if (!acc.seenRels.has(key)) {
    acc.seenRels.add(key);
    acc.relations.push({ fromTable: acc.table, fromField, toTable, toField });
  }
  const field = acc.fields.get(fromField);
  if (field !== undefined) field.fk = `${toTable}.${toField}`;
}

function parseColumnDef(acc: TableAcc, clause: string): void {
  const match = new RegExp(`^(${ID})\\s+([A-Za-z_][A-Za-z0-9_]*(?:\\s*\\([^)]*\\))?(?:\\[\\])?)(.*)$`, "i").exec(
    clause,
  );
  if (match === null) return;
  const colName = unquote(match[1] ?? "");
  const rawType = (match[2] ?? "").replace(/\s+/g, "");
  const rest = match[3] ?? "";
  if (colName === "") return;

  const isPk = /\bPRIMARY\s+KEY\b/i.test(rest);
  const isUnique = /\bUNIQUE\b/i.test(rest);
  const notNull = /\bNOT\s+NULL\b/i.test(rest) || isPk;
  const field: MapTableField = { name: colName, type: notNull ? rawType : `${rawType}?` };
  if (isPk) field.pk = true;
  if (isUnique) field.unique = true;
  acc.fields.set(colName, field);

  const refMatch = new RegExp(`\\bREFERENCES\\s+${TABLE_REF}(?:\\s*\\(\\s*(${ID})\\s*\\))?`, "i").exec(rest);
  if (refMatch !== null) {
    const toTable = unquote(refMatch[1] ?? "");
    const toField = refMatch[2] !== undefined ? unquote(refMatch[2]) : "id";
    if (toTable !== "") addRelation(acc, colName, toTable, toField);
  }
}

function parseTableClause(acc: TableAcc, clause: string): void {
  const trimmed = clause.replace(/^CONSTRAINT\s+(?:[A-Za-z_][A-Za-z0-9_]*|"[^"]+")\s+/i, "").trim();
  const pkMatch = /^PRIMARY\s+KEY\s*\(([^)]+)\)/i.exec(trimmed);
  if (pkMatch !== null) {
    for (const col of parseColList(pkMatch[1] ?? "")) {
      const f = acc.fields.get(col);
      if (f !== undefined) {
        f.pk = true;
        f.type = f.type.replace(/\?$/, "");
      }
    }
    return;
  }
  const uniqMatch = /^UNIQUE\s*\(([^)]+)\)/i.exec(trimmed);
  if (uniqMatch !== null) {
    for (const col of parseColList(uniqMatch[1] ?? "")) {
      const f = acc.fields.get(col);
      if (f !== undefined) f.unique = true;
    }
    return;
  }
  const fkMatch = new RegExp(
    `^FOREIGN\\s+KEY\\s*\\(([^)]+)\\)\\s*REFERENCES\\s+${TABLE_REF}(?:\\s*\\(([^)]+)\\))?`,
    "i",
  ).exec(trimmed);
  if (fkMatch !== null) {
    const fromCols = parseColList(fkMatch[1] ?? "");
    const toTable = unquote(fkMatch[2] ?? "");
    const toCols = parseColList(fkMatch[3] ?? "");
    if (toTable !== "") {
      for (let i = 0; i < fromCols.length; i++) {
        const fromCol = fromCols[i];
        const toCol = toCols[i] ?? toCols[0] ?? "id";
        if (fromCol !== undefined) addRelation(acc, fromCol, toTable, toCol);
      }
    }
    return;
  }
  if (/^(?:CHECK|EXCLUDE|INDEX|KEY)\b/i.test(trimmed)) return;
  parseColumnDef(acc, clause);
}

/**
 * Extracts table schemas and foreign-key relations from SQL DDL (`CREATE TABLE` and `ALTER TABLE`).
 * Deterministic, regex/paren-balanced, no external SQL parser required.
 */
export function sqlTableDetails(texts: readonly string[]): MapTableSchema[] {
  const tables = new Map<string, TableAcc>();
  const getOrCreate = (table: string): TableAcc => {
    let acc = tables.get(table);
    if (acc === undefined) {
      acc = { table, fields: new Map(), relations: [], seenRels: new Set() };
      tables.set(table, acc);
    }
    return acc;
  };

  for (const raw of texts) {
    const sql = stripComments(raw);
    const createRe = new RegExp(
      `\\bCREATE\\s+(?:TEMP\\s+|TEMPORARY\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${TABLE_REF}\\s*\\(`,
      "gi",
    );
    for (let m = createRe.exec(sql); m !== null; m = createRe.exec(sql)) {
      const table = unquote(m[1] ?? "");
      if (table === "") continue;
      const openIdx = m.index + m[0].length - 1;
      const closeIdx = matchingParen(sql, openIdx);
      if (closeIdx < 0) continue;
      const acc = getOrCreate(table);
      for (const clause of splitTopLevelCommas(sql.slice(openIdx + 1, closeIdx))) {
        parseTableClause(acc, clause);
      }
    }

    const alterRe = new RegExp(`\\bALTER\\s+TABLE\\s+(?:ONLY\\s+)?${TABLE_REF}\\s+([^;]+)`, "gi");
    for (let m = alterRe.exec(sql); m !== null; m = alterRe.exec(sql)) {
      const table = unquote(m[1] ?? "");
      const body = m[2] ?? "";
      if (table === "") continue;
      const acc = tables.get(table);
      if (acc === undefined) continue;
      for (const part of splitTopLevelCommas(body)) {
        const addCol = /^\s*ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(.+)$/i.exec(part);
        if (addCol !== null) {
          const inner = (addCol[1] ?? "").trim();
          if (/^(?:CONSTRAINT\s+|PRIMARY\s+KEY|UNIQUE|FOREIGN\s+KEY|CHECK)/i.test(inner)) {
            parseTableClause(acc, inner);
          } else {
            parseColumnDef(acc, inner);
          }
        }
      }
    }
  }

  return [...tables.values()].map((acc) => ({
    table: acc.table,
    model: acc.table,
    fields: [...acc.fields.values()],
    relations: acc.relations,
  }));
}
