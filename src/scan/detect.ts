import type { Design } from "../design/check.ts";
import { callEndsInRoute } from "../design/routes.ts";
import type { Detect } from "../design/schema.ts";
import type { FactOf } from "../facts/fact.ts";

/** A fact that may name something outside its own service: a package, an outbound URL, an environment variable. */
export type OutboundFact = FactOf<"package" | "http" | "env">;

/** The host of a URL the code has literally (`{}` where it doesn't), or undefined for a relative or local one. */
export function hostOf(literal: string): string | undefined {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(literal)) return undefined;
  let host: string;
  try {
    // What follows the first unknown part can't be the host's: `https://api.example.com{}` is a path after it.
    host = new URL(literal.split("{}")[0] ?? "").hostname;
  } catch {
    return undefined;
  }
  // A name of one label (`http://sp/…`) is a placeholder or a machine on the local network, not a system to name.
  if (host === "" || !host.includes(".") || host.endsWith(".localhost")) return undefined;
  if (/^127\.|^0\.0\.0\.0$|^\[?::1\]?$/.test(host)) return undefined;
  return host;
}

/** The path of a URL the code has literally: what follows its scheme and host. */
export function pathOf(literal: string): string {
  return literal.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, "");
}

/** Whether a host matches a hint: the same name, or for `*.example.com` any name ending `.example.com`. */
export function hostMatches(hint: string, host: string): boolean {
  if (hint.startsWith("*.")) return host.endsWith(hint.slice(1));
  return hint === host;
}

/** Whether one of an item's detect hints matches a fact. */
export function detectsFact(detect: Detect | undefined, fact: OutboundFact): boolean {
  return (detect ?? []).some((hint) => {
    if (fact.fact === "package") return "package" in hint && hint.package === fact.package;
    if (fact.fact === "env") return "env" in hint && hint.env === fact.name;
    const { url } = fact;
    if ("env" in url) return "env" in hint && hint.env === url.env;
    const host = typeof url.literal === "string" ? hostOf(url.literal) : undefined;
    // A route hint is matched with its service's routes: see `routedServices`.
    if (!("host" in hint) || typeof hint.host !== "string" || hint.route === true) return false;
    return host !== undefined && hostMatches(hint.host, host);
  });
}

/**
 * The services a call reaches by a `route: true` hint: its host matches the hint, and its path ends in one of the
 * service's routes.
 */
function routedServices(design: Design, fact: OutboundFact, from: string): string[] {
  if (fact.fact !== "http" || !("literal" in fact.url)) return [];
  const host = hostOf(fact.url.literal);
  if (host === undefined) return [];
  const path = pathOf(fact.url.literal);
  return Object.entries(design.system.services)
    .filter(([id, service]) => {
      if (id === from) return false;
      const hinted = (service.detect ?? []).some(
        (hint) =>
          "host" in hint && typeof hint.host === "string" && hint.route === true && hostMatches(hint.host, host),
      );
      if (!hinted) return false;
      return (design.services[id]?.endpoints ?? []).some(
        (endpoint) => endpoint.route !== undefined && callEndsInRoute(endpoint.route, fact.method, path),
      );
    })
    .map(([id]) => `service:${id}`);
}

/**
 * What an outbound fact reaches, as references: the services whose route hints match it, else the externals and other
 * services whose detect hints match it. An outbound URL to a host nothing matches is a provisional external, `external:~host:<host>`.
 */
export function targetsOf(design: Design, fact: OutboundFact, from: string): string[] {
  // A call a route hint matches is the routed service's, though another item's hint names its host too.
  const routed = routedServices(design, fact, from);
  if (routed.length > 0) return routed;
  const targets: string[] = [];
  for (const [id, external] of Object.entries(design.system.externals ?? {})) {
    if (detectsFact(external.detect, fact)) targets.push(`external:${id}`);
  }
  for (const [id, service] of Object.entries(design.system.services)) {
    if (id !== from && detectsFact(service.detect, fact)) targets.push(`service:${id}`);
  }
  if (targets.length === 0 && fact.fact === "http" && "literal" in fact.url) {
    const host = hostOf(fact.url.literal);
    if (host !== undefined) targets.push(`external:~host:${host}`);
  }
  return targets;
}

/** Whether the code was looked at for what an item's detect hints name: some kind of fact a hint could match. */
export function detectKinds(detect: Detect | undefined): ("package" | "http" | "env")[] {
  const kinds = new Set<"package" | "http" | "env">();
  for (const hint of detect ?? []) {
    if ("package" in hint) kinds.add("package");
    if ("host" in hint) kinds.add("http");
    if ("env" in hint) kinds.add("env").add("http");
  }
  return [...kinds];
}
