import type { Design } from "../design/check.ts";
import { endpointId, suffixed } from "../design/ids.ts";
import { isPattern, routeKey, routeMatches, specificity } from "../design/routes.ts";
import type { Detect, Endpoint, SOURCES } from "../design/schema.ts";
import type { Coverage, Store } from "../extract/extractor.ts";
import type { DataOp, Fact, FactKind, FactOf } from "../facts/fact.ts";
import { analyzeBlindSpots, type ServiceBlind } from "./blind.ts";
import { pathOf, targetsOf } from "./detect.ts";
import { type Place, placement } from "./place.ts";
import { covered, repoSplitter } from "./repos.ts";

/** Where a fact was seen, so a viewer can open the line. */
export type Evidence = { file: string; line: number; by: string };

export type Trigger = "route" | "schedule" | "topic" | "action";

/** What the code says of an endpoint that the design can say too: its auth, or whether a schedule runs once. */
export type Stated = { field: "auth" | "once"; value: string; at: Evidence };

/** A shape (see spec/facts.md#shapes) and the evidence of the fact that gave it. */
export type Shaped = { shape: Record<string, unknown>; at: Evidence };

/** An outbound HTTP call that has a shape: what it sends, or what it uses of the answer. */
export type ScanCall = {
  /** The service the call is made from. */
  from: string;
  /** What it reaches, as references. */
  to: string[];
  method?: string;
  /** The part of its URL after the host. */
  path: string;
  sent?: Record<string, unknown>;
  read?: Record<string, unknown>;
  at: Evidence;
};

export type ScanEndpoint = {
  trigger: Trigger;
  /** The trigger as the design writes it, or as the code has it when the design has no such endpoint. */
  value: string;
  component?: string;
  /** For a pattern: the triggers in the code it covers. */
  covers?: string[];
  /** The names of the functions that handle it, where the code names them: what a likely rename is matched by. */
  handlers?: string[];
  /** For a topic: what delivers its messages, where the code says. */
  source?: (typeof SOURCES)[number];
  /** Each value the code states for a field, at the first place it does. */
  stated?: Stated[];
  /** For a route: the shapes of the body it reads and answers with, and the version the code states for it. */
  request?: Shaped;
  response?: Shaped;
  version?: { value: string; at: Evidence };
  /** Files placed in another component than the endpoint's, with the component they are in. */
  misplaced?: { value: string; file: string; line: number; component: string }[];
  evidence: Evidence[];
};

export type ScanService = {
  files: number;
  components: Record<string, { files: number }>;
  endpoints: Record<string, ScanEndpoint>;
  /** Kinds of fact some extractor looked for in this service's files. */
  checked: FactKind[];
  /** Blind-spot diagnostics when coverage is low, languages are unread, or calls/imports couldn't be read. */
  blind?: ServiceBlind;
};

export type ScanDatastore = {
  collections: Record<string, { ops: DataOp[]; evidence: Evidence[] }>;
  evidence: Evidence[];
};

export type ScanConnection = { from: string; to: string; evidence: Evidence[]; calls?: string[] };

/** What the code does, in the design's terms (see spec/scan.md). */
export type Scan = {
  asbuilt: "0.1";
  commit?: string;
  services: Record<string, ScanService>;
  datastores: Record<string, ScanDatastore>;
  /** Externals the code reaches, by id; a provisional `~host:…` one for a host no external's detect hints name. */
  externals: Record<string, { evidence: Evidence[] }>;
  connections: ScanConnection[];
  /** Inner connections: from a component to a collection or another item. */
  inner: ScanConnection[];
  covers: Coverage[];
  conflicts: { file: string; services: string[] }[];
  /** The outbound calls that have a shape, for the contracts (see spec/scan.md). */
  calls?: ScanCall[];
  summary: { files: number; facts: number; outside: number };
  /** Repos of the design this scan didn't read, having no checkout of them: their services are unchecked. */
  absent?: string[];
  /** For people: what an extractor reported that this version couldn't use. */
  warnings?: string[];
};

/** Builds a scan from the facts of a repository's files, placed and named by the design. */
export function buildScan(
  design: Design,
  files: readonly string[],
  facts: Fact[],
  covers: Coverage[],
  lines?: Readonly<Record<string, number>>,
): Scan {
  const { place, conflicts } = placement(design);
  const split = repoSplitter(design);
  const services: Record<string, ScanService> = {};
  for (const id of Object.keys(design.system.services)) {
    services[id] = { files: 0, components: {}, endpoints: {}, checked: [] };
  }
  for (const file of files) {
    const where = place(file);
    const service = where === undefined ? undefined : services[where.service];
    if (where === undefined || service === undefined) continue;
    service.files++;
    if (where.component !== undefined) {
      const component = service.components[where.component] ?? { files: 0 };
      component.files++;
      service.components[where.component] = component;
    }
    for (const cover of covers) {
      if (covered(split, cover, file) && !service.checked.includes(cover.kind)) service.checked.push(cover.kind);
    }
  }

  const scan: Scan = {
    asbuilt: "0.1",
    services,
    datastores: {},
    externals: {},
    connections: [],
    inner: [],
    covers,
    conflicts: [...conflicts].map(([file, owners]) => ({ file, services: owners })),
    summary: { files: files.length, facts: facts.length, outside: 0 },
  };
  const connect = connector();
  for (const fact of facts) {
    const where = place(fact.at.file);
    if (where === undefined) {
      scan.summary.outside++;
      continue;
    }
    const evidence: Evidence = { file: fact.at.file, line: fact.at.line, by: fact.by ?? "" };
    // A datastore's collection the code reads, writes or deletes from, and the connections to it.
    const use = (store: string, name: string, op: DataOp | undefined) => {
      const datastore = scan.datastores[store] ?? { collections: {}, evidence: [] };
      scan.datastores[store] = datastore;
      datastore.evidence.push(evidence);
      const collection = datastore.collections[name] ?? { ops: [], evidence: [] };
      datastore.collections[name] = collection;
      if (op !== undefined && !collection.ops.includes(op)) collection.ops.push(op);
      collection.evidence.push(evidence);
      connect(scan.connections, `service:${where.service}`, `datastore:${store}`, evidence);
      if (where.component !== undefined) {
        connect(scan.inner, `component:${where.service}/${where.component}`, `collection:${store}/${name}`, evidence);
      }
    };
    if (fact.fact === "route" || fact.fact === "action" || fact.fact === "schedule" || fact.fact === "subscribe") {
      addEndpoint(design, scan, where, fact, evidence);
    }
    if (fact.fact === "data") {
      use(datastoreFor(design, fact.store), fact.collection, fact.op);
    } else if (fact.fact === "publish" || fact.fact === "subscribe") {
      for (const store of queuesFor(design, fact)) use(store, fact.topic, fact.fact === "publish" ? "write" : "read");
    } else if (fact.fact === "package" || fact.fact === "http" || fact.fact === "env") {
      const call = fact.fact === "http" ? formatHttpCall(fact) : undefined;
      const targets = targetsOf(design, fact, where.service);
      if (fact.fact === "http" && (fact.sent !== undefined || fact.read !== undefined)) {
        scan.calls = [...(scan.calls ?? []), callOf(fact, where.service, targets, evidence)];
      }
      for (const target of targets) {
        if (target.startsWith("external:")) {
          const id = target.slice("external:".length);
          const external = scan.externals[id] ?? { evidence: [] };
          scan.externals[id] = external;
          external.evidence.push(evidence);
        }
        connect(scan.connections, `service:${where.service}`, target, evidence, call);
        // An environment variable is read where the configuration is, not where it is used.
        if (where.component !== undefined && fact.fact !== "env") {
          connect(scan.inner, `component:${where.service}/${where.component}`, target, evidence, call);
        }
      }
    } else if (fact.fact === "import") {
      const to = place(fact.to);
      if (to === undefined) continue;
      if (to.service !== where.service) {
        connect(scan.connections, `service:${where.service}`, `service:${to.service}`, evidence);
      } else if (where.component !== undefined && to.component !== undefined && to.component !== where.component) {
        const from = `component:${where.service}/${where.component}`;
        connect(scan.inner, from, `component:${to.service}/${to.component}`, evidence);
      }
    }
  }
  const blindByService = analyzeBlindSpots(design, files, facts, covers, lines, place, split);
  for (const [id, blind] of Object.entries(blindByService)) {
    const svc = scan.services[id];
    if (svc !== undefined) svc.blind = blind;
  }
  return scan;
}

/** Adds evidence (and an optional HTTP call) to the connection `from` → `to` of a list. */
function connector() {
  const indexes = new Map<ScanConnection[], Map<string, ScanConnection>>();
  return (list: ScanConnection[], from: string, to: string, evidence: Evidence, call?: string) => {
    const index = indexes.get(list) ?? new Map<string, ScanConnection>();
    indexes.set(list, index);
    let connection = index.get(`${from} ${to}`);
    if (connection === undefined) {
      connection = { from, to, evidence: [] };
      index.set(`${from} ${to}`, connection);
      list.push(connection);
    }
    connection.evidence.push(evidence);
    if (call !== undefined) {
      const calls = connection.calls ?? [];
      if (!calls.includes(call)) calls.push(call);
      connection.calls = calls;
    }
  };
}

function callOf(fact: FactOf<"http">, from: string, to: string[], at: Evidence): ScanCall {
  const path = "literal" in fact.url ? pathOf(fact.url.literal) : (fact.url.path ?? "");
  const call: ScanCall = { from, to, path, at };
  if (fact.method !== undefined) call.method = fact.method;
  if (fact.sent !== undefined) call.sent = fact.sent;
  if (fact.read !== undefined) call.read = fact.read;
  return call;
}

function formatHttpCall(fact: FactOf<"http">): string {
  const url = "literal" in fact.url ? fact.url.literal : (fact.url.path ?? `$${fact.url.env}`);
  return fact.method !== undefined ? `${fact.method} ${url}` : url;
}

/**
 * The datastores a message is sent to or taken from: the one the design says its client belongs to; otherwise each
 * queue datastore that lists the topic among its collections, for a source that is a queue of some kind; otherwise,
 * when the fact names a client, a provisional one for it. A topic nothing names, from no client, reaches nothing, as a
 * package nothing names does.
 */
export function queuesFor(design: Design, fact: FactOf<"publish" | "subscribe">): string[] {
  const store = fact.store;
  const designed = Object.entries(design.system.datastores ?? {});
  const owner = store === undefined ? undefined : designed.find(([, datastore]) => detects(datastore.detect, store));
  if (owner !== undefined) return [owner[0]];
  const queued = fact.fact === "publish" || fact.source === undefined || QUEUE_SOURCES.includes(fact.source);
  const listing = designed
    .filter(([, datastore]) => datastore.kind === "queue" && Object.hasOwn(datastore.collections ?? {}, fact.topic))
    .map(([id]) => id);
  if (queued && listing.length > 0) return listing;
  return store === undefined ? [] : [datastoreFor(design, store)];
}

const QUEUE_SOURCES: readonly string[] = ["queue", "pubsub", "stream"];

/** The datastore a client belongs to, by the design's detect hints, or a provisional `~` id. */
export function datastoreFor(design: Design, store: Store): string {
  for (const [id, datastore] of Object.entries(design.system.datastores ?? {})) {
    if (detects(datastore.detect, store)) return id;
  }
  return "package" in store ? `~pkg:${store.package.replace(/^pkg:/, "")}` : `~env:${store.env}`;
}

export function detects(detect: Detect | undefined, store: Store): boolean {
  return (detect ?? []).some((hint) =>
    "package" in store ? "package" in hint && hint.package === store.package : "env" in hint && hint.env === store.env,
  );
}

type EndpointFact = FactOf<"route" | "action" | "schedule" | "subscribe">;

function addEndpoint(design: Design, scan: Scan, where: Place, fact: EndpointFact, evidence: Evidence): void {
  const service = scan.services[where.service];
  if (service === undefined) return;
  const designed = design.services[where.service]?.endpoints ?? [];
  const found = triggerOf(fact);
  const match = matchEndpoint(designed, fact, where.component);
  let id: string;
  let entry: ScanEndpoint | undefined;
  if (match !== undefined) {
    id = endpointId(match);
    entry = service.endpoints[id];
    if (entry === undefined) {
      const [trigger, value] = designTrigger(match);
      entry = { trigger, value, component: match.component, evidence: [] };
      service.endpoints[id] = entry;
    }
    if (entry.value !== found.value) entry.covers = [...new Set([...(entry.covers ?? []), found.value])].sort();
    if (where.component !== undefined && where.component !== match.component) {
      const at = { file: fact.at.file, line: fact.at.line };
      entry.misplaced = [...(entry.misplaced ?? []), { value: found.value, ...at, component: where.component }];
    }
  } else {
    const made: Endpoint = { [found.trigger]: found.value, component: where.component ?? "" };
    id = freeId(designed, service, endpointId(made), found.value);
    entry = service.endpoints[id];
    if (entry === undefined) {
      entry = { ...found, evidence: [] };
      if (where.component !== undefined) entry.component = where.component;
      service.endpoints[id] = entry;
    }
  }
  entry.evidence.push(evidence);
  const handler = fact.fact === "action" ? undefined : fact.handler;
  if (handler !== undefined) entry.handlers = [...new Set([...(entry.handlers ?? []), handler])].sort();
  if (fact.fact === "subscribe" && fact.source !== undefined) entry.source = fact.source;
  if (fact.fact === "route" && fact.auth !== undefined) state(entry, "auth", fact.auth, evidence);
  if (fact.fact === "route") {
    if (fact.request !== undefined && entry.request === undefined)
      entry.request = { shape: fact.request, at: evidence };
    if (fact.response !== undefined && entry.response === undefined) {
      entry.response = { shape: fact.response, at: evidence };
    }
    if (fact.version !== undefined && entry.version === undefined)
      entry.version = { value: fact.version, at: evidence };
  }
  if (fact.fact === "schedule" && fact.once !== undefined) state(entry, "once", String(fact.once), evidence);
}

function state(entry: ScanEndpoint, field: Stated["field"], value: string, at: Evidence): void {
  const stated = entry.stated ?? [];
  if (!stated.some((s) => s.field === field && s.value === value)) stated.push({ field, value, at });
  entry.stated = stated;
}

function triggerOf(fact: EndpointFact): { trigger: Trigger; value: string } {
  switch (fact.fact) {
    case "route":
      return { trigger: "route", value: `${fact.method} ${fact.path}` };
    case "action":
      return { trigger: "action", value: fact.name };
    case "schedule":
      return { trigger: "schedule", value: fact.name };
    case "subscribe":
      return { trigger: "topic", value: fact.topic };
  }
}

function designTrigger(endpoint: Endpoint): [Trigger, string] {
  if (endpoint.route !== undefined) return ["route", endpoint.route];
  if (endpoint.action !== undefined) return ["action", endpoint.action];
  if (endpoint.schedule !== undefined) return ["schedule", endpoint.schedule];
  return ["topic", endpoint.topic ?? ""];
}

/**
 * The designed endpoint a fact belongs to. A route goes to the endpoint naming it exactly (the one of its own
 * component, when two components have it), else to the most specific
 * pattern covering it, among the patterns of the component its file is in; an action to `file#name`, else to its
 * name; schedules by name; topics by name and source.
 */
export function matchEndpoint(endpoints: Endpoint[], fact: EndpointFact, component?: string): Endpoint | undefined {
  if (fact.fact === "route") {
    const route = `${fact.method} ${fact.path}`;
    const exacts = endpoints.filter(
      (e) => e.route !== undefined && !isPattern(e.route) && routeKey(e.route) === routeKey(route),
    );
    const exact = exacts.find((e) => e.component === component) ?? exacts[0];
    if (exact !== undefined) return exact;
    let best: Endpoint | undefined;
    for (const endpoint of endpoints) {
      if (endpoint.route === undefined || !routeMatches(endpoint.route, route)) continue;
      if (component !== undefined && endpoint.component !== component) continue;
      if (best?.route === undefined || compare(specificity(endpoint.route), specificity(best.route)) > 0)
        best = endpoint;
    }
    return best;
  }
  if (fact.fact === "action") {
    return (
      endpoints.find((e) => e.action === `${fact.file}#${fact.name}`) ?? endpoints.find((e) => e.action === fact.name)
    );
  }
  if (fact.fact === "schedule") return endpoints.find((e) => e.schedule === fact.name);
  // A source stated on both sides is part of the match: a queue and a blob container may share a name.
  return endpoints.find(
    (e) => e.topic === fact.topic && (e.source === undefined || fact.source === undefined || e.source === fact.source),
  );
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** A made id for an endpoint the design lacks, unless a designed endpoint or another trigger already has it. */
function freeId(designed: Endpoint[], service: ScanService, id: string, value: string): string {
  const taken = new Set(designed.map(endpointId));
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? id : suffixed(id, String(n));
    if (taken.has(candidate)) continue;
    const existing = service.endpoints[candidate];
    if (existing === undefined || existing.value === value) return candidate;
  }
}
