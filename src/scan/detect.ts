import type { Design } from "../design/check.ts";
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
    return host !== undefined && "host" in hint && typeof hint.host === "string" && hostMatches(hint.host, host);
  });
}

/**
 * What an outbound fact reaches, as references: the externals and other services whose detect hints match it. An
 * outbound URL to a host nothing matches is a provisional external, `external:~host:<host>`.
 */
export function targetsOf(design: Design, fact: OutboundFact, from: string): string[] {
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
