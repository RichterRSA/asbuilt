import { z } from "zod";
import type { Fact } from "../facts/fact.ts";
import type { ExtractInput, Store } from "./extractor.ts";

/**
 * What the Node.js v4 model (`app.*` in code) and the v3 model (`function.json`) share: how a binding's options
 * become a route, a subscription or a publication.
 */

/** An option's text: `undefined` when it isn't written, `null` when it isn't a string the code states. */
export type Option = string | null | undefined;
export type Options = (key: string) => Option;

export type TriggerKind =
  | "storageQueue"
  | "serviceBusQueue"
  | "serviceBusTopic"
  | "eventHub"
  | "storageBlob"
  | "cosmosDB";
export type OutputKind = "storageQueue" | "serviceBusQueue" | "serviceBusTopic" | "eventHub";

type Source = Extract<Fact, { fact: "subscribe" }>["source"];

/** The keys naming the queue, topic, hub, container or path, what delivers it, and whether the host's storage is the default. */
const TRIGGERS: Record<TriggerKind, { names: string[]; source: Source; storage: boolean }> = {
  storageQueue: { names: ["queueName"], source: "queue", storage: true },
  serviceBusQueue: { names: ["queueName"], source: "queue", storage: false },
  serviceBusTopic: { names: ["topicName"], source: "pubsub", storage: false },
  eventHub: { names: ["eventHubName"], source: "stream", storage: false },
  storageBlob: { names: ["path"], source: "storage", storage: true },
  cosmosDB: { names: ["containerName", "collectionName"], source: "database", storage: false },
};

const OUTPUTS: Record<OutputKind, { names: string[]; storage: boolean }> = {
  storageQueue: { names: ["queueName"], storage: true },
  serviceBusQueue: { names: ["queueName"], storage: false },
  serviceBusTopic: { names: ["topicName"], storage: false },
  eventHub: { names: ["eventHubName"], storage: false },
};

/** The app setting that holds the host's own storage connection; storage bindings with none use it. */
export const HOST_STORAGE = "AzureWebJobsStorage";

export type At = { file: string; line: number };

/** The value of the app setting `name`, as a design writes it. */
export function setting(name: string): string {
  return `\${${name}}`;
}

/** A binding's text with each `%Name%` expression, the app setting it is read from, written as `${Name}`. */
export function settingsIn(text: string): string {
  return text.replace(/%([^%\s]+)%/g, (_, name: string) => setting(name));
}

function nameOf(names: readonly string[], get: Options): string | undefined {
  for (const key of names) {
    const value = get(key);
    if (typeof value === "string" && value !== "") return settingsIn(value);
  }
  return undefined;
}

/** A timer's schedule: a cron, or `${Name}` for one read from an app setting. */
export function cronOf(get: Options): string | undefined {
  const cron = get("schedule");
  return typeof cron === "string" ? settingsIn(cron) : undefined;
}

function storeOf(storage: boolean, get: Options): Store | undefined {
  const connection = get("connection");
  // A connection read from the environment in code names no setting the host would read.
  if (typeof connection === "string" && connection.startsWith("${")) return undefined;
  if (typeof connection === "string" && connection !== "") return { env: connection };
  // No connection, or an empty one, is the host's own storage; a connection the code doesn't state says nothing.
  return storage && (connection === undefined || connection === "") ? { env: HOST_STORAGE } : undefined;
}

export function subscribeFact(kind: TriggerKind, get: Options, at: At, handler?: string): Fact | undefined {
  const spec = TRIGGERS[kind];
  const topic = nameOf(spec.names, get);
  if (topic === undefined) return undefined;
  const store = storeOf(spec.storage, get);
  return {
    fact: "subscribe",
    topic,
    source: spec.source,
    ...(store === undefined ? {} : { store }),
    ...(handler === undefined ? {} : { handler }),
    at,
  };
}

export function publishFact(kind: OutputKind, get: Options, at: At): Fact | undefined {
  const spec = OUTPUTS[kind];
  const topic = nameOf(spec.names, get);
  if (topic === undefined) return undefined;
  const store = storeOf(spec.storage, get);
  return { fact: "publish", topic, ...(store === undefined ? {} : { store }), at };
}

/** `none` for anonymous, `key` for the function and admin levels; anything else says nothing. */
export function authOf(level: string): "none" | "key" | undefined {
  if (level === "anonymous") return "none";
  if (level === "function" || level === "admin") return "key";
  return undefined;
}

/**
 * The prefix and a route template as one design path. A parameter keeps only its name: `{id:int}`, `{id?}` and
 * `{id=7}` are `{id}`, and a catch-all `{*rest}` is `{...rest}`. Braces inside a constraint, as in `regex(^\d{3}$)`,
 * stay inside it.
 */
export function designRoute(prefix: string, route: string): string {
  const trim = (text: string) => text.replace(/^\/+|\/+$/g, "");
  const joined = [trim(prefix), trim(route)].filter((part) => part !== "").join("/");
  return `/${parameters(joined)}`;
}

function parameters(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const char = text[i] ?? "";
    if (char !== "{") {
      out += char;
      continue;
    }
    let depth = 1;
    let j = i + 1;
    while (j < text.length && depth > 0) {
      if (text[j] === "{") depth++;
      else if (text[j] === "}") depth--;
      j++;
    }
    const inner = text.slice(i + 1, depth === 0 ? j - 1 : text.length);
    const match = /^(\*?)([A-Za-z_]\w*)/.exec(inner);
    out += match === null ? text.slice(i, j) : match[1] === "*" ? `{...${match[2]}}` : `{${match[2]}}`;
    i = j - 1;
  }
  return out;
}

const HostJson = z.object({
  extensions: z.object({ http: z.object({ routePrefix: z.unknown().optional() }).optional() }).optional(),
});

/**
 * The prefix of a package's HTTP routes: `extensions.http.routePrefix` of its `host.json` (possibly `""`), else `api`,
 * the host's default. `undefined` when the file sets one that isn't a string, since then the routes can't be written.
 */
export async function routePrefix(input: ExtractInput, dir: string): Promise<string | undefined> {
  const file = `${dir}host.json`;
  if (!input.files.includes(file)) return "api";
  let json: unknown;
  try {
    json = JSON.parse(await input.read(file));
  } catch {
    return "api";
  }
  const parsed = HostJson.safeParse(json);
  const prefix = parsed.success ? parsed.data.extensions?.http?.routePrefix : undefined;
  if (prefix === undefined) return "api";
  return typeof prefix === "string" ? prefix : undefined;
}
