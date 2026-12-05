import type { Fact } from "../facts/fact.ts";
import { pageActions } from "./al/actions.ts";
import { apiRoutes } from "./al/api.ts";
import { type App, findApps, ownPackage, packageFacts } from "./al/app.ts";
import { type Access, type Ref, readCode } from "./al/code.ts";
import { eventSubscribers } from "./al/events.ts";
import { entityShape, type PageField, pageFields, tableFields } from "./al/fields.ts";
import { type AlObject, readObjects } from "./al/objects.ts";
import { alParser, field, identifierOf, lineOf, walk } from "./al/parse.ts";
import type { Coverage, Extracted, ExtractInput, Extractor, Store } from "./extractor.ts";

/** Microsoft's Base Application: where every table an app doesn't define is taken to be. */
export const BASE_TABLES: Store = { package: "pkg:generic/microsoft/base-application" };

/** An object the app defines; `line` is where it starts, `run` where a codeunit's `OnRun` trigger does. */
type Defined = { kind: string; name: string; file: string; temporary: boolean; line: number; run?: number };

/** An API page and the routes of it that carry its entity. */
type Api = { fields: PageField[]; table: string; routes: Fact[] };

type Read = {
  defined: Defined[];
  facts: Fact[];
  accesses: Access[];
  refs: Ref[];
  apis: Api[];
  /** The fields of each table the app defines or extends, by the table's name in lower case. */
  tables: Map<string, Map<string, string | undefined>>;
};

/** An app's files, read: what each object says, before names are matched across files. */
async function readApp(input: ExtractInput, app: App, warnings: string[]): Promise<Read> {
  const parse = await alParser();
  const read: Read = { defined: [], facts: [], accesses: [], refs: [], apis: [], tables: new Map() };
  for (const file of app.files) {
    const parsed = parse(await input.read(file));
    try {
      if (parsed.root.hasError) {
        const error = parsed.root.descendantsOfType("ERROR")[0];
        warnings.push(
          `${file}:${error === undefined ? 1 : lineOf(error)}: AL the parser couldn't read; its facts may be missing.`,
        );
      }
      for (const object of readObjects(parsed.root)) readObject(file, object, read, warnings);
    } finally {
      parsed.free();
    }
  }
  return read;
}

function readObject(file: string, object: AlObject, read: Read, warnings: string[]): void {
  const temporary = object.props.get("tabletype")?.text.toLowerCase() === "temporary";
  const run = [...walk(object.body)].find(
    (node) => node.type === "trigger_declaration" && identifierOf(field(node, "name"))?.toLowerCase() === "onrun",
  );
  read.defined.push({
    kind: object.kind,
    name: object.name,
    file,
    temporary,
    line: object.line,
    ...(object.kind === "codeunit" && run !== undefined ? { run: lineOf(run) } : {}),
  });
  const api = apiRoutes(file, object, warnings);
  if (api.length > 0) {
    const table = (object.props.get("sourcetable")?.text ?? "").replace(/^"|"$/g, "").toLowerCase();
    const routes = api.filter((fact) => fact.fact === "route" && fact.handler === object.name);
    read.apis.push({ fields: pageFields(object), table, routes });
  }
  if (object.kind === "table" || object.kind === "tableextension") {
    const name = (object.base ?? object.name).toLowerCase();
    read.tables.set(name, new Map([...(read.tables.get(name) ?? []), ...tableFields(object)]));
  }
  read.facts.push(...api, ...eventSubscribers(file, object, warnings), ...pageActions(file, object));
  const code = readCode({ file, object, warnings });
  read.facts.push(...code.facts);
  read.accesses.push(...code.accesses);
  read.refs.push(...code.refs);
}

/**
 * The shapes of an API page's routes: the body of one entity, typed from the page's source table, and the list of them
 * OData wraps a collection in. A route that is a collection read answers with the list, the others with the entity;
 * a body sent to create or change one is the entity's fields, none required.
 */
function shapeApis(read: Read): void {
  for (const { fields, table: name, routes } of read.apis) {
    if (fields.length === 0) continue;
    const table = read.tables.get(name);
    const entity = entityShape(fields, table, { required: true });
    const list = {
      type: "object",
      properties: { "@odata.context": { type: "string" }, value: { type: "array", items: entity } },
      required: ["value"],
    };
    for (const fact of routes) {
      if (fact.fact !== "route") continue;
      const collection = !fact.path.endsWith("({id})");
      if (fact.method === "GET") fact.response = collection ? list : entity;
      if (fact.method === "POST" || fact.method === "PATCH") {
        fact.request = entityShape(fields, table, { required: false });
        fact.response = entity;
      }
    }
  }
}

/**
 * `data` facts: a table the app defines is in the app's own package, any other in the base application's. Without a
 * package for the app, its own tables give nothing.
 */
function dataFacts(read: Read, own: Store | undefined, manifest: string, warnings: string[]): Fact[] {
  const tables = new Map(read.defined.filter((d) => d.kind === "table").map((d) => [d.name.toLowerCase(), d]));
  const facts: Fact[] = [];
  for (const { table, op, verb, fields, at } of read.accesses) {
    const defined = tables.get(table.toLowerCase());
    if (defined?.temporary === true) continue;
    const store = defined === undefined ? BASE_TABLES : own;
    if (store === undefined) {
      const note = `${manifest}:1: no publisher and name, so the tables the app defines aren't reported.`;
      if (!warnings.includes(note)) warnings.push(note);
      continue;
    }
    facts.push({
      fact: "data",
      store,
      collection: defined?.name ?? table,
      op,
      ...(verb === undefined ? {} : { verb }),
      ...(fields === undefined ? {} : { fields }),
      at,
    });
  }
  return facts;
}

/**
 * A schedule is where its handler is: when the codeunit a schedule runs is in the app, the schedule is at that
 * codeunit's `OnRun` trigger, or its declaration without one. Otherwise it stays where the schedule is registered.
 */
function scheduleFacts(read: Read): Fact[] {
  const codeunits = new Map(read.defined.filter((d) => d.kind === "codeunit").map((d) => [d.name.toLowerCase(), d]));
  return read.facts.map((fact) => {
    if (fact.fact !== "schedule" || fact.handler === undefined) return fact;
    const handler = codeunits.get(fact.handler.toLowerCase());
    return handler === undefined ? fact : { ...fact, at: { file: handler.file, line: handler.run ?? handler.line } };
  });
}

/** An `import` for the first reference from a file to each other file of the app that declares what it refers to. */
function importFacts(read: Read): Fact[] {
  const files = new Map(read.defined.map((d) => [`${d.kind}\u0000${d.name.toLowerCase()}`, d.file]));
  const seen = new Set<string>();
  const facts: Fact[] = [];
  for (const { kind, name, at } of read.refs) {
    const to = files.get(`${kind}\u0000${name.toLowerCase()}`);
    if (to === undefined || to === at.file || seen.has(`${at.file}\u0000${to}`)) continue;
    seen.add(`${at.file}\u0000${to}`);
    facts.push({ fact: "import", to, at });
  }
  return facts;
}

async function extract(input: ExtractInput): Promise<Extracted> {
  const facts = new Map<string, Fact>();
  const covers: Coverage[] = [];
  const warnings: string[] = [];
  for (const app of findApps(input.files)) {
    const read = await readApp(input, app, warnings);
    shapeApis(read);
    const manifest = input.files.includes(`${app.dir}app.json`) ? await input.read(`${app.dir}app.json`) : "";
    const purl = ownPackage(manifest);
    const own: Store | undefined = purl === undefined ? undefined : { package: purl };
    for (const fact of [
      ...scheduleFacts(read),
      ...dataFacts(read, own, `${app.dir}app.json`, warnings),
      ...importFacts(read),
      ...packageFacts(app, manifest, warnings),
    ]) {
      facts.set(JSON.stringify(fact), fact);
    }
    for (const kind of ["route", "subscribe", "schedule", "http", "action", "import", "package"] as const) {
      covers.push({ kind, root: app.dir });
    }
    for (const store of own === undefined ? [BASE_TABLES] : [own, BASE_TABLES])
      covers.push({ kind: "data", root: app.dir, store });
  }
  return { facts: [...facts.values()], covers, warnings };
}

/** Business Central extensions in AL: an `app.json` and the `.al` files under it (see spec/facts.md). */
export const al: Extractor = { id: "al", extract };
