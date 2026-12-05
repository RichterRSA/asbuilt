import { mergeShapes, parseShape, type Shape } from "../../contract/shape.ts";
import type { Fact, FactOf } from "../../facts/fact.ts";
import { bodyReads } from "./body-reads.ts";
import { exprShape, localsOf, staticJson, unstringified } from "./expr-shape.ts";
import { child, isNode, type Node, nameOf, nodes, stringOf, unwrapped } from "./parse.ts";
import type { Scope } from "./scope.ts";
import { lookup } from "./scope.ts";
import { typeShape } from "./type-shape.ts";
import { zodShape } from "./zod-shape.ts";

/**
 * How a handler gets its request and sends its answer: `express` and `fastify` take `(req, res)` and read `req.body`
 * (Fastify may also return the answer); `fetch` is a Next.js route handler, `(request) => Response`; `azure` is an
 * Azure Functions v4 handler, which returns `{ jsonBody }`.
 */
export type Flavor = "express" | "fastify" | "fetch" | "azure";

/** What a handler reads and answers: a shape, or that there was a body and it couldn't be read. */
export type HandlerShapes = { request?: Shape; response?: Shape; unread: ("request" | "response")[] };

/** Types the route's registration states for the body and the answer (Fastify's generics and schemas). */
export type Hints = { request?: Shape; response?: Shape };

const EXPRESS_SEND = new Set(["json", "send", "jsonp"]);
const STATUS = new Set(["status", "code"]);

/** The shapes of a handler written as a function. Anything the handler does that this can't read is `unread`. */
export function handlerShapes(fn: Node, flavor: Flavor, scope: Scope, hints: Hints = {}): HandlerShapes {
  const params = nodes(fn.params);
  const req = nameOf(params[0]);
  const res = nameOf(params[1]);
  const body = child(fn, "body");
  const result: HandlerShapes = { unread: [] };
  if (body === undefined) return result;
  const locals = localsOf(body);

  const request = hints.request ?? annotated(params[0], 2, scope);
  if (request !== undefined) {
    result.request = request;
  } else if (req !== undefined) {
    const reads = bodyReads(body, (node) => isRequestBody(node, req, flavor), scope);
    if (reads.shape !== undefined) result.request = reads.shape;
    if (reads.unread) result.unread.push("request");
  }

  const answer = hints.response ?? (flavor === "express" ? annotated(params[1], 0, scope) : undefined);
  if (answer !== undefined) {
    result.response = answer;
    return result;
  }
  const sent = responses(body, flavor, res);
  const successful = sent.filter((one) => one.status === undefined || one.status < 400);
  const shapes: Shape[] = [];
  let unread = false;
  for (const one of successful) {
    if (one.json === undefined) continue;
    // A plain string is not JSON; nothing is said of it.
    if (one.json.type === "Literal" && typeof one.json.value === "string") continue;
    const shape = exprShape(one.json, scope, locals);
    if (shape === undefined) unread = true;
    else shapes.push(shape);
  }
  if (unread) result.unread.push("response");
  else if (shapes.length > 0) result.response = mergeShapes(shapes);
  return result;
}

/** The type argument of a handler's `req: Request<…>` or `res: Response<…>` at a position, as a shape. */
function annotated(param: Node | undefined, position: number, scope: Scope): Shape | undefined {
  const annotation = param === undefined ? undefined : child(param, "typeAnnotation");
  const reference = annotation === undefined ? undefined : child(annotation, "typeAnnotation");
  const args = reference === undefined ? undefined : child(reference, "typeArguments");
  const wanted = nodes(args?.params)[position];
  // An empty `{}` stands for "none given": it names nothing.
  if (wanted === undefined || (wanted.type === "TSTypeLiteral" && nodes(wanted.members).length === 0)) return undefined;
  if (wanted.type === "TSAnyKeyword" || wanted.type === "TSUnknownKeyword") return undefined;
  return typeShape(wanted, scope);
}

function isRequestBody(node: Node, req: string, flavor: Flavor): boolean {
  if (flavor === "express" || flavor === "fastify") {
    return (
      node.type === "MemberExpression" &&
      node.computed !== true &&
      nameOf(child(node, "object")) === req &&
      nameOf(child(node, "property")) === "body"
    );
  }
  if (node.type !== "CallExpression" || nodes(node.arguments).length > 0) return false;
  const callee = child(node, "callee");
  return (
    callee?.type === "MemberExpression" &&
    nameOf(child(callee, "object")) === req &&
    nameOf(child(callee, "property")) === "json"
  );
}

/** One answer a handler sends: the expression of its JSON body, and its status where the code states one. */
type Sent = { json: Node | undefined; status?: number };

/** Every answer in a handler, in source order; a function nested in it is part of it. */
function responses(body: Node, flavor: Flavor, res: string | undefined): Sent[] {
  const found: Sent[] = [];
  const own = (node: Node, depth: number, visit: (node: Node, direct: boolean) => void) => {
    visit(node, depth === 0);
    for (const key in node) {
      if (key === "parent") continue;
      const value = node[key];
      const next = nested(node, value) ? depth + 1 : depth;
      if (Array.isArray(value)) for (const item of value) if (isNode(item)) own(item, next, visit);
      if (!Array.isArray(value) && isNode(value)) own(value, next, visit);
    }
  };
  const expression = body.type !== "BlockStatement";
  if (expression) addReturned(body, flavor, res, found);
  own(body, 0, (node, direct) => {
    if (node.type === "ReturnStatement" && direct) addReturned(child(node, "argument"), flavor, res, found);
    if (node.type === "CallExpression") addCall(node, flavor, res, found);
    if (flavor === "fetch" && node.type === "NewExpression") {
      const made = newResponse(node);
      if (made !== undefined) found.push(made);
    }
  });
  return found;
}

function nested(parent: Node, value: unknown): boolean {
  return (
    isNode(value) &&
    (value.type === "ArrowFunctionExpression" || value.type === "FunctionExpression") &&
    parent !== value
  );
}

/** A value a handler returns: a Fastify handler's answer, or an Azure handler's response object. */
function addReturned(value: Node | undefined, flavor: Flavor, res: string | undefined, found: Sent[]): void {
  const node = unwrapped(value);
  if (node === undefined) return;
  if (flavor === "fastify") {
    // `return reply.send(x)` is found as the call; any other value returned is the answer.
    if (node.type === "CallExpression" && chainRoot(node) === res) return;
    if (node.type === "Identifier" && nameOf(node) === res) return;
    found.push({ json: node });
  } else if (flavor === "azure" && node.type === "ObjectExpression") {
    const json = property(node, "jsonBody") ?? unstringified(property(node, "body"));
    const status = numberOf(property(node, "status"));
    if (json !== undefined) found.push({ json, ...(status === undefined ? {} : { status }) });
  }
}

function addCall(call: Node, flavor: Flavor, res: string | undefined, found: Sent[]): void {
  const callee = child(call, "callee");
  const method = callee?.type === "MemberExpression" ? nameOf(child(callee, "property")) : undefined;
  const [first, second] = nodes(call.arguments);
  if ((flavor === "express" || flavor === "fastify") && method !== undefined && res !== undefined) {
    if (!EXPRESS_SEND.has(method) || chainRoot(call) !== res) return;
    const status = statusOf(call);
    found.push({ json: first, ...(status === undefined ? {} : { status }) });
  } else if (flavor === "fetch" && method === "json") {
    // `Response.json(x, { status })`, `NextResponse.json(x, { status })`
    const owner = nameOf(child(callee ?? call, "object"));
    if (owner !== "Response" && owner !== "NextResponse") return;
    const status = numberOf(property(second, "status"));
    found.push({ json: first, ...(status === undefined ? {} : { status }) });
  }
}

/** `new Response(JSON.stringify(x), { status })` is an answer too. */
function newResponse(node: Node): Sent | undefined {
  if (node.type !== "NewExpression") return undefined;
  const name = nameOf(child(node, "callee"));
  if (name !== "Response" && name !== "NextResponse") return undefined;
  const [first, second] = nodes(node.arguments);
  const stringified = unstringified(first);
  if (stringified === first || stringified === undefined) return undefined;
  const status = numberOf(property(second, "status"));
  return { json: stringified, ...(status === undefined ? {} : { status }) };
}

/** The name at the start of a chain of calls and members: `res` in `res.status(201).json(x)`. */
function chainRoot(node: Node): string | undefined {
  let at: Node | undefined = node;
  while (at !== undefined) {
    if (at.type === "Identifier") return nameOf(at);
    at =
      at.type === "CallExpression"
        ? child(at, "callee")
        : at.type === "MemberExpression"
          ? child(at, "object")
          : undefined;
  }
  return undefined;
}

/** The status a chain sets: `.status(404)` or `.code(404)` anywhere in `res.status(404).json(x)`. */
function statusOf(call: Node): number | undefined {
  let at: Node | undefined = call;
  while (at !== undefined) {
    if (at.type === "CallExpression") {
      const callee = child(at, "callee");
      const method = callee?.type === "MemberExpression" ? nameOf(child(callee, "property")) : undefined;
      if (method !== undefined && STATUS.has(method)) return numberOf(nodes(at.arguments)[0]);
      at = callee;
    } else {
      at = at.type === "MemberExpression" ? child(at, "object") : undefined;
    }
  }
  return undefined;
}

function numberOf(node: Node | undefined): number | undefined {
  return node?.type === "Literal" && typeof node.value === "number" ? node.value : undefined;
}

function property(object: Node | undefined, key: string): Node | undefined {
  if (object?.type !== "ObjectExpression") return undefined;
  for (const prop of nodes(object.properties)) {
    if (prop.type !== "Property" || prop.computed === true) continue;
    const name = child(prop, "key");
    if (nameOf(name) === key || stringOf(name) === key) return child(prop, "value");
  }
  return undefined;
}

const FUNCTIONS = new Set(["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"]);

/**
 * The function a route's handler argument names: one written in place, one of this file or an imported one by name,
 * or the one wrapped by a call that takes only it (`asyncHandler(async (req, res) => …)`).
 */
export function resolveHandler(node: Node | undefined, scope: Scope, depth = 0): Node | undefined {
  if (node === undefined || depth > 3) return undefined;
  if (FUNCTIONS.has(node.type)) return node;
  if (node.type === "Identifier") {
    const found = lookup(scope, nameOf(node) ?? "");
    if (found === undefined) return undefined;
    if (found.node.type === "FunctionDeclaration") return found.node;
    return resolveHandler(child(found.node, "init"), found.scope, depth + 1);
  }
  if (node.type === "CallExpression") {
    const args = nodes(node.arguments);
    return args.length === 1 ? resolveHandler(args[0], scope, depth + 1) : undefined;
  }
  return undefined;
}

/**
 * A route fact with the shapes its handler has, and an `unread` fact for each body the handler has and this couldn't
 * read. A handler this can't find the function of says nothing.
 */
export function withShapes(
  fact: FactOf<"route">,
  handler: Node | undefined,
  flavor: Flavor,
  scope: Scope,
  hints: Hints = {},
): Fact[] {
  if (handler === undefined) return [fact];
  const found = handlerShapes(handler, flavor, scope, hints);
  const shaped: FactOf<"route"> = { ...fact };
  if (found.request !== undefined) shaped.request = found.request;
  if (found.response !== undefined) shaped.response = found.response;
  const unread = found.unread.map(
    (which): Fact => ({
      fact: "unread",
      kind: "shape",
      detail: `${which} of ${fact.method} ${fact.path}`,
      reason: "a type or schema this can't read",
      at: fact.at,
    }),
  );
  return [shaped, ...unread];
}

/** A schema given for a body: a Zod schema, or a JSON Schema written out in the code. */
export function schemaShape(node: Node | undefined, scope: Scope): Shape | undefined {
  if (node === undefined) return undefined;
  const zod = zodShape(node, scope);
  if (zod !== undefined) return zod;
  const json = parseShape(staticJson(node));
  return json?.type !== undefined || json?.properties !== undefined ? json : undefined;
}
