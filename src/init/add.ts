import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import picomatch from "picomatch";
import type { Design } from "../design/check.ts";
import { endpointId } from "../design/ids.ts";
import { AUTH, type Connection, type Contract, type Endpoint, type SystemFile } from "../design/schema.ts";
import { type Diff, diff } from "../scan/diff.ts";
import { placement } from "../scan/place.ts";
import { repoSplitter } from "../scan/repos.ts";
import { type ExtractOptions, extractRepos } from "../scan/run.ts";
import { buildScan, type Scan, type ScanEndpoint } from "../scan/scan.ts";
import { draftContracts } from "./contracts.ts";
import { addToItem, appendItem, insertEntry } from "./edit.ts";
import { escapeGlob } from "./glob.ts";
import { viaOfExternal } from "./guess.ts";
import { externalIdFromHost, idOf, unique } from "./names.ts";
import { draftOutside } from "./outside.ts";
import { SCHEMA } from "./write.ts";

/** What `--add` did: the items it added, the files it changed, and the drift it had no place for. */
export type Added = { items: string[]; files: string[]; unplaced: string[] };

type Datastore = NonNullable<SystemFile["datastores"]>[string];
type External = NonNullable<SystemFile["externals"]>[string];

/** What is to be added, before any file is touched. */
type Plan = {
  datastores: Record<string, Datastore>;
  externals: Record<string, External>;
  collections: { store: string; name: string }[];
  components: { service: string; id: string; paths: string[] }[];
  endpoints: { service: string; endpoint: Endpoint }[];
  connections: { service?: string; connection: Connection }[];
  /** Contracts for connections of the design that have none. */
  contracts: { from: string; to: string; contract: Contract }[];
  unplaced: string[];
};

/**
 * Adds the drift of a design's code to the design: new endpoints to the service files, new datastores, collections,
 * externals and connections to `system.yaml`. Nothing in the design changes or goes; the files keep their text and
 * comments. A route in a file that no component holds gets a component of its own, made as `init` makes them; drift
 * that can't be written (a name the format doesn't allow) is reported in `unplaced`.
 *
 * What the diff doesn't show isn't added: a package that is an SDK, or an environment variable a URL is built from,
 * that no external's detect hints name, is no drift, so it is left for the person who writes the external.
 */
export async function addDrift(
  root: string,
  dir: string,
  design: Design,
  options: ExtractOptions = {},
): Promise<Added> {
  const { files, facts, covers, absent } = await extractRepos(root, design, options);
  const scan = buildScan(design, files, facts, covers);
  if (absent.length > 0) scan.absent = absent;
  const result = diff(design, scan);
  const placeFile = placement(design).place;
  const outside = draftOutside(facts.filter((fact) => placeFile(fact.at.file) !== undefined));
  const plan = planFor(design, scan, result, outside);
  return applyPlan(dir, design, plan);
}

function planFor(design: Design, scan: Scan, result: Diff, outside: ReturnType<typeof draftOutside>): Plan {
  const plan: Plan = {
    datastores: {},
    externals: {},
    collections: [],
    components: [],
    endpoints: [],
    connections: [],
    contracts: [],
    unplaced: [...outside.skipped.map((line) => `skipped: ${line}`)],
  };
  const stores = new Set(Object.keys(design.system.datastores ?? {}));
  const externals = new Set(Object.keys(design.system.externals ?? {}));
  // Provisional ids (`~pkg:…`, `~env:…`, `~host:…`) become the ids of what is added.
  const renamed = new Map<string, string>();
  const drift = result.items.filter((item) => item.state === "drift");

  for (const item of drift.filter((i) => i.ref.startsWith("datastore:~"))) {
    const provisional = item.ref.slice("datastore:".length);
    const client = provisional.startsWith("~pkg:")
      ? { package: `pkg:${provisional.slice(5)}` }
      : { env: provisional.slice(5) };
    const candidate = Object.entries(outside.datastores ?? {}).find(([, datastore]) =>
      (datastore.detect ?? []).some((hint) =>
        "package" in hint
          ? "package" in client && hint.package === client.package
          : "env" in hint && "env" in client && hint.env === client.env,
      ),
    );
    if (candidate === undefined) {
      plan.unplaced.push(`${item.ref}: no datastore could be drafted for it.`);
      continue;
    }
    const id = unique(candidate[0], stores);
    renamed.set(provisional, id);
    const datastore: Datastore = { ...candidate[1] };
    if (datastore.in !== undefined) {
      const owner = datastore.in.slice("external:".length);
      if (!externals.has(owner)) {
        externals.add(owner);
        plan.externals[owner] = outside.externals?.[owner] ?? {};
      }
    }
    plan.datastores[id] = datastore;
  }
  for (const item of drift.filter((i) => i.ref.startsWith("external:~host:"))) {
    const host = item.ref.slice("external:~host:".length);
    const wanted = externalIdFromHost(host);
    const id = externals.has(wanted) ? unique(idOf(host, "host"), externals) : unique(wanted, externals);
    renamed.set(`~host:${host}`, id);
    plan.externals[id] = { detect: [{ host }] };
  }
  for (const item of drift.filter((i) => i.ref.startsWith("collection:"))) {
    const [store = "", ...name] = item.ref.slice("collection:".length).split("/");
    plan.collections.push({ store, name: name.join("/") });
  }

  // Endpoints, each in its file's component, or in a new one.
  const made = new Map<string, string>();
  const taken = new Map<string, Set<string>>();
  for (const item of drift.filter((i) => i.ref.startsWith("endpoint:"))) {
    const [service = "", id = ""] = item.ref.slice("endpoint:".length).split("/");
    const found = scan.services[service]?.endpoints[id];
    if (found === undefined) continue;
    const used = taken.get(service) ?? new Set(Object.keys(design.services[service]?.components ?? {}));
    taken.set(service, used);
    let component = found.component;
    if (component === undefined) {
      const file = found.evidence[0]?.file ?? "";
      const home = newComponent(design, service, file);
      if (home === undefined) {
        plan.unplaced.push(`${item.ref}: its file ${file} is in no component, and no service path holds it.`);
        continue;
      }
      const key = `${service} ${home.paths.join(",")}`;
      component = made.get(key);
      if (component === undefined) {
        component = unique(home.id, used);
        made.set(key, component);
        plan.components.push({ service, id: component, paths: home.paths });
      }
    }
    plan.endpoints.push({ service, endpoint: endpointOf(found, component, id) });
  }

  const refer = (ref: string) => {
    const colon = ref.indexOf(":");
    const rest = ref.slice(colon + 1);
    for (const [from, to] of renamed) {
      if (rest === from || rest.startsWith(`${from}/`))
        return `${ref.slice(0, colon + 1)}${to}${rest.slice(from.length)}`;
    }
    return ref;
  };
  for (const item of result.connections.filter((i) => i.state === "drift")) {
    const [from = "", to = ""] = item.ref.split(" ");
    const [kind = "", rest = ""] = from.split(":");
    const connection: Connection = { from: refer(from), to: refer(to) };
    plan.connections.push(kind === "component" ? { service: rest.split("/")[0] ?? "", connection } : { connection });
  }
  planContracts(design, scan, plan, refer);
  return plan;
}

/**
 * The contracts the code shows for the `http` connections the design has without one, and for those about to be added.
 * A connection that has a contract is left as it is.
 */
function planContracts(design: Design, scan: Scan, plan: Plan, refer: (ref: string) => string): void {
  const draft = structuredClone(design);
  const { system } = draft;
  system.externals = { ...system.externals, ...plan.externals };
  system.datastores = { ...system.datastores, ...plan.datastores };
  const fresh = plan.connections.filter((one) => one.service === undefined);
  const added: Connection[] = [];
  for (const { connection } of fresh) {
    const via = viaOf(design, plan, connection.to);
    if (via === "http") added.push({ ...connection, via });
  }
  system.connections = [...(system.connections ?? []), ...added];
  const calls = (scan.calls ?? []).map((call) => ({ ...call, to: call.to.map(refer) }));
  draftContracts(draft, { ...scan, calls });
  for (const connection of system.connections) {
    if (connection.contract === undefined) continue;
    const planned = fresh.find(({ connection: one }) => one.from === connection.from && one.to === connection.to);
    if (planned !== undefined) planned.connection.contract = connection.contract;
    else if (
      design.system.connections?.some(
        (one) => one.from === connection.from && one.to === connection.to && one.contract === undefined,
      )
    ) {
      plan.contracts.push({ from: connection.from, to: connection.to, contract: connection.contract });
    }
  }
}

/** The endpoint the code shows: its trigger as the code states it, what the code states of it, and an id if needed. */
function endpointOf(found: ScanEndpoint, component: string, id: string): Endpoint {
  const endpoint: Endpoint = { [found.trigger]: found.value, component };
  if (found.source !== undefined) endpoint.source = found.source;
  for (const stated of found.stated ?? []) {
    const auth = AUTH.find((value) => value === stated.value);
    if (stated.field === "auth" && endpoint.auth === undefined && auth !== undefined) endpoint.auth = auth;
    if (stated.field === "once" && endpoint.once === undefined) endpoint.once = stated.value === "true";
  }
  return endpointId(endpoint) === id ? endpoint : { id, ...endpoint };
}

/**
 * The component for a file no component of a service holds, made as `init` makes them: the folder directly under the
 * service's source root (its `src/` when the file is in it), or `main` for a file in the root itself. `scanned` is the
 * file as a scan names it, under `<repo>:` for another repo's.
 */
export function newComponent(
  design: Design,
  service: string,
  scanned: string,
): { id: string; paths: string[] } | undefined {
  const file = repoSplitter(design)(scanned).path;
  const globs = design.system.services[service]?.paths ?? [];
  const path = globs.find((glob) => picomatch(glob, { dot: true })(file));
  if (path === undefined) return undefined;
  const literal = path.split(/[*?[{(!+@]/)[0] ?? "";
  const root = literal.slice(0, literal.lastIndexOf("/") + 1);
  const base = file.startsWith(`${root}src/`) ? `${root}src/` : root;
  const rest = file.slice(base.length);
  const slash = rest.indexOf("/");
  if (slash < 0) return { id: "main", paths: [`${escapeGlob(base)}*`] };
  const folder = rest.slice(0, slash);
  return { id: idOf(folder, "dir"), paths: [`${escapeGlob(`${base}${folder}`)}/**`] };
}

function viaOf(design: Design, plan: Plan, to: string): Connection["via"] {
  const [kind = "", id = ""] = to.split(":");
  if (kind === "service") return "import";
  if (kind === "datastore") {
    const datastore = plan.datastores[id] ?? design.system.datastores?.[id];
    return datastore?.kind === "queue" ? "queue" : "driver";
  }
  if (kind === "external") return viaOfExternal((plan.externals[id] ?? design.system.externals?.[id])?.detect);
  return undefined;
}

type Opened = { name: string; source: string; fresh: boolean };

async function open(dir: string, service: string): Promise<Opened> {
  for (const name of [`services/${service}.yaml`, `services/${service}.yml`]) {
    try {
      return { name, source: await readFile(join(dir, name), "utf8"), fresh: false };
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  }
  return { name: `services/${service}.yaml`, source: "", fresh: true };
}

/** Whether the design, with what is to be added, has the item a reference names. */
function resolver(design: Design, plan: Plan): (ref: string) => boolean {
  const known = new Set<string>();
  for (const id of Object.keys(design.system.services)) known.add(`service:${id}`);
  for (const id of Object.keys({ ...design.system.externals, ...plan.externals })) known.add(`external:${id}`);
  const datastores = { ...design.system.datastores, ...plan.datastores };
  for (const [id, datastore] of Object.entries(datastores)) {
    known.add(`datastore:${id}`);
    for (const name of Object.keys(datastore.collections ?? {})) known.add(`collection:${id}/${name}`);
  }
  for (const { store, name } of plan.collections) known.add(`collection:${store}/${name}`);
  for (const [id, file] of Object.entries(design.services)) {
    for (const component of Object.keys(file.components ?? {})) known.add(`component:${id}/${component}`);
  }
  for (const { service, id } of plan.components) known.add(`component:${service}/${id}`);
  return (ref) => known.has(ref);
}

/** Writes the plan into the files as lines added to them: what is in a file stays as it is, byte for byte. */
async function applyPlan(dir: string, design: Design, plan: Plan): Promise<Added> {
  const added: Added = { items: [], files: [], unplaced: plan.unplaced };
  const system = await readFile(join(dir, "system.yaml"), "utf8");
  const sources = new Map<string, Opened>([["", { name: "system.yaml", source: system, fresh: false }]]);
  const changed = new Set<string>();
  const file = async (service: string): Promise<Opened> => {
    let known = sources.get(service);
    if (known === undefined) {
      known = await open(dir, service);
      sources.set(service, known);
    }
    changed.add(service);
    return known;
  };
  const entry = async (service: string, path: string[], key: string, value: unknown) => {
    const opened = await file(service);
    opened.source = insertEntry(opened.source, path, key, value);
  };
  const item = async (service: string, key: string, value: unknown) => {
    const opened = await file(service);
    opened.source = appendItem(opened.source, key, value);
  };

  for (const [id, external] of Object.entries(plan.externals)) {
    await entry("", ["externals"], id, external);
    added.items.push(`external:${id}`);
  }
  for (const [id, datastore] of Object.entries(plan.datastores)) {
    await entry("", ["datastores"], id, datastore);
    added.items.push(`datastore:${id}`);
  }
  for (const { store, name } of plan.collections) {
    await entry("", ["datastores", store, "collections"], name, {});
    added.items.push(`collection:${store}/${name}`);
  }
  for (const { service, id, paths } of plan.components) {
    await entry(service, ["components"], id, { paths });
    added.items.push(`component:${service}/${id}`);
  }
  for (const { service, endpoint } of plan.endpoints) {
    await item(service, "endpoints", endpoint);
    added.items.push(`endpoint:${service}/${endpointId(endpoint)}`);
  }
  const resolves = resolver(design, plan);
  for (const { service, connection } of plan.connections) {
    if (!resolves(connection.from) || !resolves(connection.to)) {
      added.unplaced.push(`${connection.from} ${connection.to}: one end isn't in the design.`);
      continue;
    }
    const { contract, ...rest } = connection;
    const made: Connection = rest;
    const via = service === undefined ? viaOf(design, plan, connection.to) : undefined;
    if (via !== undefined) made.via = via;
    if (contract !== undefined) made.contract = contract;
    await item(service ?? "", "connections", made);
    added.items.push(`${connection.from} ${connection.to}`);
  }
  for (const { from, to, contract } of plan.contracts) {
    const opened = await file("");
    opened.source = addToItem(
      opened.source,
      "connections",
      (one) => one.from === from && one.to === to,
      "contract",
      contract,
    );
    added.items.push(`contract:${from} ${to}`);
  }
  for (const key of [...changed].sort()) {
    const opened = sources.get(key);
    if (opened === undefined) continue;
    const header = opened.fresh ? `# yaml-language-server: $schema=${SCHEMA}/service.schema.json\n` : "";
    await mkdir(dirname(join(dir, opened.name)), { recursive: true });
    await writeFile(join(dir, opened.name), header + opened.source);
    added.files.push(opened.name);
  }
  return added;
}
