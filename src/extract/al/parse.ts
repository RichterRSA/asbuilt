import { fileURLToPath } from "node:url";
import type { Node } from "web-tree-sitter";

export type { Node };

/** A parsed AL file. `free` releases the tree's memory, which the garbage collector can't reach. */
export type Parsed = { root: Node; free: () => void };

export type Parse = (text: string) => Parsed;

let loaded: Promise<Parse> | undefined;

/**
 * The AL parser: tree-sitter's AL grammar, run as WebAssembly by web-tree-sitter, so there is no native module to
 * build. It is loaded the first time an AL file is read, not when asbuilt is. Syntax errors don't throw: the parser
 * recovers and the facts it can see remain.
 */
export function alParser(): Promise<Parse> {
  loaded ??= (async () => {
    const { Parser, Language } = await import("web-tree-sitter");
    await Parser.init();
    // The grammar is shipped with asbuilt (see vendor/tree-sitter-al/README.md), three folders up from src/ or dist/.
    const wasm = fileURLToPath(new URL("../../../vendor/tree-sitter-al/tree-sitter-al.wasm", import.meta.url));
    const parser = new Parser();
    parser.setLanguage(await Language.load(wasm));
    return (text: string): Parsed => {
      const tree = parser.parse(text);
      if (tree === null) throw new Error("The AL parser gave no tree.");
      return { root: tree.rootNode, free: () => tree.delete() };
    };
  })();
  return loaded;
}

/** The line, from 1, a node starts on. */
export const lineOf = (node: Node): number => node.startPosition.row + 1;

/** The last line of a node, from 1. */
export const endLineOf = (node: Node): number => node.endPosition.row + 1;

/** A node's field, or `undefined`. */
export function field(node: Node, name: string): Node | undefined {
  return node.childForFieldName(name) ?? undefined;
}

/** The children of a node that are code, not comments. */
export const codeChildren = (node: Node): Node[] =>
  node.namedChildren.filter((child) => child.type !== "comment" && child.type !== "multiline_comment");

/** A node and everything below it, in source order. */
export function* walk(node: Node): Generator<Node> {
  yield node;
  for (const child of node.namedChildren) yield* walk(child);
}

/** What an identifier names: `Customer`, or `"Sales Header"` without its quotes. */
export function identifierOf(node: Node | undefined): string | undefined {
  if (node === undefined) return undefined;
  if (node.type === "identifier") return node.text;
  if (node.type === "quoted_identifier") return node.text.slice(1, -1);
  return undefined;
}

/** What a `'string'` literal says, with `''` as one quote; `undefined` for anything else. */
export function stringOf(node: Node | undefined): string | undefined {
  if (node?.type !== "string_literal") return undefined;
  return node.text.slice(1, -1).replaceAll("''", "'");
}

/** A node's text in lower case: AL's keywords and names don't care about case. */
export const lower = (node: Node | undefined): string | undefined => node?.text.toLowerCase();
