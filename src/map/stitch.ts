import { callEndsInRoute } from "../design/routes.ts";
import type { FactOf } from "../facts/fact.ts";
import type { MapFlow } from "./flows.ts";
import { resolveSettingName } from "./settings.ts";
import type { MapFlowStep, StepDataEntry, StepExtEntry } from "./trace-steps.ts";
import type { ReachableSpan } from "./trace-symbols.ts";

/** Builds a step entry from an `http` fact and its resolved target (`service:...` or `external:...`). */
export function httpEntry(fact: FactOf<"http">, target: string): StepExtEntry {
  const entry: StepExtEntry = { target, line: fact.at.line };
  if (fact.method !== undefined) entry.method = fact.method;
  if ("literal" in fact.url) {
    entry.urlPath = pathnameOf(fact.url.literal);
  } else {
    if (fact.url.path !== undefined && fact.url.path !== "") {
      entry.urlPath = fact.url.path.startsWith("/") ? fact.url.path : `/${fact.url.path}`;
    } else {
      entry.dynamic = true;
    }
  }
  return entry;
}

/**
 * Stitches outbound HTTP entries whose URL path matches a scanned route flow in the target service (or any service
 * when the target is an external/host) by setting `flowTarget` to the matched route's `value`.
 */
export function stitchExternals(
  externalsByFile: ReadonlyMap<string, StepExtEntry[]>,
  flows: readonly MapFlow[],
  settings?: ReadonlyMap<string, string>,
): void {
  const routesByService = new Map<string, MapFlow[]>();
  for (const flow of flows) {
    if (flow.trigger !== "route") continue;
    const list = routesByService.get(flow.service) ?? [];
    list.push(flow);
    routesByService.set(flow.service, list);
  }
  for (const list of routesByService.values()) {
    list.sort((a, b) => a.value.localeCompare(b.value));
  }
  const allServices = [...routesByService.keys()].sort();
  const queueFlows = flows
    .filter((f) => f.trigger === "topic" && f.source !== "event")
    .sort((a, b) => a.value.localeCompare(b.value));

  for (const entries of externalsByFile.values()) {
    for (const entry of entries) {
      if (entry.topic !== undefined) {
        const clean = resolveSettingName(entry.topic, settings).toLowerCase();
        const qMatch = queueFlows.find(
          (f) => f.value === entry.topic || resolveSettingName(f.value, settings).toLowerCase() === clean,
        );
        if (qMatch !== undefined) {
          entry.flowTarget = qMatch.value;
          entry.target = `service:${qMatch.service}`;
          entry.dynamic = false;
        }
        continue;
      }
      if (entry.urlPath === undefined) continue;
      const candidates = entry.target.startsWith("service:") ? [entry.target.slice("service:".length)] : allServices;
      const matched = findMatchingRoute(candidates, routesByService, entry.method, entry.urlPath);
      if (matched !== undefined) {
        entry.flowTarget = matched.value;
        entry.dynamic = false;
      }
    }
  }
}

function findMatchingRoute(
  services: readonly string[],
  routesByService: ReadonlyMap<string, readonly MapFlow[]>,
  method: string | undefined,
  urlPath: string,
): MapFlow | undefined {
  for (const svc of services) {
    for (const flow of routesByService.get(svc) ?? []) {
      if (callEndsInRoute(flow.value, method, urlPath)) return flow;
    }
  }
  return undefined;
}

function pathnameOf(url: string): string {
  const stripped = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(url)
    ? url.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*/, "")
    : url;
  const path = stripped.split(/[?#]/, 1)[0] ?? "";
  return path === "" ? "/" : path.startsWith("/") ? path : `/${path}`;
}

export function synthesizeApiPageSteps(flows: readonly MapFlow[]): void {
  for (const flow of flows) {
    if ((flow.steps === undefined || flow.steps.length === 0) && flow.trigger === "route" && flow.tables.length > 0) {
      const tbl = flow.tables[0];
      if (tbl === undefined) continue;
      const hasWrite = tbl.ops.includes("write") || tbl.ops.includes("delete");
      flow.steps = [
        {
          kind: "db",
          op: hasWrite ? "write" : "read",
          label: `Data API over ${tbl.table} (${tbl.ops.join("/")})`,
          target: tbl.table,
          ...(tbl.store !== undefined ? { store: tbl.store } : {}),
          file: flow.file,
          line: flow.line,
        },
      ];
    }
  }
}

export function domainOf(
  trigger: string,
  value: string,
  file: string,
  knownDomains?: ReadonlySet<string>,
  source?: string,
): string {
  if (trigger === "route") {
    const path = value.includes(" ") ? value.slice(value.indexOf(" ") + 1) : value;
    const segs = path.split("/").filter(Boolean);
    if (segs[0] === "api") {
      if ((segs[1] === "admin" || segs[1] === "internal") && segs[2] !== undefined) {
        return `${segs[1]}/${segs[2]}`;
      }
      return segs.length <= 2 ? "api" : (segs[1] ?? "api");
    }
    const first = segs[0];
    if (first !== undefined && knownDomains?.has(first) === true) return first;
    return "pages";
  }
  if (trigger === "topic") return source === "event" ? "events" : "queues";
  if (trigger === "schedule") return "jobs";
  const parts = file.split("/");
  const srcIdx = parts.indexOf("src");
  const base = srcIdx >= 0 ? parts.slice(srcIdx + 1) : parts;
  if ((base[0] === "lib" || base[0] === "app") && base[1] !== undefined && !base[1].includes(".")) {
    return base[1];
  }
  return "actions";
}

export function fallbackSpans(
  start: string,
  line: number,
  endLine: number | undefined,
  importsByFile: ReadonlyMap<string, ReadonlySet<string>>,
  maxDepth = 4,
): ReachableSpan[] {
  const spans: ReachableSpan[] = [
    { file: start, startLine: endLine !== undefined ? line : 1, endLine: endLine ?? 1_000_000 },
  ];
  const seen = new Set<string>([start]);
  const queue: { file: string; depth: number }[] = [{ file: start, depth: 0 }];
  let head = 0;

  while (head < queue.length && spans.length < 40) {
    const item = queue[head++];
    if (item === undefined || item.depth >= maxDepth) continue;
    for (const next of importsByFile.get(item.file) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      spans.push({ file: next, startLine: 1, endLine: 1_000_000 });
      queue.push({ file: next, depth: item.depth + 1 });
      if (spans.length >= 40) break;
    }
  }
  return spans;
}

function shortFields(fields: readonly string[]): string {
  return fields.length <= 3 ? fields.join(", ") : `${fields.slice(0, 3).join(", ")}, …`;
}

const DB_VERB_LABELS: Record<string, string> = {
  insert: "Insert",
  upsert: "Upsert",
  update: "Update",
  rename: "Rename",
  upload: "Upload",
  delete: "Delete",
};

export function formatDbStep(d: StepDataEntry, file: string, settings?: ReadonlyMap<string, string>): MapFlowStep {
  const tableName = resolveSettingName(d.table, settings);
  const explicitVerb = d.verb !== undefined ? DB_VERB_LABELS[d.verb] : undefined;
  let label: string;
  if (d.op === "delete") {
    const v = explicitVerb ?? "Delete";
    label =
      d.filter !== undefined && d.filter.length > 0
        ? `${v} ${tableName} by ${shortFields(d.filter)}`
        : `${v} ${tableName}`;
  } else if (d.op === "read") {
    label =
      d.filter !== undefined && d.filter.length > 0
        ? `Read ${tableName} by ${shortFields(d.filter)}`
        : `Read ${tableName}`;
  } else {
    const hasFields = (d.write !== undefined && d.write.length > 0) || (d.filter !== undefined && d.filter.length > 0);
    const v = explicitVerb ?? (hasFields ? "Update" : "Write");
    if (d.write !== undefined && d.write.length > 0) label = `${v} ${tableName} (${shortFields(d.write)})`;
    else if (d.filter !== undefined && d.filter.length > 0) label = `${v} ${tableName} by ${shortFields(d.filter)}`;
    else label = `${v} ${tableName}`;
  }
  const parts: string[] = [];
  if (d.write !== undefined && d.write.length > 0) parts.push(`sets: ${d.write.join(", ")}`);
  if (d.read !== undefined && d.read.length > 0) parts.push(`reads: ${d.read.join(", ")}`);
  if (d.filter !== undefined && d.filter.length > 0) parts.push(`by: ${d.filter.join(", ")}`);
  const step: MapFlowStep = { kind: "db", label, op: d.op, target: d.table, file, line: d.line };
  if (d.store !== undefined) step.store = d.store;
  if (parts.length > 0) step.detail = parts.join(" · ");
  return step;
}
