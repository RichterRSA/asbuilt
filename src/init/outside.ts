import type { Detect, SOURCES, SystemFile } from "../design/schema.ts";
import type { Fact } from "../facts/fact.ts";
import { hostOf } from "../scan/detect.ts";
import { type DatastoreKind, storeKindFromPackage, storeKindFromSources } from "./guess.ts";
import {
  externalIdFromEnv,
  externalIdFromHost,
  externalIdFromPackage,
  idOf,
  storeIdFromEnv,
  storeIdFromPackage,
  unique,
} from "./names.ts";
import { sdkForHost } from "./sdk-hosts.ts";
import { sdkExternal } from "./sdks.ts";

type Source = (typeof SOURCES)[number];
type Externals = NonNullable<SystemFile["externals"]>;
type Datastores = NonNullable<SystemFile["datastores"]>;

/** `services`: detect hints for services of the system that the code reaches by a URL from an environment variable. */
export type Outside = {
  externals?: Externals;
  datastores?: Datastores;
  services: Record<string, Detect>;
  skipped: string[];
};

/** The platform an AL app runs in, whose tenant database holds its tables. */
const BUSINESS_CENTRAL = "business-central";
const BUSINESS_CENTRAL_NAME = "Microsoft Dynamics 365 Business Central";
/** Apps Microsoft publishes (System Application, Base Application, …) are part of Business Central itself. */
const MICROSOFT_APPS = "pkg:generic/microsoft/";

const COLLECTION = /^\S(?:.*\S)?$/;

/**
 * What the code reaches outside itself, as externals and datastores:
 * - a datastore for each client the `data`, `publish` and `subscribe` facts name, with the collections they use;
 * - an external for each host the code calls, each environment variable it builds a URL from, each package that is
 *   the SDK of a known service (see `sdkExternal`), and each AL app it depends on.
 * An AL app's tables, and the base application's, are in Business Central. A URL from an environment variable named
 * for one of the system's own services (`API_BASE_URL` for `api`) reaches that service, not an external.
 */
export function draftOutside(facts: readonly Fact[], serviceIds: readonly string[] = []): Outside {
  const skipped: string[] = [];

  // Datastores, keyed by their client: `package:<purl>` or `env:<name>`.
  const stores = new Map<
    string,
    { detect: Detect; collections: Set<string>; sources: Set<Source | undefined>; kinds: Set<string> }
  >();
  for (const fact of facts) {
    if (fact.fact !== "data" && fact.fact !== "publish" && fact.fact !== "subscribe") continue;
    if (fact.store === undefined) continue;
    const key = "package" in fact.store ? `package:${fact.store.package}` : `env:${fact.store.env}`;
    const detect: Detect = "package" in fact.store ? [{ package: fact.store.package }] : [{ env: fact.store.env }];
    const store = stores.get(key) ?? { detect, collections: new Set(), sources: new Set(), kinds: new Set() };
    stores.set(key, store);
    const name = fact.fact === "data" ? fact.collection : fact.topic;
    if (COLLECTION.test(name)) store.collections.add(name);
    else skipped.push(`${fact.at.file}:${fact.at.line}: "${name}" can't be a collection's name.`);
    store.kinds.add(fact.fact);
    if (fact.fact === "subscribe") store.sources.add(fact.source);
    if (fact.fact === "publish") store.sources.add("queue");
  }

  const externals: Externals = {};
  const claimed = new Set<string>();
  const datastores: Datastores = {};
  const storeIds = new Set<string>();
  const inBusinessCentral = [...stores.keys()].some((key) => key.startsWith("package:pkg:generic/"));
  if (inBusinessCentral) {
    claimed.add(BUSINESS_CENTRAL);
    externals[BUSINESS_CENTRAL] = { name: BUSINESS_CENTRAL_NAME };
  }
  for (const key of [...stores.keys()].sort()) {
    const store = stores.get(key);
    if (store === undefined) continue;
    const client = key.slice(key.indexOf(":") + 1);
    const isPackage = key.startsWith("package:");
    const id = unique(isPackage ? storeIdFromPackage(client) : storeIdFromEnv(client), storeIds);
    let kind: DatastoreKind = isPackage ? storeKindFromPackage(client) : "other";
    if (kind === "other") kind = storeKindFromSources(store.sources);
    if (kind === "other" && !isPackage && store.kinds.size > 0 && !store.kinds.has("data")) kind = "queue";
    const datastore: Datastores[string] = { kind };
    if (isPackage && client.startsWith("pkg:generic/")) datastore.in = `external:${BUSINESS_CENTRAL}`;
    datastore.detect = store.detect;
    if (store.collections.size > 0) {
      datastore.collections = Object.fromEntries([...store.collections].sort().map((name) => [name, {}]));
    }
    datastores[id] = datastore;
  }

  // Externals, by who claims an id first: SDKs, then dependencies, hosts and environment variables.
  const packages = new Set<string>();
  const hosts = new Set<string>();
  const envs = new Set<string>();
  for (const fact of facts) {
    if (fact.fact === "package") packages.add(fact.package);
    if (fact.fact !== "http") continue;
    if ("env" in fact.url) envs.add(fact.url.env);
    else {
      const host = hostOf(fact.url.literal);
      if (host !== undefined) hosts.add(host);
    }
  }
  const sdks = new Map<string, string[]>();
  const dependencies: string[] = [];
  for (const purl of [...packages].sort()) {
    const sdk = sdkExternal(purl);
    if (sdk !== undefined) sdks.set(sdk, [...(sdks.get(sdk) ?? []), purl]);
    else if (purl.startsWith("pkg:generic/")) dependencies.push(purl);
  }
  for (const [id, purls] of [...sdks].sort(([a], [b]) => (a < b ? -1 : 1))) {
    externals[unique(id, claimed)] = { detect: purls.map((purl) => ({ package: purl })) };
  }
  for (const purl of dependencies) {
    if (purl.startsWith(MICROSOFT_APPS)) {
      claimed.add(BUSINESS_CENTRAL);
      const platform = externals[BUSINESS_CENTRAL] ?? { name: BUSINESS_CENTRAL_NAME };
      platform.detect = [...(platform.detect ?? []), { package: purl }];
      externals[BUSINESS_CENTRAL] = platform;
    } else externals[unique(externalIdFromPackage(purl), claimed)] = { detect: [{ package: purl }] };
  }
  // A host a listed service answers on is that service's, whether its SDK made the external or not.
  const byHost: string[] = [];
  for (const host of [...hosts].sort()) {
    const service = sdkForHost(host);
    if (service === undefined) {
      byHost.push(host);
      continue;
    }
    claimed.add(service);
    const found = externals[service] ?? {};
    found.detect = [...(found.detect ?? []), { host }];
    externals[service] = found;
  }
  for (const host of byHost) {
    const wanted = externalIdFromHost(host);
    const id = claimed.has(wanted) ? unique(idOf(host, "host"), claimed) : unique(wanted, claimed);
    externals[id] = { detect: [{ host }] };
  }
  const services: Record<string, Detect> = {};
  for (const env of [...envs].sort()) {
    const wanted = externalIdFromEnv(env);
    if (serviceIds.includes(wanted)) services[wanted] = [...(services[wanted] ?? []), { env }];
    else externals[unique(wanted, claimed)] = { detect: [{ env }] };
  }

  const result: Outside = { services, skipped };
  if (Object.keys(externals).length > 0) result.externals = sorted(externals);
  if (Object.keys(datastores).length > 0) result.datastores = sorted(datastores);
  return result;
}

function sorted<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
