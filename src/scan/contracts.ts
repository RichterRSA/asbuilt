import { compareShapes, fieldsShape, type Mismatch } from "../contract/shape.ts";
import type { Design } from "../design/check.ts";
import { callEndsInRoute, isPattern, routeKey, specificity } from "../design/routes.ts";
import type { Contract, Operation } from "../design/schema.ts";
import type { DiffItem, DiffProblem, State } from "./diff.ts";
import type { Scan, ScanCall, ScanEndpoint } from "./scan.ts";

/** One side of a contract mismatch, with where it is found: the design's file, or the line of a fact in the code. */
export type ContractSide = { side: "design" | "caller" | "receiver"; file?: string; line?: number };

/** What a mismatch of a contract is, for a tool to show both sides. */
export type ContractMismatch = {
  kind: "missing" | "unread" | "type" | "version";
  /** The connection's ends, as references. */
  from: string;
  to: string;
  /** The route as the receiver (or the design) writes it. */
  route: string;
  direction: "request" | "response";
  /** The field, by path (`value[].containerNo`); empty for a version. */
  path: string;
  sides: ContractSide[];
};

type Shape = Record<string, unknown> | undefined;

/** A route a caller reaches, with what the design, the receiver and each caller say of it. */
type Exchange = {
  from: string;
  to: string;
  route: string;
  contract?: Contract;
  operation?: Operation;
  designed?: string;
  endpoint?: ScanEndpoint;
  calls: ScanCall[];
};

const DESIGN = "system.yaml";

/** The contract items of the design, and the problems found comparing the shapes of its two sides. */
export function compareContracts(design: Design, scan: Scan): { items: DiffItem[]; problems: DiffProblem[] } {
  const exchanges = exchangesOf(design, scan);
  const problems: DiffProblem[] = [];
  const items: DiffItem[] = [];
  for (const exchange of exchanges) {
    problems.push(...mismatches(exchange));
    if (exchange.operation !== undefined) items.push(itemOf(design, scan, exchange));
  }
  problems.sort((a, b) => a.message.localeCompare(b.message));
  return { items, problems };
}

function exchangesOf(design: Design, scan: Scan): Exchange[] {
  const found = new Map<string, Exchange>();
  const connections = design.system.connections ?? [];
  const get = (from: string, to: string, route: string, endpoint?: ScanEndpoint): Exchange => {
    const key = `${from} ${to} ${routeKey(route)}`;
    let exchange = found.get(key);
    if (exchange === undefined) {
      exchange = { from, to, route, calls: [] };
      found.set(key, exchange);
    }
    if (endpoint !== undefined) exchange.endpoint = endpoint;
    return exchange;
  };
  // The design's operations, each with the receiver's endpoint that is its route, when the receiver is a service.
  for (const connection of connections) {
    if (connection.contract === undefined) continue;
    const service = serviceOf(connection.to);
    for (const [route, operation] of Object.entries(connection.contract.operations)) {
      const endpoint = service === undefined ? undefined : endpointFor(scan, service, route);
      const exchange = get(connection.from, connection.to, route, endpoint?.endpoint);
      exchange.contract = connection.contract;
      exchange.operation = operation;
      exchange.designed = route;
    }
  }
  // The calls the code makes, each to the endpoint of a service it reaches, or to a designed operation.
  for (const call of scan.calls ?? []) {
    const from = `service:${call.from}`;
    for (const to of call.to) {
      const service = serviceOf(to);
      const endpoint = service === undefined ? undefined : endpointForCall(scan, service, call);
      if (endpoint !== undefined) {
        get(from, to, endpoint.endpoint.value, endpoint.endpoint).calls.push(call);
        continue;
      }
      const connection = connections.find((one) => one.from === from && one.to === to);
      const route = Object.keys(connection?.contract?.operations ?? {}).find((operation) =>
        callEndsInRoute(operation, call.method, call.path),
      );
      if (route !== undefined) get(from, to, route).calls.push(call);
    }
  }
  return [...found.values()].filter((exchange) => exchange.calls.length > 0 || exchange.operation !== undefined);
}

const serviceOf = (ref: string): string | undefined => (ref.startsWith("service:") ? ref.slice(8) : undefined);

function endpointFor(scan: Scan, service: string, route: string): { endpoint: ScanEndpoint } | undefined {
  for (const endpoint of Object.values(scan.services[service]?.endpoints ?? {})) {
    if (endpoint.trigger === "route" && !isPattern(endpoint.value) && routeKey(endpoint.value) === routeKey(route)) {
      return { endpoint };
    }
  }
  return undefined;
}

/** The endpoint of a service whose route a call's URL ends in: the most specific, when several. */
function endpointForCall(scan: Scan, service: string, call: ScanCall): { endpoint: ScanEndpoint } | undefined {
  let best: ScanEndpoint | undefined;
  for (const endpoint of Object.values(scan.services[service]?.endpoints ?? {})) {
    if (endpoint.trigger !== "route" || isPattern(endpoint.value)) continue;
    if (!callEndsInRoute(endpoint.value, call.method, call.path)) continue;
    if (best === undefined || specificity(endpoint.value)[0] > specificity(best.value)[0]) best = endpoint;
  }
  return best === undefined ? undefined : { endpoint: best };
}

type Role = "design" | "caller" | "receiver";
type Party = { role: Role; shape: Shape; at?: { file: string; line: number } | undefined };

function mismatches(exchange: Exchange): DiffProblem[] {
  const { operation, endpoint } = exchange;
  const problems: DiffProblem[] = [];
  const designRequest = operation?.request === undefined ? undefined : fieldsShape(operation.request);
  const designResponse = operation?.response === undefined ? undefined : fieldsShape(operation.response);
  const designAt: ContractSide = { side: "design", file: DESIGN };
  const side = (role: Role, at?: { file: string; line: number } | undefined): ContractSide =>
    at === undefined ? { side: role } : { side: role, file: at.file, line: at.line };
  const receiverRequest = endpoint?.request;
  const receiverResponse = endpoint?.response;

  const compare = (
    direction: "request" | "response",
    sender: Party,
    reader: Party,
    options: { needs: "all" | "required"; unread: boolean },
  ) => {
    if (sender.shape === undefined || reader.shape === undefined) return;
    for (const found of compareShapes(sender.shape, reader.shape, options)) {
      const sides = [
        sender.role === "design" ? designAt : side(sender.role, sender.at),
        reader.role === "design" ? designAt : side(reader.role, reader.at),
      ];
      const held = direction === "request" ? receiverRequest : receiverResponse;
      // The receiver's own shape is shown beside a pair it isn't part of, as what the design and the caller differ from.
      if (held !== undefined && !sides.some((one) => one.side === "receiver")) sides.push(side("receiver", held.at));
      problems.push(problemOf(exchange, direction, found, sender.role, reader.role, sides));
    }
  };

  const request = {
    design: { role: "design" as const, shape: designRequest },
    receiver: { role: "receiver" as const, shape: receiverRequest?.shape, at: receiverRequest?.at },
  };
  const response = {
    design: { role: "design" as const, shape: designResponse },
    receiver: { role: "receiver" as const, shape: receiverResponse?.shape, at: receiverResponse?.at },
  };
  const required = { needs: "required" as const, unread: true };
  compare("request", request.design, request.receiver, required);
  compare("response", response.receiver, response.design, { needs: "required", unread: false });
  for (const call of exchange.calls) {
    const caller = (shape: Shape) => ({ role: "caller" as const, shape, at: call.at });
    // With a designed shape, the call is compared with it, which the receiver is compared with too; else with the receiver.
    compare("request", caller(call.sent), designRequest === undefined ? request.receiver : request.design, required);
    compare("response", designResponse === undefined ? response.receiver : response.design, caller(call.read), {
      needs: "all",
      unread: false,
    });
  }
  const designed = exchange.contract?.version;
  const stated = endpoint?.version;
  if (designed !== undefined && stated !== undefined && versionOf(designed) !== versionOf(stated.value)) {
    problems.push({
      message: `contract ${exchange.from} -> ${exchange.to} ${exchange.route}: the design says version ${designed}, the code ${stated.value}.`,
      file: stated.at.file,
      line: stated.at.line,
      contract: {
        kind: "version",
        from: exchange.from,
        to: exchange.to,
        route: exchange.route,
        direction: "request",
        path: "",
        sides: [designAt, side("receiver", stated.at)],
      },
    });
  }
  return problems;
}

const versionOf = (text: string): string => text.replace(/^v/i, "");

const LABEL: Record<Role, string> = { design: "the design", caller: "the caller", receiver: "the receiver" };

function problemOf(
  exchange: Exchange,
  direction: "request" | "response",
  found: Mismatch,
  sender: Role,
  reader: Role,
  sides: ContractSide[],
): DiffProblem {
  const head = `contract ${exchange.from} -> ${exchange.to} ${exchange.route}: ${direction} field ${found.path}`;
  const message =
    found.kind === "missing"
      ? `${head} is needed by ${LABEL[reader]} but not sent by ${LABEL[sender]}.`
      : found.kind === "unread"
        ? `${head} is sent by ${LABEL[sender]} but not read by ${LABEL[reader]}.`
        : `${head} is ${found.sender} for ${LABEL[sender]} but ${found.reader} for ${LABEL[reader]}.`;
  const first = sides.find((one) => one.line !== undefined);
  const problem: DiffProblem = {
    message,
    contract: {
      kind: found.kind,
      from: exchange.from,
      to: exchange.to,
      route: exchange.route,
      direction,
      path: found.path,
      sides,
    },
  };
  if (first?.file !== undefined) problem.file = first.file;
  if (first?.line !== undefined) problem.line = first.line;
  return problem;
}

/** The state of a designed operation: found when the receiver's endpoint is and some shape was read for it. */
function itemOf(design: Design, scan: Scan, exchange: Exchange): DiffItem {
  const ref = `contract:${exchange.from} ${exchange.to} ${exchange.designed ?? exchange.route}`;
  const service = serviceOf(exchange.to);
  const from = serviceOf(exchange.from);
  const absent = new Set(scan.absent ?? []);
  const repoOf = (id: string | undefined) => (id === undefined ? undefined : design.system.services[id]?.repo);
  const away = [from, service].some((id) => {
    const repo = repoOf(id);
    return repo !== undefined && absent.has(repo);
  });
  const shaped =
    exchange.endpoint?.request !== undefined || exchange.endpoint?.response !== undefined || exchange.calls.length > 0;
  let state: State;
  if (away) state = "unchecked";
  else if (exchange.endpoint !== undefined && shaped) state = "both";
  else if (service === undefined) state = exchange.calls.length > 0 ? "both" : "unchecked";
  else if (exchange.endpoint !== undefined) state = "unchecked";
  else state = scan.services[service]?.checked.includes("route") === true ? "planned" : "unchecked";
  const item: DiffItem = { ref, state };
  const at = exchange.endpoint?.request?.at ?? exchange.endpoint?.response?.at ?? exchange.calls[0]?.at;
  if (at !== undefined) item.evidence = [at];
  return item;
}
