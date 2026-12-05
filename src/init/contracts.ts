import { hasFields, mergeShapes, parseShape, type Shape, shapeFields } from "../contract/shape.ts";
import type { Design } from "../design/check.ts";
import { routeKey } from "../design/routes.ts";
import { type Contract, type Fields, type Operation, SystemFile } from "../design/schema.ts";
import { type ContractExchange, contractExchanges } from "../scan/contracts.ts";
import { diff } from "../scan/diff.ts";
import type { Scan } from "../scan/scan.ts";

type Connection = NonNullable<Design["system"]["connections"]>[number];

/** What a route is said to take and answer with, before it is written as fields. */
type Draft = { route: string; request?: Shape; response?: Shape; versions: string[] };

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The fields of a shape, or nothing when it has none to compare. */
function fieldsOf(shape: Shape | undefined): Fields | undefined {
  if (shape === undefined || !hasFields(shape)) return undefined;
  const fields = shapeFields(shape);
  return Object.keys(fields).length === 0 ? undefined : fields;
}

const merged = (shapes: (Shape | undefined)[]): Shape | undefined => {
  const some = shapes.filter((shape): shape is Shape => shape !== undefined);
  return some.length === 0 ? undefined : mergeShapes(some);
};

/** A route's drafts from the receiver's shapes, else the callers': one per exchange the code shows on the connection. */
function draftsOf(exchanges: ContractExchange[], scan: Scan, connection: Connection): Draft[] {
  const drafts: Draft[] = [];
  for (const exchange of exchanges) {
    if (exchange.from !== connection.from || exchange.to !== connection.to) continue;
    const draft: Draft = { route: exchange.route, versions: [] };
    const request = exchange.receiver?.request?.shape ?? merged(exchange.callers.map((caller) => caller.sent));
    const response = exchange.receiver?.response?.shape ?? merged(exchange.callers.map((caller) => caller.read));
    if (request !== undefined) draft.request = request;
    if (response !== undefined) draft.response = response;
    if (exchange.version.code !== undefined) draft.versions.push(exchange.version.code.value);
    drafts.push(draft);
  }
  // A call to an external has no receiver to give its route: the call's own method and path are the route.
  if (connection.to.startsWith("external:")) {
    const calls = new Map<string, { sent: (Shape | undefined)[]; read: (Shape | undefined)[] }>();
    for (const call of scan.calls ?? []) {
      if (`service:${call.from}` !== connection.from || !call.to.includes(connection.to)) continue;
      const path = call.path.split(/[?#]/, 1)[0] ?? "";
      if (call.method === undefined || !path.startsWith("/")) continue;
      const route = `${call.method.toUpperCase()} ${path}`;
      const shapes = calls.get(route) ?? { sent: [], read: [] };
      calls.set(route, shapes);
      shapes.sent.push(sentOf(call.sent));
      shapes.read.push(sentOf(call.read));
    }
    for (const [route, shapes] of calls) {
      const draft: Draft = { route, versions: [] };
      const request = merged(shapes.sent);
      const response = merged(shapes.read);
      if (request !== undefined) draft.request = request;
      if (response !== undefined) draft.response = response;
      drafts.push(draft);
    }
  }
  return drafts;
}

const sentOf = (value: Record<string, unknown> | undefined): Shape | undefined =>
  value === undefined ? undefined : parseShape(value);

/** The contract the code shows for a connection, or undefined when it shows no route with fields. */
function contractFor(drafts: Draft[]): Contract | undefined {
  const operations: Record<string, Operation> = {};
  const seen = new Set<string>();
  for (const draft of [...drafts].sort((a, b) => compare(a.route, b.route))) {
    if (seen.has(routeKey(draft.route))) continue;
    seen.add(routeKey(draft.route));
    const operation: Operation = {};
    const request = fieldsOf(draft.request);
    const response = fieldsOf(draft.response);
    if (request !== undefined) operation.request = request;
    if (response !== undefined) operation.response = response;
    if (request !== undefined || response !== undefined) operations[draft.route] = operation;
  }
  if (Object.keys(operations).length === 0) return undefined;
  const versions = [...new Set(drafts.flatMap((draft) => draft.versions))];
  const [version] = versions;
  return versions.length === 1 && version !== undefined ? { version, operations } : { operations };
}

const valid = (connection: Connection): boolean =>
  SystemFile.safeParse({ asbuilt: "0.1", system: "draft", services: {}, connections: [connection] }).success;

/** The contract mismatches a design has, by what each says, to tell the ones a drafted contract adds. */
function mismatchKeys(design: Design, scan: Scan): Set<string> {
  const keys = new Set<string>();
  for (const problem of diff(design, scan).problems) {
    const c = problem.contract;
    if (c !== undefined) keys.add(`${c.kind} ${c.from} ${c.to} ${c.route} ${c.direction} ${c.path}`);
  }
  return keys;
}

/**
 * Writes `contract` on each `http` connection of a drafted design whose routes the code shows shapes for: from the
 * receiver's shapes, else the callers'. A contract that would add a mismatch the code itself doesn't show is left out.
 * Returns what couldn't be written.
 */
export function draftContracts(design: Design, scan: Scan): string[] {
  const skipped: string[] = [];
  const connections = (design.system.connections ?? []).filter((connection) => connection.via === "http");
  if (connections.length === 0) return skipped;
  const exchanges = contractExchanges(design, scan);
  const added: Connection[] = [];
  for (const connection of connections) {
    if (connection.contract !== undefined) continue;
    const contract = contractFor(draftsOf(exchanges, scan, connection));
    if (contract === undefined) continue;
    if (!valid({ ...connection, contract })) {
      skipped.push(`contract ${connection.from} -> ${connection.to}: its fields can't be written in a design.`);
      continue;
    }
    connection.contract = contract;
    added.push(connection);
  }
  if (added.length === 0) return skipped;
  const before = mismatchKeys(withoutContracts(design, added), scan);
  const after = diff(design, scan).problems;
  for (const problem of after) {
    const c = problem.contract;
    if (c === undefined || before.has(`${c.kind} ${c.from} ${c.to} ${c.route} ${c.direction} ${c.path}`)) continue;
    const connection = added.find((one) => one.from === c.from && one.to === c.to);
    if (connection?.contract === undefined) continue;
    delete connection.contract;
    skipped.push(`contract ${c.from} -> ${c.to}: it would add a mismatch the code doesn't show.`);
  }
  return skipped;
}

function withoutContracts(design: Design, added: Connection[]): Design {
  const connections = (design.system.connections ?? []).map((connection) => {
    if (!added.includes(connection)) return connection;
    const copy = { ...connection };
    delete copy.contract;
    return copy;
  });
  return { ...design, system: { ...design.system, connections } };
}
