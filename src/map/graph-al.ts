import { findApps } from "../extract/al/app.ts";
import { callOf, codeunitOf } from "../extract/al/calls.ts";
import { type AlObject, declaredType, readObjects } from "../extract/al/objects.ts";
import { alParser, endLineOf, field, identifierOf, lineOf, type Node, type Parsed, walk } from "../extract/al/parse.ts";
import type { ExtractInput } from "../extract/extractor.ts";
import { alBoolArgs, alEffects, alFnMeta } from "./effects-al.ts";
import { addFn, type CodeGraph, emptyGraph, type GraphCall } from "./trace-graph.ts";

/** A procedure or trigger of an object. */
type Code = { key: string; file: string; name: string; node: Node; object: Owner };
type Owner = { file: string; object: AlObject; codes: Code[] };

/**
 * The call graph of a repository's AL apps. A call is followed to a procedure of the same object, of a codeunit or
 * table a variable or parameter is declared as (a table's extensions included), of the source table through `Rec`,
 * and to a codeunit's `OnRun` through `Codeunit.Run(Codeunit::"Name")`. Names don't care about case.
 */
export async function alGraph(input: ExtractInput): Promise<CodeGraph> {
  const parse = await alParser();
  const trees: Parsed[] = [];
  const owners: Owner[] = [];
  try {
    for (const app of findApps(input.files)) {
      for (const file of app.files) {
        const parsed = parse(await input.read(file));
        trees.push(parsed);
        for (const object of readObjects(parsed.root)) owners.push(ownerOf(file, object));
      }
    }
    // Procedures by object: an extension's are its base's too.
    const byObject = new Map<string, Code[]>();
    for (const owner of owners) {
      const { kind, name, base } = owner.object;
      const key = objectKey(kind.replace(/extension$/, ""), base ?? name);
      byObject.set(key, [...(byObject.get(key) ?? []), ...owner.codes]);
    }
    const graph = emptyGraph();
    for (const owner of owners) {
      for (const code of owner.codes) {
        const calls: GraphCall[] = [];
        for (const node of walk(code.node)) {
          const target = callTarget(node, owner, byObject);
          if (target !== undefined) {
            const boolArgs = alBoolArgs(node);
            calls.push({
              line: lineOf(node),
              label: target.name,
              to: target.key,
              ...(boolArgs !== undefined ? { boolArgs } : {}),
            });
          }
        }
        const effects = alEffects(code.node);
        const meta = alFnMeta(code.node);
        addFn(graph, {
          key: code.key,
          file: code.file,
          name: code.name,
          startLine: lineOf(code.node),
          endLine: endLineOf(code.node),
          calls,
          ...(effects.length > 0 ? { effects } : {}),
          ...(meta.errorRanges.length > 0 ? { errorRanges: meta.errorRanges } : {}),
          ...(meta.params.length > 0 ? { params: meta.params } : {}),
          ...(meta.boolBranches.length > 0 ? { boolBranches: meta.boolBranches } : {}),
        });
      }
    }
    return graph;
  } finally {
    for (const tree of trees) tree.free();
  }
}

const objectKey = (kind: string, name: string): string => `${kind.toLowerCase()} ${name.toLowerCase()}`;

function ownerOf(file: string, object: AlObject): Owner {
  const owner: Owner = { file, object, codes: [] };
  for (const node of walk(object.body)) {
    if (node.type !== "procedure" && node.type !== "trigger_declaration") continue;
    const own =
      node.type === "procedure"
        ? identifierOf(field(node, "name"))
        : (identifierOf(node.namedChildren[1]) ?? undefined);
    if (own === undefined) continue;
    // A trigger is named by what it is on: an action's OnAction is `Release.OnAction`.
    const on = node.type === "trigger_declaration" ? holderOf(node) : undefined;
    const name = `${object.name}.${on === undefined ? own : `${on}.${own}`}`;
    owner.codes.push({ key: `${file}#${name}#${lineOf(node)}`, file, name, node, object: owner });
  }
  return owner;
}

/** The action or field a trigger is on, if it is on one. */
function holderOf(trigger: Node): string | undefined {
  for (let node = trigger.parent; node !== null; node = node.parent) {
    if (node.type.endsWith("_declaration") && node.type !== "trigger_declaration") {
      const name = node.namedChildren.find((child) => child.type.endsWith("identifier"));
      return node.type === "action_declaration" || node.type === "field_declaration" ? identifierOf(name) : undefined;
    }
  }
  return undefined;
}

function callTarget(node: Node, owner: Owner, byObject: ReadonlyMap<string, Code[]>): Code | undefined {
  const procedure = (kind: string, object: string | undefined, member: string) =>
    object === undefined
      ? undefined
      : (byObject.get(objectKey(kind, object)) ?? []).find(
          (code) => code.node.type === "procedure" && code.name.toLowerCase().endsWith(`.${member.toLowerCase()}`),
        );
  const self = owner.object;
  const selfKind = self.kind.replace(/extension$/, "");
  const selfName = self.base ?? self.name;
  // `Proc(…)`: a procedure of this object.
  if (node.type === "call_expression") {
    const fn = field(node, "function");
    const name = identifierOf(fn);
    if (name !== undefined) return procedure(selfKind, selfName, name);
  }
  const call = callOf(node);
  if (call === undefined || call.receiver === undefined) return undefined;
  const receiver = call.receiver.toLowerCase();
  if (receiver === "codeunit" && call.member === "run") {
    const name = codeunitOf(call.args[0]);
    return name === undefined
      ? undefined
      : (byObject.get(objectKey("codeunit", name)) ?? []).find((code) => code.name.toLowerCase().endsWith(".onrun"));
  }
  if (receiver === "rec" || receiver === "xrec") {
    if (selfKind === "table") return procedure("table", selfName, call.member);
    const source = self.props.get("sourcetable");
    return procedure("table", identifierOf(source), call.member);
  }
  const type = declaredType(call.node, call.receiver);
  if (type?.kind === "object" && type.object === "codeunit") return procedure("codeunit", type.name, call.member);
  if (type?.kind === "record") return procedure("table", type.table, call.member);
  return undefined;
}
