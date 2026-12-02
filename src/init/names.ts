import { slug, suffixed } from "../design/ids.ts";

/** Text as an id; `fallback` when it has no letters or digits to make one of. */
export function idOf(text: string, fallback: string): string {
  return /[a-z0-9]/i.test(text) ? slug(text) : fallback;
}

/** `wanted`, or the first of `wanted-2`, `wanted-3`, … that isn't taken. The id is added to `taken`. */
export function unique(wanted: string, taken: Set<string>): string {
  let id = wanted;
  for (let n = 2; taken.has(id); n++) id = suffixed(wanted, String(n));
  taken.add(id);
  return id;
}

type Endings = readonly (readonly string[])[];

const STORE_ENDINGS: Endings = [
  ["connection", "string"],
  ["conn", "str"],
  ["database", "url"],
  ["db", "url"],
  ["connection"],
  ["conn"],
  ["url"],
  ["uri"],
  ["dsn"],
];

const URL_ENDINGS: Endings = [
  ["base", "url"],
  ["api", "url"],
  ["base", "uri"],
  ["url"],
  ["uri"],
  ["endpoint"],
  ["host"],
];

/**
 * An id from an environment variable (or, for `Table.Field`, the field): its words without the first ending that
 * names its kind, unless nothing would be left.
 */
function fromEnv(name: string, endings: Endings): string {
  const field = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;
  const words = idOf(field, "x").split("-");
  for (const ending of endings) {
    const cut = words.length - ending.length;
    if (cut > 0 && ending.every((word, i) => words[cut + i] === word)) return words.slice(0, cut).join("-");
  }
  return words.join("-");
}

/** Settings a platform defines, whose names say little of what they hold, with the id of what they connect to. */
const WELL_KNOWN_STORES: Record<string, string> = {
  // The storage account an Azure Functions app runs on: its queues, blobs and timers' state.
  AzureWebJobsStorage: "function-storage",
};

/** A datastore's id from the environment variable that holds its connection: `ORDERS_DB_URL` is `orders`. */
export function storeIdFromEnv(name: string): string {
  return WELL_KNOWN_STORES[name] ?? fromEnv(name, STORE_ENDINGS);
}

/** An external's id from the environment variable that holds its URL: `PAYMENTS_BASE_URL` is `payments`. */
export function externalIdFromEnv(name: string): string {
  return fromEnv(name, URL_ENDINGS);
}

/** A package URL's name and, for one with a scope, the scope: `pkg:npm/@azure/cosmos` is `cosmos` in `@azure`. */
export function purlParts(purl: string): { type: string; scope?: string; name: string } {
  const [type = "", ...rest] = purl.replace(/^pkg:/, "").split("/");
  const name = rest.at(-1) ?? "";
  const scope = rest.length > 1 ? rest[rest.length - 2] : undefined;
  return scope === undefined ? { type, name } : { type, scope, name };
}

/** Names too general to say what a package is without its scope: `@prisma/client`. */
const GENERIC = new Set(["client", "sdk", "core", "cli", "lib", "node", "js"]);

/** A datastore's id from the package of its client; an AL app's tables are `<app>-tables`. */
export function storeIdFromPackage(purl: string): string {
  const { type, scope, name } = purlParts(purl);
  if (type === "generic") return idOf(`${name}-tables`, "tables");
  const base = scope !== undefined && GENERIC.has(name) ? scope.replace(/^@/, "") : name;
  return idOf(base, "store");
}

/** An external's id from the name of the package it is detected by (an AL app's dependency). */
export function externalIdFromPackage(purl: string): string {
  return idOf(purlParts(purl).name, "dependency");
}

const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "ac", "edu", "or", "ne"]);

/** Cloud platforms whose hosts name the service in the label before theirs: `cognitiveservices.azure.com`. */
const PLATFORMS = new Set([
  "azure",
  "microsoft",
  "amazonaws",
  "googleapis",
  "cloudfunctions",
  "appspot",
  "azurewebsites",
  "herokuapp",
  "vercel",
  "netlify",
]);

/** Labels that name no service, only a kind of host: `www.googleapis.com` is Google's, not `www`'s. */
const GENERIC_LABELS = new Set(["www", "api"]);

/**
 * An external's id from a host: the main label of its registrable domain, so `api.stripe.com` is `stripe`; on a cloud
 * platform's domain, the label before it, so `vision.cognitiveservices.azure.com` is `cognitiveservices`, unless that
 * label is `www` or `api`, which leave the platform's (`www.googleapis.com` is `googleapis`).
 */
export function externalIdFromHost(host: string): string {
  const labels = host.toLowerCase().split(".");
  if (labels.length < 2 || labels.every((label) => /^\d+$/.test(label))) return idOf(host, "host");
  return idOf(labels[siteStart(labels)] ?? host, "host");
}

/**
 * The part of a host that names its system: `github.com` for `api.github.com`, and `cognitiveservices.azure.com` for
 * `vision.cognitiveservices.azure.com`.
 */
export function siteOf(host: string): string {
  const labels = host.toLowerCase().split(".");
  if (labels.length < 2 || labels.every((label) => /^\d+$/.test(label))) return host.toLowerCase();
  return labels.slice(siteStart(labels)).join(".");
}

/** Where in a host's labels the one that names its system is (see `externalIdFromHost`). */
function siteStart(labels: readonly string[]): number {
  let at = labels.length - 2;
  if (at > 0 && SECOND_LEVEL.has(labels[at] ?? "")) at--;
  if (at > 0 && PLATFORMS.has(labels[at] ?? "") && !GENERIC_LABELS.has(labels[at - 1] ?? "")) at--;
  return at;
}

/** A service's id from the folder of its root (`apps/api/` is `api`), or for the repository's root, `rootName`. */
export function serviceId(root: string, rootName: string): string {
  const folder = root.replace(/\/$/, "").split("/").at(-1);
  return idOf(folder === undefined || folder === "" ? rootName : folder, "app");
}

/** A package's name without its scope: `@acme/api` is `api`. */
export function bareName(name: string): string {
  return name.replace(/^@[^/]+\//, "");
}
