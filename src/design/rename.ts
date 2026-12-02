import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isMap, isScalar, isSeq, parse, parseDocument } from "yaml";
import type { Rename } from "../scan/renames.ts";
import { endpointId } from "./ids.ts";
import { ServiceFile } from "./schema.ts";

export type Accepted = { written: Rename[]; skipped: { rename: Rename; reason: string }[] };

/**
 * Writes likely renames into a design folder: each endpoint entry takes its new trigger and keeps its id, written
 * into the entry when the trigger made it (see spec/design.md, "Keeping an id across a rename"). Only those words of
 * a file change; its comments and layout stay as they were.
 */
export async function acceptRenames(dir: string, renames: readonly Rename[]): Promise<Accepted> {
  const accepted: Accepted = { written: [], skipped: [] };
  const services = [...new Set(renames.map((rename) => rename.service))].sort();
  for (const service of services) {
    const mine = renames.filter((rename) => rename.service === service);
    const file = await serviceFile(dir, service);
    if (file === undefined) {
      for (const rename of mine) accepted.skipped.push({ rename, reason: `No services/${service}.yaml.` });
      continue;
    }
    const doc = parseDocument(file.text);
    const parsed = ServiceFile.safeParse(doc.toJS());
    const list = doc.get("endpoints", true);
    if (doc.errors.length > 0 || !parsed.success || !isSeq(list)) {
      for (const rename of mine) accepted.skipped.push({ rename, reason: `${file.name} doesn't load.` });
      continue;
    }
    const endpoints = parsed.data.endpoints ?? [];
    const edits: { at: number; end: number; text: string }[] = [];
    for (const rename of mine) {
      const id = rename.from.slice(rename.from.indexOf("/") + 1);
      const index = endpoints.findIndex((endpoint) => endpointId(endpoint) === id);
      const entry = list.items[index];
      const endpoint = endpoints[index];
      if (endpoint === undefined || !isMap(entry)) {
        accepted.skipped.push({ rename, reason: `No endpoint ${id} in ${file.name}.` });
        continue;
      }
      const value = entry.get(rename.trigger, true);
      const first = entry.items[0]?.key;
      if (!isScalar(value) || value.range == null || !isScalar(first) || first.range == null) {
        accepted.skipped.push({ rename, reason: `The endpoint ${id} in ${file.name} has no ${rename.trigger}.` });
        continue;
      }
      edits.push({ at: value.range[0], end: value.range[1], text: scalar(rename.value) });
      if (endpoint.id === undefined) {
        const at = first.range[0];
        const indent = " ".repeat(at - (file.text.lastIndexOf("\n", at - 1) + 1));
        edits.push({ at, end: at, text: entry.flow === true ? `id: ${id}, ` : `id: ${id}\n${indent}` });
      }
      accepted.written.push(rename);
    }
    if (edits.length === 0) continue;
    let text = file.text;
    for (const edit of edits.sort((a, b) => b.at - a.at))
      text = text.slice(0, edit.at) + edit.text + text.slice(edit.end);
    await writeFile(file.path, text);
  }
  return accepted;
}

/** A string as YAML: plain where a flow map reads it back unchanged (so a block map does too), else quoted. */
function scalar(value: string): string {
  try {
    const read: unknown = parse(`{ k: ${value} }`);
    if (typeof read === "object" && read !== null && "k" in read && read.k === value) return value;
  } catch {
    // Not plain YAML: quoted below.
  }
  return JSON.stringify(value);
}

async function serviceFile(dir: string, service: string) {
  for (const name of [`services/${service}.yaml`, `services/${service}.yml`]) {
    const path = join(dir, name);
    try {
      return { name, path, text: await readFile(path, "utf8") };
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  }
  return undefined;
}
