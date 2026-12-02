import type { Fact } from "../facts/fact.ts";
import { apiRoutes } from "./al/api.ts";
import { type App, findApps, packageFacts } from "./al/app.ts";
import { type Access, type Ref, readCode } from "./al/code.ts";
import { eventSubscribers } from "./al/events.ts";
import { type AlObject, readObjects } from "./al/objects.ts";
import { alParser, lineOf } from "./al/parse.ts";
import type { Coverage, Extracted, ExtractInput, Extractor, Store } from "./extractor.ts";

/** The tables an app defines, and every other table it uses: the base application's and its dependencies'. */
export const OWN_TABLES: Store = { package: "pkg:generic/business-central/extension-tables" };
export const BASE_TABLES: Store = { package: "pkg:generic/business-central/base-application" };

type Defined = { kind: string; name: string; file: string; temporary: boolean };

type Read = { defined: Defined[]; facts: Fact[]; accesses: Access[]; refs: Ref[] };

/** An app's files, read: what each object says, before names are matched across files. */
async function readApp(input: ExtractInput, app: App, warnings: string[]): Promise<Read> {
  const parse = await alParser();
  const read: Read = { defined: [], facts: [], accesses: [], refs: [] };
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
  read.defined.push({ kind: object.kind, name: object.name, file, temporary });
  read.facts.push(...apiRoutes(file, object, warnings), ...eventSubscribers(file, object, warnings));
  const code = readCode({ file, object, warnings });
  read.facts.push(...code.facts);
  read.accesses.push(...code.accesses);
  read.refs.push(...code.refs);
}

/** `data` facts: a table the app defines is in the app's own store, any other in the base application's. */
function dataFacts(read: Read): Fact[] {
  const tables = new Map(read.defined.filter((d) => d.kind === "table").map((d) => [d.name.toLowerCase(), d]));
  const facts: Fact[] = [];
  for (const { table, op, at } of read.accesses) {
    const own = tables.get(table.toLowerCase());
    if (own?.temporary === true) continue;
    facts.push({
      fact: "data",
      store: own === undefined ? BASE_TABLES : OWN_TABLES,
      collection: own?.name ?? table,
      op,
      at,
    });
  }
  return facts;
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
    const manifest = input.files.includes(`${app.dir}app.json`) ? await input.read(`${app.dir}app.json`) : "";
    for (const fact of [
      ...read.facts,
      ...dataFacts(read),
      ...importFacts(read),
      ...packageFacts(app, manifest, warnings),
    ]) {
      facts.set(JSON.stringify(fact), fact);
    }
    for (const kind of ["route", "subscribe", "schedule", "import", "package"] as const) {
      covers.push({ kind, root: app.dir });
    }
    for (const store of [OWN_TABLES, BASE_TABLES]) covers.push({ kind: "data", root: app.dir, store });
  }
  return { facts: [...facts.values()], covers, warnings };
}

/** Business Central extensions in AL: an `app.json` and the `.al` files under it (see spec/facts.md). */
export const al: Extractor = { id: "al", extract };
