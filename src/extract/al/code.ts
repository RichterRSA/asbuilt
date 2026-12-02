import type { At, DataOp, Fact } from "../../facts/fact.ts";
import { type Call, callOf, receiverType, type Site } from "./calls.ts";
import type { AlObject } from "./objects.ts";
import { httpFact, jobQueueFact, taskFact } from "./outbound.ts";
import { field, identifierOf, lineOf, type Node, walk } from "./parse.ts";

/** A table a piece of code reads or writes, by the name AL gives it; which datastore it is in is settled later. */
export type Access = { table: string; op: DataOp; at: At };

/** A reference to an object by kind and name; which file it is in is settled later. */
export type Ref = { kind: string; name: string; at: At };

export type Code = { facts: Fact[]; accesses: Access[]; refs: Ref[] };

const OPS: Record<string, DataOp> = {
  get: "read",
  find: "read",
  findfirst: "read",
  findlast: "read",
  findset: "read",
  count: "read",
  isempty: "read",
  calcfields: "read",
  calcsums: "read",
  insert: "write",
  modify: "write",
  modifyall: "write",
  rename: "write",
  delete: "delete",
  deleteall: "delete",
};

/** The table `Rec` is in an object: its own, the one it extends, a page's source table, a codeunit's `TableNo`. */
function recordTable(object: AlObject): string | undefined {
  switch (object.kind) {
    case "table":
      return object.name;
    case "tableextension":
      return object.base;
    case "page":
      return object.props.get("sourcetabletemporary")?.text.toLowerCase() === "true"
        ? undefined
        : identifierOf(object.props.get("sourcetable"));
    case "codeunit":
      return identifierOf(object.props.get("tableno"));
    default:
      return undefined;
  }
}

/** What a page does with its source table: it reads it, and writes it unless it says it is read-only. */
function pageAccesses(file: string, object: AlObject): Access[] {
  const node = object.props.get("sourcetable");
  const table = identifierOf(node);
  if (object.kind !== "page" || node === undefined || table === undefined) return [];
  if (object.props.get("sourcetabletemporary")?.text.toLowerCase() === "true") return [];
  const at = { file, line: lineOf(node) };
  const off = (name: string) => object.props.get(name)?.text.toLowerCase() === "false";
  const readOnly = off("editable") || (off("insertallowed") && off("modifyallowed") && off("deleteallowed"));
  return [{ table, op: "read", at }, ...(readOnly ? [] : [{ table, op: "write" as const, at }])];
}

/** An `index` for each key of a table. */
function keyAccesses(file: string, object: AlObject): Access[] {
  if (object.kind !== "table") return [];
  return [...walk(object.body)]
    .filter((node) => node.type === "key_declaration")
    .map((node) => ({ table: object.name, op: "index", at: { file, line: lineOf(node) } }));
}

/** The objects a declaration, a `Kind::"Name"` or an `extends` refers to. */
function referenceOf(node: Node): { kind: string; name: string } | undefined {
  let kind: string | undefined;
  let name: string | undefined;
  if (node.type === "record_type") {
    kind = "table";
    name = identifierOf(field(node, "reference"));
  } else if (node.type === "object_reference_type") {
    kind = field(node, "object_type")?.text.toLowerCase();
    name = identifierOf(field(node, "reference"));
  } else if (node.type === "database_reference") {
    kind = field(node, "keyword")?.text.toLowerCase();
    if (kind === "database") kind = "table";
    name = identifierOf(field(node, "table_name"));
  }
  return kind === undefined || name === undefined ? undefined : { kind, name };
}

function baseKind(object: AlObject): string | undefined {
  return object.kind.endsWith("extension") ? object.kind.slice(0, -"extension".length) : undefined;
}

/**
 * What the code of an object does: its `http` and `schedule` facts, the tables it accesses and the objects it refers
 * to. A table is accessed by a call of `Get`, `Insert` and the like on a `Record` variable (`Rec` and `xRec` in an
 * object that has a source table); a record that is `temporary` is memory, not a table.
 */
export function readCode(site: Site): Code {
  const { file, object } = site;
  const code: Code = { facts: [], accesses: [...pageAccesses(file, object), ...keyAccesses(file, object)], refs: [] };
  const ref = (kind: string, name: string, line: number) => code.refs.push({ kind, name, at: { file, line } });
  const base = baseKind(object);
  if (base !== undefined && object.base !== undefined) ref(base, object.base, object.line);
  for (const property of ["sourcetable", "tableno"]) {
    const node = object.props.get(property);
    const name = identifierOf(node);
    if (node !== undefined && name !== undefined) ref("table", name, lineOf(node));
  }
  const seen = new Set<string>();
  const access = (table: string, op: DataOp, line: number) => {
    const key = `${table.toLowerCase()}\u0000${op}`;
    if (seen.has(key)) return;
    seen.add(key);
    code.accesses.push({ table, op, at: { file, line } });
  };
  const implicit = recordTable(object);
  for (const node of walk(object.body)) {
    const reference = referenceOf(node);
    if (reference !== undefined) ref(reference.kind, reference.name, lineOf(node));
    const job = jobQueueFact(site, node);
    if (job !== undefined) code.facts.push(job);
    const call = callOf(node);
    if (call === undefined) continue;
    const http = httpFact(site, call);
    if (http !== undefined) code.facts.push(http);
    const task = taskFact(site, call);
    if (task !== undefined) code.facts.push(task);
    const op = OPS[call.member];
    const table = op === undefined ? undefined : tableOf(site, call, implicit);
    if (op !== undefined && table !== undefined) access(table, op, call.line);
  }
  return code;
}

/** The table a record call is on, unless the record is temporary, or isn't named by its table's name. */
function tableOf(site: Site, call: Call, implicit: string | undefined): string | undefined {
  const type = receiverType(call);
  if (type === undefined) {
    const implied = call.receiver?.toLowerCase();
    return implied === "rec" || implied === "xrec" ? implicit : undefined;
  }
  if (type.kind !== "record" || type.temporary) return undefined;
  if (type.table === undefined) {
    site.warnings.push(`${site.file}:${call.line}: a record named by its table's id, not its name, isn't reported.`);
  }
  return type.table;
}
