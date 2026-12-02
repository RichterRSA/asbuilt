import { codeChildren, field, identifierOf, lineOf, type Node } from "./parse.ts";

/** An AL object: `kind` is its keyword in lower case (`page`, `pageextension`, `codeunit`, `table`). */
export type AlObject = {
  kind: string;
  name: string;
  line: number;
  body: Node;
  /** The object's own properties (`SourceTable = …;`), by name in lower case. */
  props: Map<string, Node>;
  /** What an extension object extends. */
  base?: string;
};

/** The objects declared at a file's top level. */
export function readObjects(root: Node): AlObject[] {
  const objects: AlObject[] = [];
  for (const node of codeChildren(root)) {
    if (!node.type.endsWith("_declaration")) continue;
    const name = identifierOf(field(node, "object_name"));
    if (name === undefined) continue;
    // An object with nothing in its braces has no body: the declaration stands in for it.
    const body = field(node, "body") ?? node;
    const object: AlObject = {
      kind: node.type.slice(0, -"_declaration".length),
      name,
      line: lineOf(node),
      body,
      props: properties(body),
    };
    const base = identifierOf(field(node, "base_object"));
    if (base !== undefined) object.base = base;
    objects.push(object);
  }
  return objects;
}

/** The `Name = value;` properties directly inside a body, by name in lower case; the first of a name counts. */
export function properties(body: Node): Map<string, Node> {
  const found = new Map<string, Node>();
  for (const node of body.namedChildren) {
    if (node.type !== "property") continue;
    const name = field(node, "name")?.text.toLowerCase();
    const value = field(node, "value");
    if (name !== undefined && value !== undefined && !found.has(name)) found.set(name, value);
  }
  return found;
}

/** An attribute (`[EventSubscriber(…)]`) and the procedure it is on. */
export type Attribute = { name: string; arguments: Node[]; procedure: Node; line: number };

/** The attributes of the procedures directly inside an object's body, in source order. */
export function attributes(body: Node): Attribute[] {
  const found: Attribute[] = [];
  let pending: Node[] = [];
  for (const node of codeChildren(body)) {
    if (node.type === "attribute_item") {
      pending.push(node);
    } else {
      if (node.type === "procedure") {
        for (const item of pending) {
          const content = field(item, "attribute");
          const name = content === undefined ? undefined : field(content, "name")?.text.toLowerCase();
          if (content === undefined || name === undefined) continue;
          const list = field(content, "arguments")?.namedChildren[0];
          found.push({
            name,
            arguments: list === undefined ? [] : codeChildren(list),
            procedure: node,
            line: lineOf(item),
          });
        }
      }
      pending = [];
    }
  }
  return found;
}

/** What a variable, parameter or return value is declared as, as far as extractors care. */
export type VarType =
  | { kind: "record"; table: string | undefined; temporary: boolean }
  | { kind: "object"; object: string; name: string }
  | { kind: "other"; name: string };

/** The type a `type_specification` node declares. A record named by id has no `table`. */
export function typeOf(spec: Node): VarType {
  const type = spec.namedChildren[0];
  if (type?.type === "record_type") {
    const temporary = type.namedChildren.some((child) => child.type === "temporary_keyword");
    return { kind: "record", table: identifierOf(field(type, "reference")), temporary };
  }
  if (type?.type === "object_reference_type") {
    const name = identifierOf(field(type, "reference"));
    const object = field(type, "object_type")?.text.toLowerCase();
    if (name !== undefined && object !== undefined) return { kind: "object", object, name };
  }
  return { kind: "other", name: (type?.text ?? "").toLowerCase() };
}

/**
 * What the name at `at` is declared as: a parameter or `var` of the procedure or trigger around it, else a `var` of
 * the object. AL names don't care about case.
 */
export function declaredType(at: Node, name: string): VarType | undefined {
  const wanted = name.toLowerCase();
  for (let scope = at.parent; scope !== null; scope = scope.parent) {
    const parameters = field(scope, "parameters")?.namedChildren ?? [];
    for (const parameter of parameters) {
      const type = field(parameter, "type");
      if (identifierOf(field(parameter, "name"))?.toLowerCase() === wanted && type !== undefined) return typeOf(type);
    }
    for (const section of scope.namedChildren) {
      if (section.type !== "var_section") continue;
      for (const declaration of field(section, "body")?.namedChildren ?? []) {
        const type = field(declaration, "type");
        if (identifierOf(field(declaration, "name"))?.toLowerCase() === wanted && type !== undefined) {
          return typeOf(type);
        }
      }
    }
  }
  return undefined;
}

/** The procedure or trigger a node is inside, if any. */
export function enclosingCode(node: Node): Node | undefined {
  for (let scope = node.parent; scope !== null; scope = scope.parent) {
    if (scope.type === "procedure" || scope.type === "trigger_declaration") return scope;
  }
  return undefined;
}
