import { endpointId } from "./ids.ts";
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
  for (const [id, service] of Object.entries(system.services)) {
    if (service.repo !== undefined && !Object.hasOwn(system.repos ?? {}, service.repo)) {
      problems.push({ file: SYSTEM, path: ["services", id, "repo"], message: `No repo "${service.repo}".` });
    }
  }

  const exists = resolver(design);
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
      const key = endpoint.route === undefined ? undefined : routeKey(endpoint.route);
      const other = key === undefined ? undefined : routes.get(key);
      if (key !== undefined && other !== undefined) {
        problems.push({ file: name, path: ["endpoints", index, "route"], message: `Same route as ${other}.` });
      } else if (ids.has(id)) {
        const where = endpoint.id === undefined ? "Its trigger gives" : "It has";
        problems.push({ file: name, path: ["endpoints", index], message: `${where} the id "${id}", already used.` });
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

/** A route as compared: the method, and the path with every parameter written `{}`. */
export function routeKey(route: string): string {
  const [method = "", path = ""] = route.split(" ", 2);
  const params = /\{[^}]*\}|\[[^\]]*\]|<[^>]*>|:[A-Za-z_][A-Za-z0-9_]*/g;
  return `${method} ${path.replace(params, "{}")}`;
}
