import { posix } from "node:path";
import { z } from "zod";
import type { Fact } from "../facts/fact.ts";
import {
  authOf,
  designRoute,
  type Options,
  type OutputKind,
  publishFact,
  subscribeFact,
  type TriggerKind,
} from "./azure-functions-common.ts";
import type { ExtractInput } from "./extractor.ts";

/**
 * The v3 programming model: a folder per function, named for it, with a `function.json` of `bindings`. Each binding
 * is read as its v4 twin is (see azure-functions.ts), with the v3 defaults: `authLevel` is `function`, and a missing
 * `methods` is every method (`ANY`). A binding of another kind, or `disabled`, gives nothing.
 */
const FunctionJson = z.object({
  bindings: z.array(z.record(z.string(), z.unknown())).default([]),
});

/** A `function.json` of a trigger, by the binding type: the kind of trigger it is read as. */
const TRIGGERS: Record<string, TriggerKind> = {
  queueTrigger: "storageQueue",
  blobTrigger: "storageBlob",
  eventHubTrigger: "eventHub",
  cosmosDBTrigger: "cosmosDB",
};

const OUTPUTS: Record<string, OutputKind> = { queue: "storageQueue", eventHub: "eventHub" };

export async function functionJson(input: ExtractInput, file: string, prefix: string | undefined): Promise<Fact[]> {
  const raw = await input.read(file);
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return [];
  }
  const parsed = FunctionJson.safeParse(json);
  if (!parsed.success) return [];
  const name = posix.basename(posix.dirname(file));
  const facts: Fact[] = [];
  let from = 0;
  for (const binding of parsed.data.bindings) {
    const type = binding.type;
    if (typeof type !== "string") continue;
    // The binding's own line: the next place its type is written.
    const offset = raw.indexOf(JSON.stringify(type), from);
    if (offset !== -1) from = offset + 1;
    const line = raw.slice(0, Math.max(offset, 0)).split("\n").length;
    const at = { file, line };
    const get: Options = (key) => {
      const value = binding[key];
      return value === undefined ? undefined : typeof value === "string" ? value : null;
    };
    const fact = bindingFact(type, binding, get, { name, prefix, at });
    if (fact !== undefined) facts.push(...fact);
  }
  return facts;
}

type Context = { name: string; prefix: string | undefined; at: { file: string; line: number } };

function bindingFact(type: string, binding: Record<string, unknown>, get: Options, ctx: Context): Fact[] | undefined {
  if (binding.disabled === true) return undefined;
  const direction = binding.direction;
  if (direction === "out") return publication(type, get, ctx);
  if (direction !== "in") return undefined;
  if (type === "httpTrigger") return http(binding, get, ctx);
  if (type === "timerTrigger") {
    const cron = get("schedule");
    return [
      { fact: "schedule", name: ctx.name, ...(typeof cron === "string" ? { cron } : {}), once: false, at: ctx.at },
    ];
  }
  const kind = type === "serviceBusTrigger" ? serviceBus(get) : TRIGGERS[type];
  const fact = kind === undefined ? undefined : subscribeFact(kind, get, ctx.at);
  return fact === undefined ? undefined : [fact];
}

/** A Service Bus binding is a queue's, or a topic's when it names one. */
function serviceBus(get: Options): "serviceBusQueue" | "serviceBusTopic" {
  return get("topicName") === undefined ? "serviceBusQueue" : "serviceBusTopic";
}

function publication(type: string, get: Options, ctx: Context): Fact[] | undefined {
  const kind = type === "serviceBus" ? serviceBus(get) : OUTPUTS[type];
  const fact = kind === undefined ? undefined : publishFact(kind, get, ctx.at);
  return fact === undefined ? undefined : [fact];
}

function http(binding: Record<string, unknown>, get: Options, ctx: Context): Fact[] {
  const written = get("route");
  const route = written === undefined ? ctx.name : written;
  if (ctx.prefix === undefined || route === null || route === "") return [];
  const listed = binding.methods;
  let methods: string[] = ["ANY"];
  if (listed !== undefined) {
    if (!Array.isArray(listed) || !listed.every((method) => typeof method === "string")) return [];
    methods = listed.map((method: string) => method.toUpperCase());
  }
  const level = get("authLevel");
  const auth = level === null ? undefined : authOf(level ?? "function");
  const path = designRoute(ctx.prefix, route);
  return methods.map((method) => ({
    fact: "route",
    method,
    path,
    ...(auth === undefined ? {} : { auth }),
    at: ctx.at,
  }));
}
