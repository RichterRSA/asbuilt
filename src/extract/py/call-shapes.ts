import { hasFields } from "../../contract/shape.ts";
import type { Fact } from "../../facts/fact.ts";
import { argumentsOf, dotted, fieldOf, type Node } from "./parse.ts";
import type { Fn } from "./scope.ts";
import { bodyReads, classesOf, valueShape } from "./shapes.ts";
import type { Ctx } from "./value.ts";

/**
 * The shapes of an HTTP call of `requests` or `httpx`: the dict sent as `json=` (or `data=json.dumps(…)`), and the
 * keys the code uses of the JSON that comes back, found where the call is assigned to a name that `.json()` is called
 * on, or `.json()` is called on the call. A body sent that isn't built in place is `unread`.
 */
export function withCallShapes(ctx: Ctx, node: Node, fact: Fact | undefined): Fact[] {
  if (fact === undefined) return [];
  if (fact.fact !== "http") return [fact];
  const out: Fact[] = [fact];
  const parsed = ctx.index.parsed;
  const args = argumentsOf(node);
  const where = "literal" in fact.url ? fact.url.literal : (fact.url.path ?? fact.url.env);
  const sentNode = args.keyword.get("json") ?? dumpedBody(ctx, args.keyword.get("data"));
  if (sentNode !== undefined) {
    const sent = valueShape(parsed, sentNode, ctx.fn.locals);
    if (sent === undefined) {
      out.push({
        fact: "unread",
        kind: "shape",
        detail: `body sent of ${fact.method ?? "GET"} ${where}`,
        reason: "a body that isn't built in place",
        at: fact.at,
      });
    } else if (hasFields(sent)) {
      fact.sent = sent;
    }
  }
  const root = fn(ctx.fn);
  const isBody = answerOf(ctx, node);
  if (root !== undefined && isBody !== undefined) {
    const reads = bodyReads(parsed, root, isBody, classesOf(parsed.root));
    if (reads.shape !== undefined) fact.read = reads.shape;
  }
  return out;
}

const fn = (scope: Fn): Node | undefined =>
  scope.node.kind() === "function_definition" ? fieldOf(scope.node, "body") : scope.node;

/** What `json.dumps(x)` dumps, or the dumped name's value: the `x` of `data=json.dumps(x)`. */
function dumpedBody(ctx: Ctx, node: Node | undefined): Node | undefined {
  if (node === undefined) return undefined;
  const value = node.kind() === "identifier" ? (ctx.fn.locals.get(node.text()) ?? undefined) : node;
  if (value?.kind() !== "call" || dotted(ctx.index.parsed, fieldOf(value, "function")) !== "json.dumps")
    return undefined;
  return argumentsOf(value).positional[0];
}

/** Whether a node is the JSON of this call's answer, or undefined when the answer isn't held anywhere `.json()` is. */
function answerOf(ctx: Ctx, call: Node): ((node: Node) => boolean) | undefined {
  let top = call;
  let parent = call.parent();
  while (parent !== null && (parent.kind() === "await" || parent.kind() === "parenthesized_expression")) {
    top = parent;
    parent = parent.parent();
  }
  if (parent === null) return undefined;
  if (parent.kind() === "attribute" && fieldOf(parent, "object")?.id() === top.id()) {
    const outer = parent.parent();
    if (fieldOf(parent, "attribute")?.text() !== "json" || outer === null) return undefined;
    return (node) => node.id() === outer.id();
  }
  if (parent.kind() === "assignment" && fieldOf(parent, "right")?.id() === top.id()) {
    const name = fieldOf(parent, "left");
    if (name?.kind() !== "identifier" || ctx.fn.locals.get(name.text()) === null) return undefined;
    const held = name.text();
    return (node) => {
      if (node.kind() !== "call") return false;
      const callee = fieldOf(node, "function");
      return (
        callee?.kind() === "attribute" && callee.text() === `${held}.json` && argumentsOf(node).positional.length === 0
      );
    };
  }
  return undefined;
}
