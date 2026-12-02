import { isPattern } from "../design/routes.ts";
import type { Diff, DiffItem, FoundEndpoint } from "./diff.ts";
import type { Trigger } from "./scan.ts";

/**
 * An endpoint the design names that left the code (`from`, in both before) and one the code has that the design
 * doesn't (`to`, drift now) which look like the same endpoint under a new trigger: its handler, or for handlers
 * with no name, the one file where they are the only such pair.
 */
export type Rename = {
  /** The designed endpoint's reference; its id is the one to keep. */
  from: string;
  /** The drift endpoint's reference. */
  to: string;
  service: string;
  trigger: Trigger;
  /** The trigger as the code has it now: what the design entry takes. */
  value: string;
  /** What matched them. */
  by: { handler: string } | { file: string };
};

type Side = { ref: string; service: string; endpoint: FoundEndpoint; files: Set<string> };

/** The likely renames between the diff before a change and the diff after it (see spec/scan.md). */
export function likelyRenames(before: Diff, after: Diff): Rename[] {
  const was = new Map(before.items.map((item) => [item.ref, item]));
  const gone: Side[] = [];
  const added: Side[] = [];
  for (const item of after.items) {
    const old = was.get(item.ref);
    if (item.state === "planned" && old?.state === "both") {
      const side = sideOf(old);
      if (side !== undefined && !isPattern(side.endpoint.value)) gone.push(side);
    } else if (item.state === "drift" && old?.state !== "drift") {
      const side = sideOf(item);
      if (side !== undefined) added.push(side);
    }
  }

  const renames: Rename[] = [];
  const paired = new Set<string>();
  const pair = (from: Side, to: Side, by: Rename["by"]) => {
    paired.add(from.ref).add(to.ref);
    renames.push({
      from: from.ref,
      to: to.ref,
      service: to.service,
      trigger: to.endpoint.trigger,
      value: to.endpoint.value,
      by,
    });
  };
  const alike = (a: Side, b: Side) => a.service === b.service && a.endpoint.trigger === b.endpoint.trigger;
  const open = (sides: Side[], test: (side: Side) => boolean) => sides.filter((s) => !paired.has(s.ref) && test(s));

  for (const from of gone) {
    for (const handler of from.endpoint.handlers ?? []) {
      if (paired.has(from.ref)) break;
      const named = (side: Side) => alike(side, from) && (side.endpoint.handlers ?? []).includes(handler);
      const froms = open(gone, named);
      const tos = open(added, named);
      if (froms.length === 1 && tos.length === 1 && tos[0] !== undefined) pair(from, tos[0], { handler });
    }
  }
  const unnamed = (side: Side) => side.endpoint.handlers === undefined;
  for (const from of gone) {
    if (!unnamed(from)) continue;
    for (const file of [...from.files].sort()) {
      if (paired.has(from.ref)) break;
      const here = (side: Side) => alike(side, from) && unnamed(side) && side.files.has(file);
      const froms = open(gone, here);
      const tos = open(added, here);
      if (froms.length === 1 && tos.length === 1 && tos[0] !== undefined) pair(from, tos[0], { file });
    }
  }
  return renames.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
}

function sideOf(item: DiffItem): Side | undefined {
  const match = /^endpoint:([^/]+)\//.exec(item.ref);
  if (match?.[1] === undefined || item.endpoint === undefined) return undefined;
  const files = new Set((item.evidence ?? []).map((evidence) => evidence.file));
  return { ref: item.ref, service: match[1], endpoint: item.endpoint, files };
}
