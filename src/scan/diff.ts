import type { Design } from "../design/check.ts";
import { endpointId } from "../design/ids.ts";
import type { Connection, Endpoint } from "../design/schema.ts";
import type { FactKind } from "../facts/fact.ts";
import { type ContractMismatch, compareContracts } from "./contracts.ts";
import { detectKinds } from "./detect.ts";
import { detects, type Evidence, type Scan, type ScanConnection, type ScanEndpoint, type Trigger } from "./scan.ts";

/**
 * Every item's state: in both, planned (design only), drift (code only), unchecked when no extractor looked for that
 * kind of item where it would be, or outside when nothing in the code could ever show it: a caller from outside the
 * system, and its connections in.
 */
export type State = "both" | "planned" | "drift" | "unchecked" | "outside";

export type DiffItem = { ref: string; state: State; detail?: string; evidence?: Evidence[]; endpoint?: FoundEndpoint };

/**
 * An endpoint as the code has it: its trigger (the design's, for a designed one), and the functions handling it.
 * Comparing two diffs by these is how a likely rename is found.
 */
export type FoundEndpoint = { trigger: Trigger; value: string; handlers?: string[] };

/** Something to fix that isn't a difference of items: a misplaced route, a file claimed by two services. */
export type DiffProblem = { message: string; file?: string; line?: number; contract?: ContractMismatch };

export type Diff = { items: DiffItem[]; connections: DiffItem[]; problems: DiffProblem[] };

const TRIGGER_KIND: Record<string, FactKind> = {
  route: "route",
  action: "action",
  schedule: "schedule",
  topic: "subscribe",
};

/** Compares a design with a scan of its code. */
export function diff(design: Design, scan: Scan): Diff {
  const items: DiffItem[] = [];
  const problems: DiffProblem[] = [];

  for (const [id, designed] of Object.entries(design.system.services)) {
    const found = scan.services[id];
    const repo = designed.repo ?? "";
    const scanned = design.system.repos?.[repo]?.scan !== false && !(scan.absent ?? []).includes(repo);
    items.push({ ref: `service:${id}`, state: !scanned ? "unchecked" : (found?.files ?? 0) > 0 ? "both" : "planned" });
    const file = design.services[id];
    for (const component of Object.keys(file?.components ?? {})) {
      const files = found?.components[component]?.files ?? 0;
      items.push({
        ref: `component:${id}/${component}`,
        state: !scanned ? "unchecked" : files > 0 ? "both" : "planned",
      });
    }
    const designedIds = new Set<string>();
    for (const endpoint of file?.endpoints ?? []) {
      const endpointRef = endpointId(endpoint);
      designedIds.add(endpointRef);
      const kind =
        TRIGGER_KIND[endpoint.route ? "route" : endpoint.action ? "action" : endpoint.schedule ? "schedule" : "topic"];
      const hit = found?.endpoints[endpointRef];
      const checked = scanned && kind !== undefined && (found?.checked.includes(kind) ?? false);
      const state: State = hit !== undefined ? "both" : checked ? "planned" : "unchecked";
      const item: DiffItem = { ref: `endpoint:${id}/${endpointRef}`, state };
      if (hit?.covers !== undefined) item.detail = `covers ${hit.covers.length}`;
      if (hit !== undefined) {
        item.evidence = hit.evidence;
        item.endpoint = foundEndpoint(hit);
        problems.push(...disagreements(endpoint, hit, item.ref));
      }
      items.push(item);
    }
    for (const [endpointRef, hit] of Object.entries(found?.endpoints ?? {})) {
      for (const where of hit.misplaced ?? []) {
        problems.push({
          message: `${where.value} falls under ${hit.value} (endpoint:${id}/${endpointRef}) of component ${hit.component}, but its file is in ${where.component}.`,
          file: where.file,
          line: where.line,
        });
      }
      if (designedIds.has(endpointRef)) continue;
      const ref = `endpoint:${id}/${endpointRef}`;
      items.push({ ref, state: "drift", detail: hit.value, evidence: hit.evidence, endpoint: foundEndpoint(hit) });
    }
  }

  // What only the services of repos the scan didn't read connect to wasn't looked for, nor are their connections.
  const absent = new Set(scan.absent ?? []);
  const away = (ref: string) => {
    if (!ref.startsWith("service:") && !ref.startsWith("component:")) return false;
    const repo = design.system.services[(ref.split(":")[1] ?? "").split("/")[0] ?? ""]?.repo;
    return repo !== undefined && absent.has(repo);
  };
  const designedConnections = [
    ...(design.system.connections ?? []),
    ...Object.values(design.services).flatMap((file) => file.connections ?? []),
  ];
  const onlyFromAway = (ref: string) => {
    if (absent.size === 0) return false;
    const into = designedConnections.filter(
      (c) => c.to === ref || c.to.startsWith(`${ref.replace("datastore:", "collection:")}/`),
    );
    return into.length > 0 && into.every((connection) => away(connection.from));
  };
  // A datastore was looked at when its client was read for data, or for messages when it is the queue a message's
  // topic names.
  const storeChecked = (id: string) => {
    const designed = design.system.datastores?.[id];
    if (onlyFromAway(`datastore:${id}`)) return false;
    return scan.covers.some((cover) => {
      if (cover.kind === "data") return cover.store === undefined || detects(designed?.detect, cover.store);
      if (cover.kind !== "publish" && cover.kind !== "subscribe") return false;
      return cover.store === undefined ? designed?.kind === "queue" : detects(designed?.detect, cover.store);
    });
  };
  for (const [id, designed] of Object.entries(design.system.datastores ?? {})) {
    const found = scan.datastores[id];
    const checked = storeChecked(id);
    items.push({ ref: `datastore:${id}`, state: found !== undefined ? "both" : checked ? "planned" : "unchecked" });
    if (designed.collections === undefined) continue;
    for (const name of Object.keys(designed.collections)) {
      const hit = found?.collections[name];
      const item: DiffItem = {
        ref: `collection:${id}/${name}`,
        state: hit !== undefined ? "both" : checked ? "planned" : "unchecked",
      };
      if (hit !== undefined) {
        item.detail = hit.ops.join(", ");
        item.evidence = hit.evidence;
      }
      items.push(item);
    }
    for (const [name, hit] of Object.entries(found?.collections ?? {})) {
      if (Object.hasOwn(designed.collections, name)) continue;
      items.push({
        ref: `collection:${id}/${name}`,
        state: "drift",
        detail: hit.ops.join(", "),
        evidence: hit.evidence,
      });
    }
  }
  for (const [id, found] of Object.entries(scan.datastores)) {
    if (!id.startsWith("~")) continue;
    items.push({ ref: `datastore:${id}`, state: "drift", evidence: found.evidence });
  }
  const looked = new Set(scan.covers.map((cover) => cover.kind));
  const externalChecked = (id: string) =>
    !onlyFromAway(`external:${id}`) &&
    detectKinds(design.system.externals?.[id]?.detect).some((kind) => looked.has(kind));
  // An external with no detect hints that only calls in leaves nothing in the code to find.
  const ends = (design.system.connections ?? []).flatMap((connection) => [connection.from, connection.to]);
  const callerOnly = (id: string) =>
    design.system.externals?.[id]?.detect === undefined &&
    !(design.system.connections ?? []).some((connection) => connection.to === `external:${id}`) &&
    ends.includes(`external:${id}`);
  // An external is found, too, where a datastore that is part of it is.
  const partsFound = (id: string): Evidence[] =>
    Object.entries(design.system.datastores ?? {})
      .filter(([, datastore]) => datastore.in === `external:${id}`)
      .flatMap(([store]) => scan.datastores[store]?.evidence ?? []);
  for (const id of Object.keys(design.system.externals ?? {})) {
    const parts = partsFound(id);
    const hit = scan.externals[id] ?? (parts.length > 0 ? { evidence: parts } : undefined);
    const state: State =
      hit !== undefined ? "both" : externalChecked(id) ? "planned" : callerOnly(id) ? "outside" : "unchecked";
    items.push(
      hit === undefined ? { ref: `external:${id}`, state } : { ref: `external:${id}`, state, evidence: hit.evidence },
    );
  }
  for (const [id, found] of Object.entries(scan.externals)) {
    if (id.startsWith("~")) items.push({ ref: `external:${id}`, state: "drift", evidence: found.evidence });
  }

  for (const conflict of scan.conflicts) {
    problems.push({ message: `In more than one service: ${conflict.services.join(", ")}.`, file: conflict.file });
  }

  // Whether the code was looked at for a connection: its `from` service's files were read for the kind of fact that
  // would show it.
  const serviceLooked = (ref: string, kinds: readonly FactKind[]) => {
    const service = scan.services[(ref.split(":")[1] ?? "").split("/")[0] ?? ""];
    return kinds.some((kind) => service?.checked.includes(kind) ?? false);
  };
  const checked = (connection: Connection) => {
    if (away(connection.from)) return false;
    const [kind, id = ""] = connection.to.split(":");
    const parent = id.split("/")[0] ?? "";
    switch (kind) {
      case "datastore":
        return storeChecked(id);
      case "collection":
        return storeChecked(parent);
      case "external":
        return (
          externalChecked(id) && serviceLooked(connection.from, detectKinds(design.system.externals?.[id]?.detect))
        );
      case "component":
        return serviceLooked(connection.from, ["import"]);
      case "service": {
        if (connection.via === undefined || connection.via === "import")
          return serviceLooked(connection.from, ["import"]);
        const kinds = detectKinds(design.system.services[id]?.detect);
        return kinds.length > 0 && serviceLooked(connection.from, kinds);
      }
      default:
        return false;
    }
  };
  const connections = compareConnections(design.system.connections ?? [], scan.connections, checked, () => true);
  for (const [id, file] of Object.entries(design.services)) {
    const designed = file.connections ?? [];
    // Connections inside a service are compared for the kinds of target its design names: a design that draws
    // components' imports is told of an undrawn one, one that doesn't draw them isn't.
    const kinds = new Set(designed.map((connection) => connection.to.split(":")[0]));
    const found = scan.inner.filter((connection) => connection.from.startsWith(`component:${id}/`));
    connections.push(...compareConnections(designed, found, checked, (to) => kinds.has(to.split(":")[0])));
  }
  const contracts = compareContracts(design, scan);
  items.push(...contracts.items);
  problems.push(...contracts.problems);
  return { items, connections, problems };
}

function compareConnections(
  designed: readonly Connection[],
  found: readonly ScanConnection[],
  checked: (connection: Connection) => boolean,
  compared: (to: string) => boolean,
): DiffItem[] {
  const index = new Map(found.map((connection) => [`${connection.from} ${connection.to}`, connection]));
  const result: DiffItem[] = [];
  const keys = new Set<string>();
  for (const connection of designed) {
    const key = `${connection.from} ${connection.to}`;
    keys.add(key);
    const hit = index.get(key);
    const state: State =
      hit !== undefined
        ? "both"
        : connection.from.startsWith("external:")
          ? "outside"
          : checked(connection)
            ? "planned"
            : "unchecked";
    result.push(hit === undefined ? { ref: key, state } : { ref: key, state, evidence: hit.evidence });
  }
  for (const [key, hit] of index) {
    if (!keys.has(key) && compared(hit.to)) result.push({ ref: key, state: "drift", evidence: hit.evidence });
  }
  return result;
}

/**
 * Where the code states something of an endpoint the design states otherwise: its auth, or whether a schedule runs
 * once. What only one side states isn't compared.
 */
function disagreements(endpoint: Endpoint, found: ScanEndpoint, ref: string): DiffProblem[] {
  const designed = { auth: endpoint.auth, once: endpoint.once === undefined ? undefined : String(endpoint.once) };
  return (found.stated ?? [])
    .filter((stated) => designed[stated.field] !== undefined && designed[stated.field] !== stated.value)
    .map((stated) => ({
      message: `${ref}: the design says ${stated.field}: ${designed[stated.field]}, the code ${stated.field}: ${stated.value}.`,
      file: stated.at.file,
      line: stated.at.line,
    }));
}

function foundEndpoint(endpoint: ScanEndpoint): FoundEndpoint {
  const result: FoundEndpoint = { trigger: endpoint.trigger, value: endpoint.value };
  if (endpoint.handlers !== undefined) result.handlers = endpoint.handlers;
  return result;
}
