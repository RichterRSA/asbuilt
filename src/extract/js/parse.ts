import { type ParseResult, type ParserOptions, parseSync, rawTransferSupported } from "oxc-parser";

/** File extensions read as JavaScript or TypeScript. */
export const JS_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;

/** Test files: `*.test.*`, `*.spec.*`, and files under `__tests__/` or `__mocks__/`. */
export const TEST_FILE = /(?:^|\/)(?:__tests__|__mocks__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** A parsed JavaScript or TypeScript file, with a way to turn offsets into line numbers. */
export type Parsed = {
  file: string;
  text: string;
  result: ParseResult;
  line: (offset: number) => number;
};

/**
 * The parser's options. Raw transfer hands the tree to JavaScript as bytes rather than as JSON: the same tree, about four
 * times as fast to read, where the platform supports it.
 */
const OPTIONS: ParserOptions & { experimentalRawTransfer: boolean } = {
  sourceType: "module",
  experimentalRawTransfer: rawTransferSupported(),
};

/** Parses a file by its extension. Syntax errors don't throw: the parser recovers and the facts it can see remain. */
export function parse(file: string, text: string): Parsed {
  const result = parseSync(file, text, OPTIONS);
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  const line = (offset: number) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if ((starts[mid] ?? 0) <= offset) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
  return { file, text, result, line };
}

/** A node of the syntax tree, as far as a walk needs to know. */
export type Node = { type: string; start: number; end: number; [key: string]: unknown };

export function isNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";
}

/** The nodes among a list, from a field that holds one; none when it isn't a list. */
export function nodes(value: unknown): Node[] {
  return Array.isArray(value) ? value.filter(isNode) : [];
}

/** Calls `visit` on every node under `root`, parents before children, in source order. */
export function walk(root: unknown, visit: (node: Node) => void): void {
  // Trees have millions of nodes, so this allocates nothing per node: children go on the stack in key order and are
  // then reversed in place, so the first is visited first.
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const value = stack.pop();
    if (typeof value !== "object" || value === null) continue;
    const from = stack.length;
    if (Array.isArray(value)) {
      for (const item of value) if (typeof item === "object" && item !== null) stack.push(item);
    } else {
      if (!isNode(value)) continue;
      visit(value);
      for (const key in value) {
        if (key === "parent") continue;
        const child = value[key];
        if (typeof child === "object" && child !== null) stack.push(child);
      }
    }
    for (let low = from, high = stack.length - 1; low < high; low++, high--) {
      const swap = stack[low];
      stack[low] = stack[high];
      stack[high] = swap;
    }
  }
}

/** A child node by field name, if it is one. */
export function child(node: Node, key: string): Node | undefined {
  const value = node[key];
  return isNode(value) ? value : undefined;
}

/** The expression inside a wrapper that doesn't change its value: parentheses, `await`, `!`, an optional chain. */
export function unwrapped(node: Node | undefined): Node | undefined {
  let at = node;
  while (
    at !== undefined &&
    (at.type === "ParenthesizedExpression" ||
      at.type === "TSNonNullExpression" ||
      at.type === "ChainExpression" ||
      at.type === "AwaitExpression")
  ) {
    at = child(at, "expression") ?? child(at, "argument");
  }
  return at;
}

/** The name of an identifier node (`foo`), or of a non-computed member's property (`x.foo`). */
export function nameOf(node: Node | undefined): string | undefined {
  if (node === undefined) return undefined;
  if (node.type === "Identifier" || node.type === "PrivateIdentifier") {
    return typeof node.name === "string" ? node.name : undefined;
  }
  return undefined;
}

/** For `a.b`, the property name `b` when it is written as a plain name. */
export function memberName(node: Node | undefined): string | undefined {
  if (node?.type !== "MemberExpression" || node.computed === true) return undefined;
  return nameOf(child(node, "property"));
}

/** The directives at the start of a program or function body: `"use server"`, `"use client"`. */
export function directives(body: unknown): string[] {
  if (!Array.isArray(body)) return [];
  const found: string[] = [];
  for (const statement of body) {
    if (!isNode(statement) || typeof statement.directive !== "string") break;
    found.push(statement.directive);
  }
  return found;
}

/** A string literal's text, or a template's when it has no expressions. */
export function stringOf(node: Node | undefined): string | undefined {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;
  if (node?.type !== "TemplateLiteral" || !Array.isArray(node.quasis) || node.quasis.length !== 1) return undefined;
  const quasi = node.quasis[0];
  if (!isNode(quasi)) return undefined;
  const value = quasi.value;
  return typeof value === "object" && value !== null && "cooked" in value && typeof value.cooked === "string"
    ? value.cooked
    : undefined;
}

/** A template's raw text, with `?` where its expressions are. */
export function templateText(quasi: Node | undefined): string {
  if (quasi?.type !== "TemplateLiteral" || !Array.isArray(quasi.quasis)) return "";
  return quasi.quasis
    .map((part: unknown) => (typeof part === "object" && part !== null && "value" in part ? rawOf(part.value) : ""))
    .join(" ? ");
}

function rawOf(value: unknown): string {
  return typeof value === "object" && value !== null && "raw" in value && typeof value.raw === "string"
    ? value.raw
    : "";
}
