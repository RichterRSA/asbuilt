import { type AlObject, declaredType, enclosingCode, type VarType } from "./objects.ts";
import { codeChildren, field, identifierOf, lineOf, type Node, walk } from "./parse.ts";

/** Where code is being read: the file, the object and the list a reader adds its warnings to. */
export type Site = { file: string; object: AlObject; warnings: string[] };

/** A method call, `Receiver.Member(args)`; AL also allows `Receiver.Member;` as a statement. */
export type Call = { node: Node; receiver: string | undefined; member: string; args: Node[]; line: number };

/** The call a node is, if it is one. `member` is in lower case: AL doesn't care about case. */
export function callOf(node: Node): Call | undefined {
  let target: Node | undefined;
  let args: Node[] = [];
  if (node.type === "call_expression") {
    target = field(node, "function");
    const list = field(node, "arguments");
    args = list === undefined ? [] : codeChildren(list);
  } else if (node.type === "member_expression" && node.parent?.type === "statement_block") {
    target = node;
  }
  if (target?.type !== "member_expression") return undefined;
  const member = identifierOf(field(target, "member"))?.toLowerCase();
  if (member === undefined) return undefined;
  const object = field(target, "object");
  const receiver = identifierOf(object) ?? (object?.type === "keyword_identifier" ? object.text : undefined);
  return { node, receiver, member, args, line: lineOf(node) };
}

/** What a call's receiver is declared as. */
export function receiverType(call: Call): VarType | undefined {
  return call.receiver === undefined ? undefined : declaredType(call.node, call.receiver);
}

/** The codeunit a `Codeunit::"Name"` argument names. */
export function codeunitOf(node: Node | undefined): string | undefined {
  if (node?.type !== "database_reference") return undefined;
  if (field(node, "keyword")?.text.toLowerCase() !== "codeunit") return undefined;
  return identifierOf(field(node, "table_name"));
}

/** The assignments `Receiver.Member := value;` in the procedure or trigger around a node, by member in lower case. */
export function assignmentsTo(node: Node, receiver: string): Map<string, Node> {
  const found = new Map<string, Node>();
  for (const statement of walk(enclosingCode(node) ?? node)) {
    if (statement.type !== "assignment_statement") continue;
    const left = field(statement, "left");
    const right = field(statement, "right");
    if (left?.type !== "member_expression" || right === undefined) continue;
    if (identifierOf(field(left, "object"))?.toLowerCase() !== receiver.toLowerCase()) continue;
    const member = identifierOf(field(left, "member"))?.toLowerCase();
    if (member !== undefined && !found.has(member)) found.set(member, right);
  }
  return found;
}
