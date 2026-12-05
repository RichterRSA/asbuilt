import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Document, isMap, isScalar, isSeq, type YAMLMap } from "yaml";
import type { Design } from "../design/check.ts";

export const SCHEMA = "https://raw.githubusercontent.com/RichterRSA/asbuilt/main/schema";

/** Keys whose value is written on one line, with what is inside it. */
const FLOW_KEYS = new Set(["paths", "detect"]);
/** A connection with a contract is written in a block: its fields are nested too deep for one line. */
const hasContract = (node: YAMLMap): boolean =>
  node.items.some((pair) => isScalar(pair.key) && pair.key.value === "contract");

/** Keys whose items (a list's, or a map's values) are each written on one line. */
const FLOW_ITEMS = new Set(["endpoints", "connections", "components", "collections"]);

/**
 * Sets a value's maps and lists in the house style: see `FLOW_KEYS` and `FLOW_ITEMS`. `key` is the key the value is the
 * value of.
 */
export function style(node: unknown, key?: string): void {
  if (isMap(node)) {
    for (const pair of node.items) {
      if (key !== undefined && FLOW_ITEMS.has(key) && isMap(pair.value) && !hasContract(pair.value))
        pair.value.flow = true;
      style(pair.value, isScalar(pair.key) ? String(pair.key.value) : undefined);
    }
  } else if (isSeq(node) && key !== undefined) {
    if (FLOW_KEYS.has(key)) node.flow = true;
    else if (FLOW_ITEMS.has(key))
      for (const item of node.items) if (isMap(item) && !hasContract(item)) item.flow = true;
  }
}

/** A YAML document of a value, in the house style; sections of the top level are set apart by a blank line. */
export function document(value: unknown, firstSections: number): Document {
  const doc = new Document(value);
  style(doc.contents);
  if (isMap(doc.contents)) spaceSections(doc.contents, firstSections);
  return doc;
}

function spaceSections(map: YAMLMap, first: number): void {
  map.items.forEach((pair, index) => {
    if (index >= first && isScalar(pair.key)) pair.key.spaceBefore = true;
  });
}

/**
 * A document as text. The library pads the brackets of a one-line list as it does a map's braces; the designs write
 * `[a, b]` and `[{ host: x }]`, so a line that is a flow map or list loses that padding, outside its quotes.
 */
export function text(doc: Document): string {
  return doc
    .toString({ lineWidth: 0 })
    .split("\n")
    .map((line) => (/^\s*(?:- \{|[\w-]+: [{[])/.test(line) ? tighten(line) : line))
    .join("\n");
}

function tighten(line: string): string {
  let result = "";
  let quote: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const char = line.charAt(i);
    if (quote !== undefined) {
      if (char === "\\" && quote === '"') result += char + line.charAt(++i);
      else {
        result += char;
        if (char === quote) quote = undefined;
      }
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    if (char === "[" && line.charAt(i + 1) === " ") {
      result += char;
      i++;
    } else if (char === "]" && result.endsWith(" ")) result = `${result.slice(0, -1)}${char}`;
    else result += char;
  }
  return result;
}

/** `system.yaml` as text. */
export function systemYaml(design: Design): string {
  return `# yaml-language-server: $schema=${SCHEMA}/system.schema.json\n${text(document(design.system, 2))}`;
}

/** A service's file as text. */
export function serviceYaml(file: Design["services"][string]): string {
  return `# yaml-language-server: $schema=${SCHEMA}/service.schema.json\n${text(document(file, 1))}`;
}

/** Writes a design into a folder: `system.yaml`, and `services/<id>.yaml` for each service. */
export async function writeDesign(dir: string, design: Design): Promise<string[]> {
  const written: string[] = [];
  await mkdir(join(dir, "services"), { recursive: true });
  await writeFile(join(dir, "system.yaml"), systemYaml(design));
  written.push("system.yaml");
  for (const [id, file] of Object.entries(design.services)) {
    const name = `services/${id}.yaml`;
    await writeFile(join(dir, name), serviceYaml(file));
    written.push(name);
  }
  return written;
}
