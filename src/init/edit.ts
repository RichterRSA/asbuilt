import { Document, isMap, isScalar, isSeq, parseDocument } from "yaml";
import { style, text } from "./write.ts";

/** The column of an offset: how far it is from the start of its line. */
function column(source: string, offset: number): number {
  return offset - (source.lastIndexOf("\n", offset - 1) + 1);
}

/** `source` with `lines` inserted at `at`, which is the start of a line or the end of the text. */
function insertAt(source: string, at: number, lines: string[]): string {
  const head = source.slice(0, at);
  const lead = head === "" || head.endsWith("\n") ? "" : "\n";
  return `${head}${lead}${lines.join("\n")}\n${source.slice(at)}`;
}

/** A value as the designs write it, in lines: see `style`. `parent` is the key of the map the value is an entry of. */
function render(value: unknown, parent?: string): string[] {
  const doc = new Document(value);
  style(doc.contents, parent);
  return text(doc).trimEnd().split("\n");
}

/** Lines that start a new section of a file: set apart by a blank line, unless the file has nothing yet. */
const section = (source: string, lines: string[]) => (source.trim() === "" ? lines : ["", ...lines]);

/**
 * Adds `item` to the end of the list at `key` of a YAML file, as one line (`- { route: … }`), leaving the rest of the
 * file as it is, comments and all. A list that is missing is added at the end of the file. A list written on one line
 * (`[]`) has no line to add to, so the file is written again from the document.
 */
export function appendItem(source: string, key: string, item: unknown): string {
  const doc = parseDocument(source);
  const list = doc.get(key, true);
  if (isSeq(list) && list.flow !== true && list.items.length > 0 && list.range != null) {
    const indent = " ".repeat(column(source, list.range[0]));
    // The item's lines are indented under the key as the library writes a list: two columns, which the file's list lacks.
    const lines = render({ [key]: [item] }, undefined).slice(1);
    return insertAt(
      source,
      list.range[1],
      lines.map((line) => `${indent}${line.slice(2)}`),
    );
  }
  if (!doc.has(key)) return insertAt(source, source.length, section(source, render({ [key]: [item] })));
  const node = doc.createNode(item);
  if (isMap(node)) node.flow = true;
  if (isSeq(list)) list.add(node);
  else doc.set(key, doc.createNode([item]));
  return doc.toString({ lineWidth: 0 });
}

/**
 * Adds `key: value` to the map at `path` of a YAML file (the document itself for an empty path), written in a block
 * as the designs write one, leaving the rest of the file as it is. Maps on the way that are missing are added too. A
 * map written on one line (`{}`) has no line to add to, so the file is written again from the document.
 */
export function insertEntry(source: string, path: string[], key: string, value: unknown): string {
  if (source.trim() === "") return `${render(nest(path, key, value)).join("\n")}\n`;
  const doc = parseDocument(source);
  // The deepest map the path reaches: what is missing below it is added with the entry.
  let depth = path.length;
  let target = depth === 0 ? doc.contents : doc.getIn(path, true);
  while (!isMap(target) && depth > 0) {
    depth--;
    target = depth === 0 ? doc.contents : doc.getIn(path.slice(0, depth), true);
  }
  if (isMap(target) && target.flow !== true && target.range != null && target.items.length > 0) {
    const indent = " ".repeat(column(source, target.range[0]));
    const entry = nest(path.slice(depth), key, value);
    const lines = render(entry, depth > 0 ? path[depth - 1] : undefined).map((line) => `${indent}${line}`);
    return insertAt(source, target.range[1], depth === 0 ? section(source, lines) : lines);
  }
  doc.setIn([...path, key], doc.createNode(value));
  return doc.toString({ lineWidth: 0 });
}

/** `{ a: { b: { key: value } } }` for the path `a, b`. */
function nest(path: string[], key: string, value: unknown): unknown {
  return path.reduceRight<unknown>((inner, name) => ({ [name]: inner }), { [key]: value });
}

/**
 * Adds `key: value` to the item of the list at `listKey` that `match` picks (the first), written in a block, leaving
 * the rest of the file as it is. An item written on one line is written again as a block. Returns the source as it
 * was when no item is picked or the item has the key already.
 */
export function addToItem(
  source: string,
  listKey: string,
  match: (item: Record<string, unknown>) => boolean,
  key: string,
  value: unknown,
): string {
  const doc = parseDocument(source);
  const list = doc.get(listKey, true);
  if (!isSeq(list)) return source;
  for (const node of list.items) {
    if (!isMap(node) || node.range == null) continue;
    const plain: unknown = node.toJSON();
    if (typeof plain !== "object" || plain === null || !match({ ...plain })) continue;
    if (node.items.some((pair) => isScalar(pair.key) && pair.key.value === key)) return source;
    const indent = " ".repeat(column(source, node.range[0]));
    if (node.flow !== true) {
      const lines = render({ [key]: value }).map((line) => `${indent}${line}`);
      return insertAt(source, node.range[1], lines);
    }
    const [first = "", ...rest] = render({ ...plain, [key]: value });
    const block = [first, ...rest.map((line) => `${indent}${line}`)].join("\n");
    return `${source.slice(0, node.range[0])}${block}${source.slice(node.range[1])}`;
  }
  return source;
}
