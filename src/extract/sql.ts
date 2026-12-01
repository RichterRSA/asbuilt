import type { DataOp } from "../facts/fact.ts";

/** A table SQL text names, as written (`engine.jobs`, `users`), and what the statement does to it. */
export type SqlTable = { name: string; op: DataOp };

/**
 * The tables named after `FROM`, `JOIN`, `INTO` and `UPDATE`, with quotes dropped and a schema kept. A `FROM` after
 * `DELETE` is a delete; `INTO` and `UPDATE` are writes; the rest are reads. It is a reading of words, not a parser:
 * `FROM` inside a string or a function call (`EXTRACT(… FROM …)`) gives a name the caller should check against the
 * tables it knows.
 */
export function sqlTables(sql: string): SqlTable[] {
  const found: SqlTable[] = [];
  const seen = new Set<string>();
  const ref = /\b(delete\s+from|from|join|into|update)\s+(?:"?(\w+)"?\s*\.\s*)?"?(\w+)"?/gi;
  for (let match = ref.exec(sql); match !== null; match = ref.exec(sql)) {
    const word = (match[1] ?? "").toLowerCase();
    const op: DataOp = word.startsWith("delete") ? "delete" : word === "into" || word === "update" ? "write" : "read";
    const name = match[2] === undefined ? (match[3] ?? "") : `${match[2]}.${match[3] ?? ""}`;
    if (seen.has(`${name} ${op}`)) continue;
    seen.add(`${name} ${op}`);
    found.push({ name, op });
  }
  return found;
}
