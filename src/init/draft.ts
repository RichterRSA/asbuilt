import type { Design } from "../design/check.ts";
import { endpointId, suffixed } from "../design/ids.ts";
import { routeKey } from "../design/routes.ts";
import { type Connection, type Endpoint, ServiceFile, type SystemFile } from "../design/schema.ts";
import type { Coverage } from "../extract/extractor.ts";
import type { Fact, FactOf } from "../facts/fact.ts";
import { diff } from "../scan/diff.ts";
import { placement } from "../scan/place.ts";
import { buildScan } from "../scan/scan.ts";
import { appsOf } from "./apps.ts";
import { type Components, componentsFor } from "./components.ts";
import { draftContracts } from "./contracts.ts";
import { escapeGlob } from "./glob.ts";
import { serviceKind, viaOfExternal } from "./guess.ts";
import { idOf, serviceId, unique } from "./names.ts";
import { draftOutside } from "./outside.ts";

/** What `init` drafts a design from: the repository's extraction, and names to give what has none of its own. */
export type DraftInput = {
  files: readonly string[];
  facts: readonly Fact[];
  covers: readonly Coverage[];
  /** The repository's name: the design's `system`, and the id of a service over the whole repository. */
  name: string;
  /** The name an app at a root gives itself (its package.json's, its app.json's), by root. */
  appNames?: Readonly<Record<string, string>>;
};

export type Drafted = {
  design: Design;
  /** For people: what the code has that the design format can't hold, so the diff of the draft isn't 0. */
  skipped: string[];
};

/** A design that describes the code as it is: what `asbuilt diff` finds in the code, drawn as a design. */
export function draftDesign(input: DraftInput): Drafted {
  const { design, skipped } = draftItems(input);
  skipped.push(...drawConnections(design, input.files, input.facts, input.covers));
  return { design, skipped };
}

/** A draft's items without its connections, which `drawConnections` draws: its components are all still there. */
export function draftItems(input: DraftInput): Drafted {
  const skipped: string[] = [];
  const apps = appsOf(input.facts, input.covers);
  const system: SystemFile = {
    asbuilt: "0.1",
    system: idOf(input.name, "system"),
    services: {},
  };
  const taken = new Set<string>();
  const appOf: Record<string, (typeof apps)[number]> = {};
  for (const app of apps) {
    const { root, libraries } = app;
    const id = unique(serviceId(root, input.appNames?.[root] ?? input.name), taken);
    const under = input.facts.filter((fact) => [root, ...libraries].some((dir) => fact.at.file.startsWith(dir)));
    const kind = serviceKind(new Set(under.flatMap((fact) => (fact.by === undefined ? [] : [fact.by]))));
    system.services[id] = { kind, paths: [root, ...libraries].map((dir) => `${escapeGlob(dir)}**`) };
    appOf[id] = app;
  }

  // Which files carry facts, and which of a service's files are imported, decides its components.
  const bare: Design = { system, services: {} };
  const { place } = placement(bare);
  const relevant: Record<string, Set<string>> = {};
  for (const fact of input.facts) {
    const where = place(fact.at.file);
    if (where === undefined) continue;
    const files = relevant[where.service] ?? new Set<string>();
    relevant[where.service] = files;
    files.add(fact.at.file);
    if (fact.fact === "import" && place(fact.to)?.service === where.service) files.add(fact.to);
  }
  const components: Record<string, Components> = {};
  const design: Design = { system, services: {} };
  for (const [id, { root, libraries }] of Object.entries(appOf)) {
    components[id] = componentsFor(root, [...(relevant[id] ?? [])].sort(), libraries);
    design.services[id] = { components: components[id]?.components ?? {} };
  }
  const located = placement(design).place;

  const placed = input.facts.flatMap((fact) => {
    const where = located(fact.at.file);
    return where === undefined ? [] : [{ fact, service: where.service, component: where.component }];
  });
  for (const id of Object.keys(design.services)) {
    const endpoints = draftEndpoints(placed.filter((p) => p.service === id));
    const file = design.services[id] ?? {};
    const valid = endpoints.filter((endpoint) => {
      const checked = ServiceFile.safeParse({ endpoints: [endpoint] });
      if (!checked.success) skipped.push(`${id}: ${JSON.stringify(endpoint)} isn't a valid endpoint.`);
      return checked.success;
    });
    if (valid.length > 0) file.endpoints = valid;
    design.services[id] = file;
  }

  const outside = draftOutside(
    placed.map((p) => p.fact),
    Object.keys(system.services),
  );
  skipped.push(...outside.skipped);
  for (const [id, detect] of Object.entries(outside.services)) {
    const service = system.services[id];
    if (service !== undefined) service.detect = detect;
  }
  if (outside.externals !== undefined) system.externals = outside.externals;
  if (outside.datastores !== undefined) system.datastores = outside.datastores;
  return { design, skipped };
}

/**
 * Draws every connection the code shows into a drafted design, so the diff finds none undrawn, and drops the components
 * nothing is drawn in. Returns what the design still lacks or says wrongly: what the draft couldn't hold.
 */
export function drawConnections(
  design: Design,
  files: readonly string[],
  facts: readonly Fact[],
  covers: readonly Coverage[],
): string[] {
  const skipped: string[] = [];
  const { system } = design;
  const scan = buildScan(design, files, [...facts], [...covers]);
  const known = (ref: string) => resolves(design, ref);
  const drawn = (list: typeof scan.connections, via: boolean): Connection[] =>
    list
      .filter((connection) => known(connection.from) && known(connection.to))
      .map((connection) => {
        const made: Connection = { from: connection.from, to: connection.to };
        const how = via ? viaOf(design, connection.to) : undefined;
        if (how !== undefined) made.via = how;
        return made;
      });
  const connections = drawn(scan.connections, true).sort(byPair);
  if (connections.length > 0) system.connections = connections;
  skipped.push(...draftContracts(design, scan));
  for (const id of Object.keys(design.services)) {
    const inner = drawn(
      scan.inner.filter((connection) => connection.from.startsWith(`component:${id}/`)),
      false,
    ).sort(byPair);
    const file = design.services[id] ?? {};
    if (inner.length > 0) file.connections = inner;
    design.services[id] = file;
  }
  const usedComponents = new Set<string>();
  for (const [id, file] of Object.entries(design.services)) {
    for (const ep of file.endpoints ?? []) usedComponents.add(`component:${id}/${ep.component}`);
    for (const conn of file.connections ?? []) {
      if (conn.from.startsWith("component:")) usedComponents.add(conn.from);
      if (conn.to.startsWith("component:")) usedComponents.add(conn.to);
    }
  }
  for (const [id, file] of Object.entries(design.services)) {
    if (file.components === undefined) continue;
    for (const comp of Object.keys(file.components)) {
      if (!usedComponents.has(`component:${id}/${comp}`)) delete file.components[comp];
    }
  }
  for (const connection of [...scan.connections, ...scan.inner]) {
    if (!known(connection.from) || !known(connection.to)) skipped.push(`${connection.from} ${connection.to}`);
  }
  // What the design still lacks, or says wrongly, is what the draft couldn't hold.
  const rest = diff(design, buildScan(design, files, [...facts], [...covers]));
  for (const item of [...rest.items, ...rest.connections])
    if (item.state === "drift") skipped.push(`drift: ${item.ref}`);
  for (const problem of rest.problems) skipped.push(`problem: ${problem.message}`);
  return skipped;
}

const byPair = (a: Connection, b: Connection) => compare(`${a.from} ${a.to}`, `${b.from} ${b.to}`);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function resolves(design: Design, ref: string): boolean {
  const [kind = "", rest = ""] = [ref.slice(0, ref.indexOf(":")), ref.slice(ref.indexOf(":") + 1)];
  const [parent = "", child = ""] = [rest.slice(0, rest.indexOf("/")), rest.slice(rest.indexOf("/") + 1)];
  switch (kind) {
    case "service":
      return Object.hasOwn(design.system.services, rest);
    case "external":
      return Object.hasOwn(design.system.externals ?? {}, rest);
    case "datastore":
      return Object.hasOwn(design.system.datastores ?? {}, rest);
    case "component":
      return Object.hasOwn(design.services[parent]?.components ?? {}, child);
    case "collection":
      return Object.hasOwn(design.system.datastores?.[parent]?.collections ?? {}, child);
    default:
      return false;
  }
}

function viaOf(design: Design, to: string): Connection["via"] {
  const [kind = "", id = ""] = to.split(":");
  if (kind === "service") {
    const detect = design.system.services[id]?.detect;
    return detect === undefined ? "import" : viaOfExternal(detect);
  }
  if (kind === "datastore") return design.system.datastores?.[id]?.kind === "queue" ? "queue" : "driver";
  return viaOfExternal(design.system.externals?.[id]?.detect);
}

type Placed = { fact: Fact; service: string; component: string | undefined };
type EndpointFact = FactOf<"route" | "action" | "schedule" | "subscribe">;

const ORDER = ["route", "schedule", "topic", "action"] as const;

const isEndpointFact = (fact: Fact): fact is EndpointFact =>
  fact.fact === "route" || fact.fact === "action" || fact.fact === "schedule" || fact.fact === "subscribe";

/**
 * A service's endpoints, each in its file's component, in the forms the scan matches: a route as it is, a schedule or
 * topic by name (a topic with the source the code states), an action by name, or `file#name` where two files have the
 * name. An id of its own goes where two endpoints would have the same one.
 */
export function draftEndpoints(facts: readonly Placed[]): Endpoint[] {
  const found = facts.flatMap(({ fact, component }) =>
    isEndpointFact(fact) && component !== undefined ? [{ fact, component }] : [],
  );
  const actionFiles = new Map<string, Set<string>>();
  for (const { fact } of found) {
    if (fact.fact !== "action") continue;
    const files = actionFiles.get(fact.name) ?? new Set<string>();
    actionFiles.set(fact.name, files);
    files.add(fact.file);
  }
  const topicSources = new Map<string, boolean>();
  for (const { fact } of found) {
    if (fact.fact === "subscribe" && fact.source !== undefined) topicSources.set(fact.topic, true);
  }
  const made = new Map<string, Endpoint>();
  for (const { fact, component } of found) {
    let key: string;
    let endpoint: Endpoint;
    if (fact.fact === "route") {
      const route = `${fact.method} ${fact.path}`;
      key = `route ${component} ${routeKey(route)}`;
      endpoint = { route, component };
      if (fact.auth !== undefined) endpoint.auth = fact.auth;
    } else if (fact.fact === "schedule") {
      key = `schedule ${fact.name}`;
      endpoint = { schedule: fact.name, component };
      if (fact.cron !== undefined && fact.once !== true) endpoint.cron = fact.cron;
      if (fact.once !== undefined) endpoint.once = fact.once;
    } else if (fact.fact === "subscribe") {
      // A subscription that doesn't state its source matches the one that does, so it isn't another endpoint.
      if (fact.source === undefined && topicSources.has(fact.topic)) continue;
      key = `topic ${fact.topic} ${fact.source ?? ""}`;
      endpoint = { topic: fact.topic, component };
      if (fact.source !== undefined) endpoint.source = fact.source;
    } else {
      const several = (actionFiles.get(fact.name)?.size ?? 0) > 1;
      const action = several ? `${fact.file}#${fact.name}` : fact.name;
      key = `action ${action}`;
      endpoint = { action, component };
    }
    const existing = made.get(key);
    if (existing === undefined) made.set(key, endpoint);
    else if (existing.auth === undefined && endpoint.auth !== undefined) existing.auth = endpoint.auth;
  }
  return withIds(sortEndpoints([...made.values()]));
}

const triggerOf = (endpoint: Endpoint) => ORDER.find((trigger) => endpoint[trigger] !== undefined) ?? "route";

function sortEndpoints(endpoints: Endpoint[]): Endpoint[] {
  const key = (e: Endpoint) =>
    `${e.component}\u0000${ORDER.indexOf(triggerOf(e))}\u0000${e[triggerOf(e)] ?? ""}\u0000${e.source ?? ""}`;
  return endpoints.sort((a, b) => compare(key(a), key(b)));
}

/** Gives an endpoint an id of its own when another has the id its trigger makes. */
function withIds(endpoints: Endpoint[]): Endpoint[] {
  const taken = new Set<string>();
  const later: Endpoint[] = [];
  for (const endpoint of endpoints) {
    const id = endpointId(endpoint);
    if (taken.has(id)) later.push(endpoint);
    else taken.add(id);
  }
  for (const endpoint of later) {
    const base = endpointId(endpoint);
    const hint = endpoint.source === undefined ? endpoint.component : endpoint.source;
    const hinted = suffixed(base, hint);
    endpoint.id = unique(taken.has(hinted) ? base : hinted, taken);
  }
  return endpoints.map((endpoint) => (endpoint.id === undefined ? endpoint : withIdFirst(endpoint)));
}

/** An endpoint with its `id` written first, as the designs have it. */
function withIdFirst(endpoint: Endpoint): Endpoint {
  const { id, ...rest } = endpoint;
  return { id, ...rest };
}
