import { endpointId } from "./ids.ts";
import { routeKey } from "./routes.ts";
import type { Connection, ServiceFile, SystemFile } from "./schema.ts";

/** A design that passed its schemas, before the checks across files. */
export type Design = { system: SystemFile; services: Record<string, ServiceFile> };

/** Something wrong with a design, at a field of a file (`path` as keys and list indexes from the file's root). */
export type Problem = { file: string; path: (string | number)[]; message: string };

/** The checks a schema can't express: references resolve, ids are unique and belong where they are used. */
export function checkDesign(design: Design): Problem[] {
  const problems: Problem[] = [];
  const system = design.system;
  const SYSTEM = "system.yaml";

  const repos = Object.entries(system.repos ?? {});
  const primaries = repos.filter(([, repo]) => repo.primary === true);
  if (repos.length > 0 && primaries.length !== 1) {
    problems.push({ file: SYSTEM, path: ["repos"], message: "Exactly one repo is primary." });
  }
  for (const [id, repo] of repos) {
    if (repo.primary === true && repo.path !== undefined) {
      problems.push({ file: SYSTEM, path: ["repos", id, "path"], message: "The primary repo is where the design is." });
    }
  }
  for (const [id, service] of Object.entries(system.services)) {
    if (service.repo !== undefined && !Object.hasOwn(system.repos ?? {}, service.repo)) {
      problems.push({ file: SYSTEM, path: ["services", id, "repo"], message: `No repo "${service.repo}".` });
    }
  }
  // A route hint is matched against the routes of the service it is on, so only a service can have one.
  const hinted = [
    ...Object.entries(system.externals ?? {}).map(([id, item]) => ["externals", id, item.detect] as const),
    ...Object.entries(system.datastores ?? {}).map(([id, item]) => ["datastores", id, item.detect] as const),
  ];
  for (const [kind, id, detect] of hinted) {
    (detect ?? []).forEach((hint, index) => {
      if ("route" in hint && hint.route !== undefined) {
        const path = [kind, id, "detect", index, "route"];
        problems.push({ file: SYSTEM, path, message: "Only a service's host hint takes route." });
      }
    });
  }

  const exists = resolver(design);
  for (const [id, datastore] of Object.entries(system.datastores ?? {})) {
    const owner = datastore.in;
    if (owner === undefined) continue;
    if (!owner.startsWith("external:")) {
      problems.push({ file: SYSTEM, path: ["datastores", id, "in"], message: "A datastore is in an external." });
    } else if (!exists(owner)) {
      problems.push({ file: SYSTEM, path: ["datastores", id, "in"], message: `Nothing is called ${owner}.` });
    }
  }
  checkConnections(system.connections ?? [], SYSTEM, ["service", "external", "datastore"], exists, problems);

  for (const [serviceId, file] of Object.entries(design.services)) {
    const name = `services/${serviceId}.yaml`;
    if (!Object.hasOwn(system.services, serviceId)) {
      problems.push({ file: name, path: [], message: `No service "${serviceId}" in system.yaml.` });
      continue;
    }
    const ids = new Set<string>();
    const routes = new Map<string, string>();
    (file.endpoints ?? []).forEach((endpoint, index) => {
      const id = endpointId(endpoint);
      if (!Object.hasOwn(file.components ?? {}, endpoint.component)) {
        problems.push({
          file: name,
          path: ["endpoints", index, "component"],
          message: `No component "${endpoint.component}" in this service.`,
        });
      }
      // One route may be written for two components: a server answers it differently by host, say.
      const key = endpoint.route === undefined ? undefined : `${endpoint.component} ${routeKey(endpoint.route)}`;
      const other = key === undefined ? undefined : routes.get(key);
      if (key !== undefined && other !== undefined) {
        const message = `Same route as ${other}, in the same component.`;
        problems.push({ file: name, path: ["endpoints", index, "route"], message });
      } else if (ids.has(id)) {
        const message =
          endpoint.id === undefined
            ? `Its trigger gives the id "${id}", already used: give it an id of its own.`
            : `It has the id "${id}", already used.`;
        problems.push({ file: name, path: ["endpoints", index], message });
      }
      ids.add(id);
      if (key !== undefined && endpoint.route !== undefined) routes.set(key, endpoint.route);
    });
    checkConnections(
      file.connections ?? [],
      name,
      ["component", "service", "external", "datastore", "collection"],
      exists,
      problems,
    );
  }
  return problems;
}

function checkConnections(
  connections: Connection[],
  file: string,
  allowed: string[],
  exists: (ref: string) => boolean,
  problems: Problem[],
): void {
  const seen = new Set<string>();
  connections.forEach((connection, index) => {
    for (const end of ["from", "to"] as const) {
      const ref = connection[end];
      const kind = ref.slice(0, ref.indexOf(":"));
      if (!allowed.includes(kind)) {
        problems.push({ file, path: ["connections", index, end], message: `A connection here can't reach a ${kind}.` });
      } else if (!exists(ref)) {
        problems.push({ file, path: ["connections", index, end], message: `Nothing is called ${ref}.` });
      }
    }
    if (connection.contract !== undefined) checkContract(connection, file, index, problems);
    const pair = `${connection.from} ${connection.to}`;
    if (seen.has(pair)) {
      problems.push({ file, path: ["connections", index], message: "This pair is already connected." });
    }
    seen.add(pair);
  });
}

/** Whether a reference names an item of the design. */
function resolver(design: Design): (ref: string) => boolean {
  const known = new Set<string>();
  const system = design.system;
  for (const id of Object.keys(system.services)) known.add(`service:${id}`);
  for (const id of Object.keys(system.externals ?? {})) known.add(`external:${id}`);
  for (const [store, datastore] of Object.entries(system.datastores ?? {})) {
    known.add(`datastore:${store}`);
    for (const id of Object.keys(datastore.collections ?? {})) known.add(`collection:${store}/${id}`);
  }
  for (const [service, file] of Object.entries(design.services)) {
    for (const id of Object.keys(file.components ?? {})) known.add(`component:${service}/${id}`);
    for (const endpoint of file.endpoints ?? []) known.add(`endpoint:${service}/${endpointId(endpoint)}`);
  }
  return (ref) => known.has(ref);
}

/** A contract is for an HTTP connection in system.yaml, to a service or an external, and names each route once. */
function checkContract(connection: Connection, file: string, index: number, problems: Problem[]): void {
  const at = (...path: (string | number)[]) => ["connections", index, "contract", ...path];
  if (file !== "system.yaml") {
    problems.push({ file, path: at(), message: "A contract is written on a connection in system.yaml." });
    return;
  }
  if (connection.via !== "http") {
    problems.push({ file, path: at(), message: "A contract needs via: http on its connection." });
  }
  if (!connection.to.startsWith("service:") && !connection.to.startsWith("external:")) {
    problems.push({ file, path: at(), message: "A contract is for a connection to a service or an external." });
  }
  const seen = new Map<string, string>();
  for (const route of Object.keys(connection.contract?.operations ?? {})) {
    const key = routeKey(route);
    const other = seen.get(key);
    if (other !== undefined) {
      problems.push({
        file,
        path: at("operations", route),
        message: `Same route as ${other}: parameters' names don't tell routes apart.`,
      });
    }
    seen.set(key, route);
  }
}
