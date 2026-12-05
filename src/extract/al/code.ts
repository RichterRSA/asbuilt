import type { At, DataOp, Fact } from "../../facts/fact.ts";
import { type Call, callOf, receiverType, type Site } from "./calls.ts";
import { type AlObject, enclosingCode } from "./objects.ts";
import { httpFact, jobQueueFact, taskFact } from "./outbound.ts";
import { codeChildren, field, identifierOf, lineOf, type Node, walk } from "./parse.ts";

export type AccessFields = { read?: string[]; write?: string[]; filter?: string[] };

/** A table a piece of code reads or writes, by the name AL gives it; which datastore it is in is settled later. */
export type Access = { table: string; op: DataOp; verb?: string; fields?: AccessFields; at: At };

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

const VERBS: Record<string, string> = {
  insert: "insert",
  modify: "update",
  modifyall: "update",
  rename: "rename",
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
  const fieldsByScope = collectScopeFields(object.body);
  const seen = new Set<string>();
  const access = (
    table: string,
    op: DataOp,
    verb: string | undefined,
    line: number,
    scopeLine: number,
    receiver: string,
  ) => {
    const key = `${scopeLine}\u0000${table.toLowerCase()}\u0000${verb ?? op}`;
    if (seen.has(key)) return;
    seen.add(key);
    const fields = fieldsForAccess(fieldsByScope, scopeLine, receiver, op);
    code.accesses.push({
      table,
      op,
      ...(verb === undefined ? {} : { verb }),
      ...(fields === undefined ? {} : { fields }),
      at: { file, line },
    });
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
    if (http !== undefined) code.facts.push(http, ...unreadJson(http, node));
    const task = taskFact(site, call);
    if (task !== undefined) code.facts.push(task);
    const op = OPS[call.member];
    const table = op === undefined ? undefined : tableOf(site, call, implicit);
    if (op !== undefined && table !== undefined) {
      const scope = enclosingCode(node);
      const scopeLine = scope === undefined ? 0 : lineOf(scope);
      access(table, op, VERBS[call.member], call.line, scopeLine, (call.receiver ?? "rec").toLowerCase());
    }
  }
  return code;
}

/**
 * An HTTP call in a procedure that handles JSON (`JsonObject`, `JsonArray`, `JsonToken`) has a body or an answer
 * whose fields AL builds and reads with calls (`Add`, `Get`), which isn't read: say so.
 */
function unreadJson(http: Fact, node: Node): Fact[] {
  if (http.fact !== "http") return [];
  const scope = enclosingCode(node);
  if (scope === undefined || !/\bJson(?:Object|Array|Token)\b/i.test(scope.text)) return [];
  const url = "literal" in http.url ? http.url.literal : (http.url.path ?? http.url.env);
  return [
    {
      fact: "unread",
      kind: "shape",
      detail: `body or answer of ${http.method ?? "GET"} ${url}`,
      reason: "JSON built and read with JsonObject calls",
      at: http.at,
    },
  ];
}

type FieldBuckets = { read: Set<string>; write: Set<string>; filter: Set<string> };

function collectScopeFields(body: Node): Map<number, Map<string, FieldBuckets>> {
  const byScope = new Map<number, Map<string, FieldBuckets>>();
  const bucketFor = (node: Node, receiver: string): FieldBuckets => {
    const scope = enclosingCode(node);
    const scopeLine = scope === undefined ? 0 : lineOf(scope);
    let receivers = byScope.get(scopeLine);
    if (receivers === undefined) {
      receivers = new Map();
      byScope.set(scopeLine, receivers);
    }
    const key = receiver.toLowerCase();
    let bucket = receivers.get(key);
    if (bucket === undefined) {
      bucket = { read: new Set(), write: new Set(), filter: new Set() };
      receivers.set(key, bucket);
    }
    return bucket;
  };

  for (const node of walk(body)) {
    if (node.type === "assignment_statement") {
      const left = field(node, "left");
      if (left?.type === "member_expression") {
        const recv = identifierOf(field(left, "object"));
        const member = identifierOf(field(left, "member"));
        if (recv !== undefined && member !== undefined) bucketFor(node, recv).write.add(member);
      }
      continue;
    }
    if (node.type !== "call_expression") continue;
    const fn = field(node, "function");
    let receiver = "rec";
    let member: string | undefined;
    if (fn?.type === "member_expression") {
      receiver = identifierOf(field(fn, "object")) ?? "rec";
      member = identifierOf(field(fn, "member"))?.toLowerCase();
    } else if (fn?.type === "identifier" || fn?.type === "quoted_identifier") {
      member = identifierOf(fn)?.toLowerCase();
    }
    if (member === undefined) continue;
    const argList = field(node, "arguments");
    const args = argList === undefined ? [] : codeChildren(argList);
    if (member === "setrange" || member === "setfilter") {
      const f = identifierOf(args[0]);
      if (f !== undefined) bucketFor(node, receiver).filter.add(f);
    } else if (member === "validate" || member === "modifyall") {
      const f = identifierOf(args[0]);
      if (f !== undefined) bucketFor(node, receiver).write.add(f);
    } else if (member === "calcfields" || member === "calcsums") {
      for (const arg of args) {
        const f = identifierOf(arg);
        if (f !== undefined) bucketFor(node, receiver).read.add(f);
      }
    }
  }
  return byScope;
}

function fieldsForAccess(
  byScope: ReadonlyMap<number, ReadonlyMap<string, FieldBuckets>>,
  scopeLine: number,
  receiver: string,
  op: DataOp,
): AccessFields | undefined {
  const bucket = byScope.get(scopeLine)?.get(receiver);
  if (bucket === undefined) return undefined;
  const out: AccessFields = {};
  if (op === "read") {
    if (bucket.filter.size > 0) out.filter = [...bucket.filter].sort();
    if (bucket.read.size > 0) out.read = [...bucket.read].sort();
  } else if (op === "write") {
    if (bucket.write.size > 0) out.write = [...bucket.write].sort();
    if (bucket.filter.size > 0) out.filter = [...bucket.filter].sort();
  } else if (op === "delete") {
    if (bucket.filter.size > 0) out.filter = [...bucket.filter].sort();
  }
  return out.read === undefined && out.write === undefined && out.filter === undefined ? undefined : out;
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
