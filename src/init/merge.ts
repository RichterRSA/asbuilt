import type { Design } from "../design/check.ts";
import { callEndsInRoute } from "../design/routes.ts";
import type { Detect, SystemFile } from "../design/schema.ts";
import type { Coverage } from "../extract/extractor.ts";
import type { Fact } from "../facts/fact.ts";
import { hostOf, pathOf } from "../scan/detect.ts";
import { placement } from "../scan/place.ts";
import { underRepo } from "../scan/repos.ts";
import { type Drafted, drawConnections } from "./draft.ts";
import { unique } from "./names.ts";

/** One repo's part of a draft of several: its extraction, and its items drafted alone (`draftItems`). */
export type RepoDraft = {
  id: string;
  /** Where it is from the primary repo's root; undefined for the primary repo, the first. */
  path?: string;
  files: string[];
  facts: Fact[];
  covers: Coverage[];
  drafted: Drafted;
};

type External = NonNullable<SystemFile["externals"]>[string];
type Datastore = NonNullable<SystemFile["datastores"]>[string];

/**
 * One design of several repos' drafts (see spec/init.md): each service tagged with its repo, externals and datastores
 * of the same id made one, a call from one repo whose path ends in a route of another's service drawn to that service,
 * and every connection drawn over the code of all of them.
 */
export function mergeDrafts(repos: readonly RepoDraft[]): Drafted {
  const skipped: string[] = [];
  const system: SystemFile = {
    asbuilt: "0.1",
    system: repos[0]?.drafted.design.system.system ?? "system",
    repos: {},
    services: {},
  };
  const design: Design = { system, services: {} };
  const services = new Set<string>();
  const externals: Record<string, External> = {};
  const datastores: Record<string, Datastore> = {};
  const stores = new Set<string>();
  const files: string[] = [];
  const facts: Fact[] = [];
  const covers: Coverage[] = [];

  repos.forEach((repo, index) => {
    const own = repo.drafted.design;
    if (system.repos !== undefined) {
      system.repos[repo.id] = index === 0 || repo.path === undefined ? { primary: true } : { path: repo.path };
    }
    skipped.push(...repo.drafted.skipped.map((line) => `${repo.id}: ${line}`));
    for (const [id, service] of Object.entries(own.system.services)) {
      const merged = unique(id, services);
      const { kind, paths, ...rest } = service;
      system.services[merged] = { kind, paths, repo: repo.id, ...rest };
      const { connections: _drawnAgain, ...file } = own.services[id] ?? {};
      design.services[merged] = file;
    }
    for (const [id, external] of Object.entries(own.system.externals ?? {})) {
      externals[id] = mergeExternal(externals[id], external);
    }
    for (const [id, datastore] of Object.entries(own.system.datastores ?? {})) {
      const existing = datastores[id];
      if (existing !== undefined && existing.kind === datastore.kind) {
        datastores[id] = mergeDatastore(existing, datastore);
      } else {
        datastores[unique(id, stores)] = datastore;
      }
    }
    const found = index === 0 ? repo : underRepo(repo.id, repo);
    files.push(...found.files);
    facts.push(...found.facts);
    covers.push(...found.covers);
  });

  if (Object.keys(externals).length > 0) system.externals = sorted(externals);
  if (Object.keys(datastores).length > 0) system.datastores = sorted(datastores);
  linkRepos(design, facts);
  skipped.push(...drawConnections(design, files, facts, covers));
  return { design, skipped };
}

/**
 * Draws calls between repos: an HTTP call whose path ends in a route of a service of another repo reaches that
 * service. Its URL's setting becomes the service's `env` hint, and leaves the external that had it; a host becomes a
 * `route: true` hint, since the host may serve more than the service (another product's API, say).
 */
function linkRepos(design: Design, facts: readonly Fact[]): void {
  const { system } = design;
  const { place } = placement(design);
  const moved = new Set<string>();
  for (const fact of facts) {
    if (fact.fact !== "http") continue;
    const from = place(fact.at.file);
    if (from === undefined) continue;
    const repo = system.services[from.service]?.repo;
    const { url } = fact;
    const path = "env" in url ? url.path : pathOf(url.literal);
    const host = "literal" in url ? hostOf(url.literal) : undefined;
    if (path === undefined || ("literal" in url && host === undefined)) continue;
    for (const [id, service] of Object.entries(system.services)) {
      if (service.repo === repo) continue;
      const routes = (design.services[id]?.endpoints ?? []).flatMap((e) => (e.route === undefined ? [] : [e.route]));
      if (!routes.some((route) => callEndsInRoute(route, fact.method, path))) continue;
      const hint: Detect[number] = "env" in url ? { env: url.env } : { host: host ?? "", route: true };
      service.detect = withHint(service.detect, hint);
      if ("env" in url) moved.add(url.env);
    }
  }
  // An external that only named a setting now a service's is gone, unless a datastore is part of it.
  for (const [id, external] of Object.entries(system.externals ?? {})) {
    if (external.detect === undefined) continue;
    const kept = external.detect.filter(
      (hint) => !("env" in hint && typeof hint.env === "string" && moved.has(hint.env)),
    );
    if (kept.length === external.detect.length) continue;
    const owns = Object.values(system.datastores ?? {}).some((datastore) => datastore.in === `external:${id}`);
    if (kept.length > 0) external.detect = kept;
    else if (external.name !== undefined || owns) delete external.detect;
    else delete system.externals?.[id];
  }
  if (system.externals !== undefined && Object.keys(system.externals).length === 0) delete system.externals;
}

function mergeExternal(existing: External | undefined, external: External): External {
  if (existing === undefined) return external;
  const merged: External = {};
  const name = existing.name ?? external.name;
  if (name !== undefined) merged.name = name;
  const detect = joinHints(existing.detect, external.detect);
  if (detect !== undefined) merged.detect = detect;
  return merged;
}

function mergeDatastore(existing: Datastore, datastore: Datastore): Datastore {
  const merged: Datastore = { kind: existing.kind };
  const engine = existing.engine ?? datastore.engine;
  if (engine !== undefined) merged.engine = engine;
  const owner = existing.in ?? datastore.in;
  if (owner !== undefined) merged.in = owner;
  const detect = joinHints(existing.detect, datastore.detect);
  if (detect !== undefined) merged.detect = detect;
  const collections = { ...existing.collections, ...datastore.collections };
  if (Object.keys(collections).length > 0) merged.collections = sorted(collections);
  return merged;
}

function joinHints(a: Detect | undefined, b: Detect | undefined): Detect | undefined {
  if (a === undefined) return b;
  return (b ?? []).reduce(withHint, a);
}

function withHint(detect: Detect | undefined, hint: Detect[number]): Detect {
  const hints = detect ?? [];
  const key = JSON.stringify(hint);
  return hints.some((other) => JSON.stringify(other) === key) ? hints : [...hints, hint];
}

function sorted<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
