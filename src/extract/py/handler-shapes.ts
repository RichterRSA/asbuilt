import { mergeShapes, type Shape } from "../../contract/shape.ts";
import type { Fact, FactOf } from "../../facts/fact.ts";
import { argumentsOf, dotted, fieldOf, type Node, type Parsed } from "./parse.ts";
import { bodyReads, type Classes, valueShape } from "./shapes.ts";

/** The names a function assigns exactly once, with their values; a name assigned twice holds either, so it is `null`. */
export function localsOf(def: Node): Map<string, Node | null> {
  const found = new Map<string, Node | null>();
  const body = fieldOf(def, "body");
  for (const assignment of body?.findAll({ rule: { kind: "assignment" } }) ?? []) {
    const target = fieldOf(assignment, "left");
    const value = fieldOf(assignment, "right");
    if (target?.kind() !== "identifier" || value === undefined) continue;
    found.set(target.text(), found.has(target.text()) ? null : value);
  }
  return found;
}

/** The first parameter's name: the request, in an Azure Functions handler. */
function firstParam(def: Node): string | undefined {
  const params = fieldOf(def, "parameters")
    ?.children()
    .filter((child) => child.isNamed());
  const first = params?.[0];
  if (first?.kind() === "identifier") return first.text();
  return first
    ?.children()
    .find((child) => child.kind() === "identifier")
    ?.text();
}

/**
 * The shapes of an Azure Functions handler: the body it reads from `req.get_json()` (or `json.loads(req.get_body())`),
 * and the JSON it answers with in `func.HttpResponse(json.dumps({…}))`. An answer that isn't built in place, such as an
 * upstream body passed on, is unread; a plain string isn't JSON and says nothing.
 */
export function pyHandlerShapes(
  parsed: Parsed,
  def: Node,
  classes: Classes,
): { request?: Shape; response?: Shape; unread: ("request" | "response")[] } {
  const result: { request?: Shape; response?: Shape; unread: ("request" | "response")[] } = { unread: [] };
  const body = fieldOf(def, "body");
  if (body === undefined) return result;
  const req = firstParam(def);
  const locals = localsOf(def);
  if (req !== undefined) {
    const isBody = (node: Node): boolean => {
      if (node.kind() !== "call") return false;
      const callee = dotted(parsed, fieldOf(node, "function"));
      if (callee === `${req}.get_json`) return true;
      return callee === "json.loads" && node.text().includes(`${req}.get_body(`);
    };
    const reads = bodyReads(parsed, body, isBody, classes);
    if (reads.shape !== undefined) result.request = reads.shape;
  }

  const shapes: Shape[] = [];
  let unread = false;
  for (const call of body.findAll({ rule: { kind: "call" } })) {
    if (dotted(parsed, fieldOf(call, "function")) !== "azure.functions.HttpResponse") continue;
    const args = argumentsOf(call);
    const status = args.keyword.get("status_code");
    const code = status?.kind() === "integer" ? Number(status.text()) : undefined;
    if (status !== undefined && (code === undefined || code >= 400)) continue;
    const content = args.keyword.get("body") ?? args.positional[0];
    if (content === undefined || content.kind() === "string" || content.kind() === "concatenated_string") continue;
    const json = dumped(parsed, content, locals);
    const shape = json === undefined ? undefined : valueShape(parsed, json, locals);
    if (shape === undefined) unread = true;
    else shapes.push(shape);
  }
  if (unread) result.unread.push("response");
  else if (shapes.length > 0) result.response = mergeShapes(shapes);
  return result;
}

/** What `json.dumps(x)` dumps, also through a name assigned once to it. */
function dumped(parsed: Parsed, node: Node, locals: ReadonlyMap<string, Node | null>): Node | undefined {
  const value = node.kind() === "identifier" ? (locals.get(node.text()) ?? undefined) : node;
  if (value?.kind() !== "call" || dotted(parsed, fieldOf(value, "function")) !== "json.dumps") return undefined;
  return argumentsOf(value).positional[0];
}

/** A route fact with the shapes its handler has, and an `unread` fact for what couldn't be read. */
export function withPyShapes(fact: FactOf<"route">, parsed: Parsed, def: Node | undefined, classes: Classes): Fact[] {
  if (def === undefined) return [fact];
  const found = pyHandlerShapes(parsed, def, classes);
  const shaped: FactOf<"route"> = { ...fact };
  if (found.request !== undefined) shaped.request = found.request;
  if (found.response !== undefined) shaped.response = found.response;
  const unread = found.unread.map(
    (which): Fact => ({
      fact: "unread",
      kind: "shape",
      detail: `${which} of ${fact.method} ${fact.path}`,
      reason: "an answer that isn't built in place",
      at: fact.at,
    }),
  );
  return [shaped, ...unread];
}
