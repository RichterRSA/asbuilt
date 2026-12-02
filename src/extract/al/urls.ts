import type { Site } from "./calls.ts";
import { declaredType, enclosingCode } from "./objects.ts";
import { codeChildren, field, identifierOf, type Node, stringOf, walk } from "./parse.ts";

/** A URL built from a setup field and literal text: the setting `Table.Field`, then the text that follows it. */
export type SettingUrl = { setting: string; path?: string };

/**
 * What an expression says: literal text, optionally after a setting. `open` is when text the code doesn't state
 * (a parameter, a call) follows the setting, so the literal text after it isn't the whole path.
 */
type Parts = { setting?: string; text: string; open?: true };

const MAX_DEPTH = 5;

/**
 * The URL an expression builds from a field of a `Record` variable, as the setting `<Table>.<Field>`, followed by
 * literal text with `+`. Follows a local variable assigned once in its procedure, and a parameterless procedure of the
 * same object that has a single `exit`. Text the code doesn't state after the setting leaves the `path` out. Anything
 * else, including a URL with no setting, is `undefined`.
 */
export function settingUrl(site: Site, node: Node | undefined): SettingUrl | undefined {
  const parts = node === undefined ? undefined : partsOf(site, node, 0);
  if (parts?.setting === undefined) return undefined;
  return parts.open === true ? { setting: parts.setting } : { setting: parts.setting, path: parts.text };
}

function partsOf(site: Site, node: Node, depth: number): Parts | undefined {
  if (depth > MAX_DEPTH) return undefined;
  const text = stringOf(node);
  if (text !== undefined) return { text };
  switch (node.type) {
    case "additive_expression": {
      const left = field(node, "left");
      const right = field(node, "right");
      if (field(node, "operator")?.text !== "+" || left === undefined || right === undefined) return undefined;
      const head = partsOf(site, left, depth + 1);
      const tail = partsOf(site, right, depth + 1);
      if (head === undefined) return undefined;
      if (tail === undefined)
        return head.setting === undefined ? undefined : { setting: head.setting, text: "", open: true };
      if (tail.setting !== undefined) return undefined;
      const open = head.open === true || tail.open === true;
      return {
        ...(head.setting === undefined ? {} : { setting: head.setting }),
        text: head.text + tail.text,
        ...(open ? { open: true as const } : {}),
      };
    }
    case "member_expression":
      return fieldParts(node);
    case "identifier": {
      const value = assignedOnce(node);
      return value === undefined ? undefined : partsOf(site, value, depth + 1);
    }
    case "call_expression": {
      const exit = returned(site, node);
      return exit === undefined ? undefined : partsOf(site, exit, depth + 1);
    }
    default:
      return undefined;
  }
}

/** `Setup."Field"` as the setting `Table.Field`, when `Setup` is a record that isn't temporary and names its table. */
function fieldParts(node: Node): Parts | undefined {
  const record = identifierOf(field(node, "object"));
  const name = identifierOf(field(node, "member"));
  if (record === undefined || name === undefined) return undefined;
  const type = declaredType(node, record);
  if (type?.kind !== "record" || type.temporary || type.table === undefined) return undefined;
  return { setting: `${type.table}.${name}`, text: "" };
}

/** The one value a local name is assigned in its procedure, when it is assigned exactly once with `:=`. */
function assignedOnce(name: Node): Node | undefined {
  const scope = enclosingCode(name);
  if (scope === undefined) return undefined;
  const values: Node[] = [];
  for (const statement of walk(scope)) {
    if (statement.type !== "assignment_statement") continue;
    const left = field(statement, "left");
    const right = field(statement, "right");
    if (left?.type !== "identifier" || left.text.toLowerCase() !== name.text.toLowerCase()) continue;
    if (statement.children.some((child) => child.type === "assignment_operator" && child.text !== ":="))
      return undefined;
    if (right !== undefined) values.push(right);
  }
  return values.length === 1 ? values[0] : undefined;
}

/** What a call of a parameterless procedure of the same object returns, when it has one `exit(value)`. */
function returned(site: Site, call: Node): Node | undefined {
  const callee = field(call, "function");
  const args = field(call, "arguments");
  if (callee?.type !== "identifier" || (args !== undefined && codeChildren(args).length > 0)) return undefined;
  const procedures = codeChildren(site.object.body).filter(
    (node) =>
      node.type === "procedure" && identifierOf(field(node, "name"))?.toLowerCase() === callee.text.toLowerCase(),
  );
  const [procedure] = procedures;
  if (procedures.length !== 1 || procedure === undefined) return undefined;
  const exits = [...walk(procedure)].filter((node) => node.type === "exit_statement");
  const [exit] = exits;
  return exits.length === 1 ? exit?.namedChildren[1] : undefined;
}
