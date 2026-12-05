import type { DataOp, Fact } from "../../facts/fact.ts";
import { withCallShapes } from "./call-shapes.ts";
import { argumentsOf, dotted, fieldOf, lineOf, type Node } from "./parse.ts";
import { assignmentOf, type Cls, type FileIndex, type Fn, walkScope } from "./scope.ts";
import { append, type Ctx, nameOf, type Url, urlOf } from "./value.ts";

/**
 * What a name stands for when it holds a client: an HTTP session, or an Azure SDK client for tables, blobs or queues.
 * A client is followed from where it is made (`TableClient.from_connection_string(…)`, `service.get_table_client("t")`)
 * through locals, `with … as`, `self.x` attributes of the class and properties that return them, to the calls made on it.
 */
export type Kind = "http" | "tables" | "table" | "blobs" | "container" | "blob" | "queues" | "queue";

/** `name` is a table, container or queue; for `http`, `base` is the URL its relative paths are under. */
export type Client = { kind: Kind; name?: string | undefined; base?: Url | undefined; made: Made };
type Made = { line: number; used: boolean };

export const TABLES = "pkg:pypi/azure-data-tables";
export const BLOBS = "pkg:pypi/azure-storage-blob";
export const QUEUES = "pkg:pypi/azure-storage-queue";

/** What makes a client: the class (or function), and for a class, `from_connection_string` makes one too. */
const MAKERS: Record<string, { kind: Kind; name?: { keyword: string; position: number } }> = {
  "azure.data.tables.TableServiceClient": { kind: "tables" },
  "azure.data.tables.TableClient": { kind: "table", name: { keyword: "table_name", position: 1 } },
  "azure.storage.blob.BlobServiceClient": { kind: "blobs" },
  "azure.storage.blob.ContainerClient": { kind: "container", name: { keyword: "container_name", position: 1 } },
  "azure.storage.blob.BlobClient": { kind: "blob", name: { keyword: "container_name", position: 1 } },
  "azure.storage.queue.QueueServiceClient": { kind: "queues" },
  "azure.storage.queue.QueueClient": { kind: "queue", name: { keyword: "queue_name", position: 1 } },
  "requests.Session": { kind: "http" },
  "requests.session": { kind: "http" },
  "httpx.Client": { kind: "http" },
  "httpx.AsyncClient": { kind: "http" },
  "aiohttp.ClientSession": { kind: "http" },
};

/** What a service client's methods make: the client's kind, and the parameter naming it. */
const FROM_SERVICE: Record<string, Record<string, { kind: Kind; keyword: string }>> = {
  tables: {
    create_table_if_not_exists: { kind: "table", keyword: "table_name" },
    create_table: { kind: "table", keyword: "table_name" },
    get_table_client: { kind: "table", keyword: "table_name" },
  },
  blobs: {
    get_container_client: { kind: "container", keyword: "container" },
    create_container: { kind: "container", keyword: "name" },
  },
  queues: {
    get_queue_client: { kind: "queue", keyword: "queue" },
    create_queue: { kind: "queue", keyword: "name" },
  },
};

const TABLE_OPS: Record<string, DataOp> = {
  create_entity: "write",
  upsert_entity: "write",
  update_entity: "write",
  submit_transaction: "write",
  get_entity: "read",
  query_entities: "read",
  list_entities: "read",
  delete_entity: "delete",
};

const TABLE_VERBS: Record<string, string> = {
  create_entity: "insert",
  upsert_entity: "upsert",
  update_entity: "update",
  submit_transaction: "write",
  delete_entity: "delete",
};

const BLOB_OPS: Record<string, DataOp> = {
  upload_blob: "write",
  set_blob_metadata: "write",
  set_http_headers: "write",
  start_copy_from_url: "write",
  stage_block: "write",
  commit_block_list: "write",
  append_block: "write",
  download_blob: "read",
  get_blob_properties: "read",
  get_blob_tags: "read",
  exists: "read",
  list_blobs: "read",
  list_blob_names: "read",
  walk_blobs: "read",
  find_blobs_by_tags: "read",
  delete_blob: "delete",
  delete_blobs: "delete",
};

const BLOB_VERBS: Record<string, string> = {
  upload_blob: "upload",
  delete_blob: "delete",
  delete_blobs: "delete",
};

const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);
const MODULES = new Set(["requests", "httpx"]);

/** The state of the walk over a file: what the names hold, and the clients made. */
type State = {
  index: FileIndex;
  locals: Map<Fn, Map<string, Client>>;
  attrs: Map<Cls, Map<string, Client>>;
  made: Map<string, Client>;
  facts: Fact[];
  emit: boolean;
};

/** The facts a file's HTTP calls, table and blob operations and queue sends give. */
export function clientFacts(index: FileIndex): Fact[] {
  const state: State = { index, locals: new Map(), attrs: new Map(), made: new Map(), facts: [], emit: false };
  // The first walk finds what the attributes hold, which a method may use before another assigns them.
  for (const emit of [false, true]) {
    state.emit = emit;
    for (const fn of index.fns) visitFn(state, fn);
  }
  // A table or container made and never used in a way the extractor knows is still a place the code reaches.
  for (const client of state.made.values()) {
    const store = client.kind === "table" ? TABLES : client.kind === "container" ? BLOBS : undefined;
    if (store !== undefined && client.name !== undefined && !client.made.used) {
      state.facts.push({
        fact: "data",
        store: { package: store },
        collection: client.name,
        at: { file: index.parsed.file, line: client.made.line },
      });
    }
  }
  return state.facts;
}

function visitFn(state: State, fn: Fn): void {
  const locals = new Map<string, Client>();
  state.locals.set(fn, locals);
  const body = fn.node.kind() === "function_definition" ? fieldOf(fn.node, "body") : fn.node;
  if (body === undefined) return;
  const ctx: Ctx = { index: state.index, fn };
  walkScope(body, (node) => {
    const assigned = assignmentOf(node);
    if (assigned !== undefined) {
      const client = clientOf(state, ctx, assigned.value, 0);
      if (client === undefined) return;
      const { target } = assigned;
      if (target.kind() === "identifier") locals.set(target.text(), client);
      else if (target.kind() === "attribute" && fn.cls !== undefined) {
        const object = fieldOf(target, "object");
        const name = fieldOf(target, "attribute")?.text();
        if (name !== undefined && object?.kind() === "identifier" && object.text() === fn.self) {
          const map = state.attrs.get(fn.cls) ?? new Map<string, Client>();
          state.attrs.set(fn.cls, map);
          map.set(name, client);
        }
      }
    } else if (node.kind() === "call" && state.emit) call(state, ctx, node);
  });
}

const key = (node: Node) => `${node.range().start.line}:${node.range().start.column}`;

/** The argument a parameter names, by keyword or position. */
function arg(call: Node, keyword: string, position: number | undefined): Node | undefined {
  const args = argumentsOf(call);
  return args.keyword.get(keyword) ?? (position === undefined ? undefined : args.positional[position]);
}

/** The client an expression holds, when it is one the extractor follows. */
function clientOf(state: State, ctx: Ctx, node: Node | undefined, depth: number): Client | undefined {
  if (node === undefined || depth > 5) return undefined;
  const kind = node.kind();
  if (kind === "parenthesized_expression" || kind === "await") {
    return clientOf(
      state,
      ctx,
      node.children().find((child) => child.isNamed()),
      depth + 1,
    );
  }
  if (kind === "identifier")
    return state.locals.get(ctx.fn)?.get(node.text()) ?? state.locals.get(state.index.top)?.get(node.text());
  if (kind === "attribute") return attributeClient(state, ctx, node, depth);
  if (kind !== "call") return undefined;
  const cached = state.made.get(key(node));
  if (cached !== undefined) return cached;
  const made = makeClient(state, ctx, node, depth);
  if (made !== undefined) state.made.set(key(node), made);
  return made;
}

/** `self.x`, or a property of the class that returns a client. */
function attributeClient(state: State, ctx: Ctx, node: Node, depth: number): Client | undefined {
  const object = fieldOf(node, "object");
  const name = fieldOf(node, "attribute")?.text();
  const cls = ctx.fn.cls;
  if (object?.kind() !== "identifier" || object.text() !== ctx.fn.self || cls === undefined || name === undefined)
    return undefined;
  const held = state.attrs.get(cls)?.get(name);
  if (held !== undefined) return held;
  const method = cls.methods.get(name);
  if (method === undefined || !method.property) return undefined;
  const returned = method.returns.length === 1 ? method.returns[0] : undefined;
  return clientOf(state, { index: state.index, fn: method }, returned, depth + 1);
}

function makeClient(state: State, ctx: Ctx, node: Node, depth: number): Client | undefined {
  const callee = fieldOf(node, "function");
  const path = dotted(state.index.parsed, callee)?.replace(/\.aio\b/, "");
  const made: Made = { line: lineOf(node), used: false };
  const maker = path === undefined ? undefined : MAKERS[path.replace(/\.from_connection_string$/, "")];
  if (maker !== undefined) {
    const named = maker.name === undefined ? undefined : arg(node, maker.name.keyword, maker.name.position);
    const base = maker.kind === "http" ? arg(node, "base_url", undefined) : undefined;
    const baseUrl = urlOf(ctx, base);
    return { kind: maker.kind, name: nameOf(ctx, named), ...(baseUrl === undefined ? {} : { base: baseUrl }), made };
  }
  if (callee?.kind() !== "attribute") return undefined;
  const owner = clientOf(state, ctx, fieldOf(callee, "object"), depth + 1);
  const method = fieldOf(callee, "attribute")?.text() ?? "";
  if (owner === undefined) return undefined;
  const fromService = FROM_SERVICE[owner.kind]?.[method];
  if (fromService !== undefined) {
    return { kind: fromService.kind, name: nameOf(ctx, arg(node, fromService.keyword, 0)), made };
  }
  if (method === "get_blob_client" && (owner.kind === "container" || owner.kind === "blobs")) {
    owner.made.used = true;
    const container = owner.kind === "container" ? owner.name : nameOf(ctx, arg(node, "container", 0));
    return { kind: "blob", name: container, made };
  }
  return undefined;
}

/** A call that is an operation of a client: an HTTP request, a table or blob operation, a queue send. */
function call(state: State, ctx: Ctx, node: Node): void {
  const callee = fieldOf(node, "function");
  const file = state.index.parsed.file;
  const at = { file, line: lineOf(node) };
  const path = dotted(state.index.parsed, callee);
  if (path !== undefined) {
    const [module, method] = [path.split(".")[0] ?? "", path.split(".").slice(1).join(".")];
    if (
      MODULES.has(module) &&
      (HTTP_METHODS.has(method) || method === "request" || method === (module === "httpx" ? "stream" : "")) &&
      path.split(".").length === 2
    ) {
      const fact = httpFact(ctx, node, method, undefined);
      if (fact !== undefined) state.facts.push(...withCallShapes(ctx, node, fact));
      else state.facts.push({ fact: "unread", kind: "http", detail: `${path}(...)`, reason: "dynamic", at });
      return;
    }
    if (path === "urllib.request.urlopen" || path === "urllib.request.Request") {
      const args = argumentsOf(node);
      const data = args.keyword.get("data") ?? args.positional[1];
      const given = urlOf(ctx, args.keyword.get("url") ?? args.positional[0]);
      const explicit = urlOf(ctx, args.keyword.get("method"));
      const method =
        explicit !== undefined && "literal" in explicit
          ? explicit.literal.toUpperCase()
          : data === undefined
            ? "GET"
            : "POST";
      if (given !== undefined) push(state, { fact: "http", method, url: given, at });
      else state.facts.push({ fact: "unread", kind: "http", detail: `${path}(...)`, reason: "dynamic", at });
      return;
    }
  }
  if (callee?.kind() !== "attribute") return;
  const owner = clientOf(state, ctx, fieldOf(callee, "object"), 0);
  const method = fieldOf(callee, "attribute")?.text() ?? "";
  if (owner === undefined) return;
  if (owner.kind === "http") {
    if (HTTP_METHODS.has(method) || method === "request" || method === "stream") {
      owner.made.used = true;
      const fact = httpFact(ctx, node, method, owner);
      if (fact !== undefined) state.facts.push(...withCallShapes(ctx, node, fact));
      else state.facts.push({ fact: "unread", kind: "http", detail: `${callee.text()}(...)`, reason: "dynamic", at });
    }
    return;
  }
  const op =
    owner.kind === "table"
      ? TABLE_OPS[method]
      : owner.kind === "container" || owner.kind === "blob"
        ? BLOB_OPS[method]
        : undefined;
  const verb = owner.kind === "table" ? TABLE_VERBS[method] : BLOB_VERBS[method];
  if (op !== undefined) {
    owner.made.used = true;
    if (owner.name !== undefined) {
      const store = owner.kind === "table" ? TABLES : BLOBS;
      state.facts.push({
        fact: "data",
        store: { package: store },
        collection: owner.name,
        op,
        ...(verb !== undefined ? { verb } : {}),
        at,
      });
    }
  } else if (owner.kind === "queue" && method === "send_message") {
    owner.made.used = true;
    if (owner.name !== undefined)
      state.facts.push({ fact: "publish", topic: owner.name, store: { package: QUEUES }, at });
  }
}

const push = (state: State, fact: Fact | undefined): void => {
  if (fact !== undefined) state.facts.push(fact);
};

const ABSOLUTE = /^[a-z][a-z0-9+.-]*:\/\//i;

/** The `http` fact of a call of `get`, `post`, … (or `request(method, url)`) on a module or a session. */
function httpFact(ctx: Ctx, node: Node, method: string, client: Client | undefined): Fact | undefined {
  const by = method === "request" || method === "stream";
  const args = argumentsOf(node);
  const verb = by ? urlOf(ctx, args.keyword.get("method") ?? args.positional[0]) : { literal: method };
  const given = urlOf(ctx, args.keyword.get("url") ?? args.positional[by ? 1 : 0]);
  let url = given;
  if (client?.base !== undefined && (given === undefined || ("literal" in given && !ABSOLUTE.test(given.literal)))) {
    const rest = given === undefined ? "" : given.literal.startsWith("/") ? given.literal : `/${given.literal}`;
    url = append(client.base, rest);
  }
  if (url === undefined) return undefined;
  const upper = verb !== undefined && "literal" in verb ? verb.literal.toUpperCase() : undefined;
  return {
    fact: "http",
    ...(upper === undefined || upper.includes("{}") ? {} : { method: upper }),
    url,
    at: { file: ctx.index.parsed.file, line: lineOf(node) },
  };
}
