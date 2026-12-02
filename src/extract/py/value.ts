import type { FactOf } from "../../facts/fact.ts";
import { argumentsOf, dotted, envNameOf, fieldOf, type Node, stringOf } from "./parse.ts";
import type { FileIndex, Fn } from "./scope.ts";

/** What a value is, as far as the file says: a literal (with `{}` for the parts it doesn't state), or an environment variable and what follows it. */
export type Url = FactOf<"http">["url"];

/** Where a value is read: a file, and the function it is in (for its parameters, locals and `self`). */
export type Ctx = { index: FileIndex; fn: Fn };

const DEPTH = 6;

export function append(url: Url, tail: string): Url {
  if ("literal" in url) return { literal: `${url.literal}${tail}` };
  return { env: url.env, path: `${url.path ?? ""}${tail}` };
}

/** A name or topic as the facts write it: a plain literal, or `${X}` for an environment variable. */
export function nameOf(ctx: Ctx, node: Node | undefined): string | undefined {
  const value = urlOf(ctx, node);
  if (value === undefined) return undefined;
  if ("literal" in value) return value.literal.includes("{}") ? undefined : value.literal;
  return value.path === undefined ? `\${${value.env}}` : undefined;
}

/**
 * The value an expression has, when the file states it: a string, an f-string, `%` or `.format` text, a `+` or
 * `urljoin` of such, an environment read (`os.environ["X"]`, with any default), a name or `self.x` assigned once, a
 * a call of a parameterless function or method of the file that returns one value, and `a or b`
 * with one operand the file states. Text built from parts it doesn't state keeps `{}` in their place; a value that
 * starts with such a part isn't one.
 */
export function urlOf(ctx: Ctx, node: Node | undefined, depth = 0): Url | undefined {
  if (node === undefined || depth > DEPTH) return undefined;
  const next = (inner: Node | undefined) => urlOf(ctx, inner, depth + 1);
  switch (node.kind()) {
    case "string":
    case "concatenated_string":
      return textOf(ctx, node, depth);
    case "parenthesized_expression":
    case "await":
      return next(node.children().find((child) => child.isNamed()));
    case "identifier": {
      const name = node.text();
      const assigned = ctx.fn.locals.get(name);
      if (assigned !== undefined) return next(assigned ?? undefined);
      // A parameter's default isn't its value: the caller may pass another.
      if (ctx.fn.params.has(name)) return undefined;
      const top = ctx.index.top.locals.get(name);
      if (top !== undefined)
        return top === null ? undefined : urlOf({ index: ctx.index, fn: ctx.index.top }, top, depth + 1);
      return imported(ctx, name, undefined, depth);
    }
    case "attribute": {
      const object = fieldOf(node, "object");
      const link = object?.kind() === "identifier" ? ctx.index.links.get(object.text()) : undefined;
      if (object !== undefined && link !== undefined && link.name === undefined) {
        return imported(ctx, object.text(), fieldOf(node, "attribute")?.text(), depth);
      }
      const held = attrOf(ctx, node);
      return held === undefined ? undefined : urlOf({ index: ctx.index, fn: held.fn }, held.value, depth + 1);
    }
    case "binary_operator":
      return binary(ctx, node, depth);
    case "boolean_operator": {
      if (node.children().some((child) => child.kind() === "and")) return undefined;
      const found = [fieldOf(node, "left"), fieldOf(node, "right")].map(next).filter((value) => value !== undefined);
      return found.length === 1 ? found[0] : undefined;
    }
    case "subscript": {
      const env = envNameOf(ctx.index.parsed, node);
      return env === undefined ? undefined : { env };
    }
    case "call":
      return callValue(ctx, node, depth);
    default:
      return undefined;
  }
}

/** `self.x`: what the class assigns it, when once. */
export function attrOf(ctx: Ctx, node: Node): { value: Node; fn: Fn } | undefined {
  const object = fieldOf(node, "object");
  const name = fieldOf(node, "attribute")?.text();
  if (object?.kind() !== "identifier" || ctx.fn.self === undefined || object.text() !== ctx.fn.self) return undefined;
  const held = name === undefined ? undefined : ctx.fn.cls?.attrs.get(name);
  return held ?? undefined;
}

/** A string, f-string or implicit concatenation as one value. */
function textOf(ctx: Ctx, node: Node, depth: number): Url | undefined {
  const plain = stringOf(node);
  if (plain !== undefined) return { literal: plain };
  const pieces =
    node.kind() === "concatenated_string" ? node.children().filter((child) => child.kind() === "string") : [node];
  let value: Url | undefined;
  for (const piece of pieces) {
    const part = fString(ctx, piece, depth, value === undefined);
    if (part === undefined) return undefined;
    value = value === undefined ? part : append(value, "literal" in part ? part.literal : "{}");
  }
  return value;
}

/** One string literal, which may be an f-string. Only a first part may begin with a value that isn't text. */
function fString(ctx: Ctx, node: Node, depth: number, first: boolean): Url | undefined {
  const plain = stringOf(node);
  if (plain !== undefined) return { literal: plain };
  const parts = node.children();
  const start = parts[0]?.text() ?? "";
  if (!/[fF]/.test(start) || /[bB]/.test(start)) return undefined;
  let head: Url | undefined;
  let text = "";
  for (const part of parts.slice(1, -1)) {
    if (part.kind() === "string_content") {
      if (part.text().includes("\\") && !/[rR]/.test(start)) return undefined;
      text += part.text().replace(/\{\{/g, "{").replace(/\}\}/g, "}");
    } else if (part.kind() === "interpolation") {
      const value = urlOf(
        ctx,
        part.children().find((child) => child.isNamed()),
        depth + 1,
      );
      if (first && head === undefined && text === "") {
        if (value === undefined) return undefined;
        head = value;
      } else text += value !== undefined && "literal" in value ? value.literal : "{}";
    } else return undefined;
  }
  return head === undefined ? { literal: text } : append(head, text);
}

/** `a + b`, `"…%s…" % x`. */
function binary(ctx: Ctx, node: Node, depth: number): Url | undefined {
  const left = fieldOf(node, "left");
  const right = fieldOf(node, "right");
  const operator = node
    .children()
    .find((child) => !child.isNamed())
    ?.text();
  if (operator === "+") {
    const head = urlOf(ctx, left, depth + 1);
    if (head === undefined) return undefined;
    const tail = urlOf(ctx, right, depth + 1);
    return append(head, tail !== undefined && "literal" in tail ? tail.literal : "{}");
  }
  if (operator === "%") {
    const text = urlOf(ctx, left, depth + 1);
    return text !== undefined && "literal" in text ? { literal: text.literal.replace(/%[sdr]/g, "{}") } : undefined;
  }
  return undefined;
}

const TRIMS = new Set(["rstrip", "strip", "removesuffix", "lower"]);

function callValue(ctx: Ctx, node: Node, depth: number): Url | undefined {
  const parsed = ctx.index.parsed;
  const env = envNameOf(parsed, node);
  if (env !== undefined) return { env };
  const callee = fieldOf(node, "function");
  const args = argumentsOf(node);
  const path = dotted(parsed, callee);
  if (path === "urllib.parse.urljoin" && args.positional.length === 2) {
    const base = urlOf(ctx, args.positional[0], depth + 1);
    if (base === undefined) return undefined;
    const rest = urlOf(ctx, args.positional[1], depth + 1);
    const tail = rest !== undefined && "literal" in rest ? rest.literal.replace(/^\/+/, "") : "{}";
    return append(base, `/${tail}`);
  }
  if (callee?.kind() !== "attribute") return callee?.kind() === "identifier" ? ownCall(ctx, node, depth) : undefined;
  const object = fieldOf(callee, "object");
  const method = fieldOf(callee, "attribute")?.text() ?? "";
  if (method === "format" && object?.kind() === "string") {
    const text = stringOf(object);
    return text === undefined ? undefined : { literal: text.replace(/\{[^{}]*\}/g, "{}") };
  }
  if (TRIMS.has(method)) {
    const value = urlOf(ctx, object, depth + 1);
    return value !== undefined && method !== "lower" ? value : undefined;
  }
  return ownCall(ctx, node, depth);
}

/** A call of a function of the file, or a method of the same class, with no arguments, whose body has one `return`. */
function ownCall(ctx: Ctx, node: Node, depth: number): Url | undefined {
  if (argumentsOf(node).positional.length > 0 || argumentsOf(node).keyword.size > 0) return undefined;
  const callee = fieldOf(node, "function");
  let target: Fn | undefined;
  if (callee?.kind() === "identifier")
    target = ctx.index.fns.find(
      (fn) => fn.name === callee.text() && fn.cls === undefined && fn.node !== ctx.index.top.node,
    );
  else if (callee?.kind() === "attribute") {
    const object = fieldOf(callee, "object");
    if (object?.kind() === "identifier" && object.text() === ctx.fn.self)
      target = ctx.fn.cls?.methods.get(fieldOf(callee, "attribute")?.text() ?? "");
  }
  if (target === undefined || target.returns.length !== 1) return undefined;
  return urlOf({ index: ctx.index, fn: target }, target.returns[0], depth + 1);
}

/** A module-level name another file of the repository holds: `from .config import API`, or `config.API` for a module. */
function imported(ctx: Ctx, local: string, member: string | undefined, depth: number): Url | undefined {
  const link = ctx.index.links.get(local);
  if (link === undefined) return undefined;
  if ((link.name === undefined) !== (member !== undefined)) return undefined;
  const target = ctx.index.files.get(link.file);
  const held = target?.top.locals.get(member ?? link.name ?? "");
  return target === undefined || held === undefined || held === null
    ? undefined
    : urlOf({ index: target, fn: target.top }, held, depth + 1);
}
