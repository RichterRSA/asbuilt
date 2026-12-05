import { z } from "zod";
import { AUTH, SOURCES } from "../design/schema.ts";

/**
 * Facts: what extractors report about code (see spec/facts.md). The schemas check what an extractor program writes;
 * built-in extractors produce the same objects directly.
 */

export const FACTS_PROTOCOL = "asbuilt-facts/0.1";

const At = z.object({
  file: z.string().min(1),
  line: z.int().min(1),
  endLine: z.int().min(1).optional(),
});

const Store = z.union([z.object({ package: z.string() }), z.object({ env: z.string() })]);

const Url = z.union([z.object({ literal: z.string() }), z.object({ env: z.string(), path: z.string().optional() })]);

/** The shape of a JSON body, as a JSON Schema in the subset of spec/facts.md#shapes. */
const JsonSchema = z.record(z.string(), z.unknown());

const bodies = {
  route: {
    method: z.string(),
    path: z.string(),
    handler: z.string().optional(),
    auth: z.enum(AUTH).optional(),
    version: z.string().optional(),
    request: JsonSchema.optional(),
    response: JsonSchema.optional(),
  },
  schedule: {
    name: z.string(),
    cron: z.string().optional(),
    once: z.boolean().optional(),
    handler: z.string().optional(),
  },
  subscribe: {
    topic: z.string(),
    source: z.enum(SOURCES).optional(),
    store: Store.optional(),
    handler: z.string().optional(),
  },
  action: { name: z.string(), file: z.string() },
  publish: { topic: z.string(), store: Store.optional() },
  package: { package: z.string() },
  http: { method: z.string().optional(), url: Url, sent: JsonSchema.optional(), read: JsonSchema.optional() },
  env: { name: z.string() },
  data: {
    store: Store,
    collection: z.string(),
    op: z.enum(["read", "write", "delete", "index"]).optional(),
    verb: z.string().optional(),
    fields: z
      .object({
        read: z.array(z.string()).optional(),
        write: z.array(z.string()).optional(),
        filter: z.array(z.string()).optional(),
      })
      .optional(),
  },
  import: { to: z.string() },
  unread: {
    kind: z.enum(["route", "schedule", "subscribe", "action", "publish", "http", "data", "import", "shape"]),
    detail: z.string(),
    reason: z.string().optional(),
    fn: z.string().optional(),
    param: z.string().optional(),
  },
} as const;

export type FactKind = keyof typeof bodies;
export const COVERAGE_KINDS = [
  "route",
  "schedule",
  "subscribe",
  "action",
  "publish",
  "package",
  "http",
  "env",
  "data",
  "import",
] as const satisfies readonly FactKind[];

export const FACT_KINDS = [...COVERAGE_KINDS, "unread"] as const satisfies readonly FactKind[];

function fact<K extends FactKind>(kind: K) {
  return z.looseObject({ fact: z.literal(kind), at: At, by: z.string().optional(), ...bodies[kind] });
}

export const Fact = z.discriminatedUnion("fact", [
  fact("route"),
  fact("schedule"),
  fact("subscribe"),
  fact("action"),
  fact("publish"),
  fact("package"),
  fact("http"),
  fact("env"),
  fact("data"),
  fact("import"),
  fact("unread"),
]);

/** A coverage line: where an extractor looked for a kind of fact (see spec/facts.md). */
export const CoverageLine = z.object({
  covers: z.object({ kind: z.enum(COVERAGE_KINDS), root: z.string(), store: Store.optional() }),
});

/** One line of an extractor program's output: a fact or a coverage line. */
export const OutputLine = z.union([Fact, CoverageLine]);

/** A fact as an extractor makes it; the core fills in `by`. */
export type Fact = z.infer<typeof Fact>;
export type FactOf<K extends FactKind> = Extract<Fact, { fact: K }>;
export type At = z.infer<typeof At>;
export type DataOp = NonNullable<FactOf<"data">["op"]>;

/** Facts in a fixed order, whatever order the extractors found them in. */
export function sortFacts(facts: Fact[]): Fact[] {
  const key = (fact: Fact) =>
    `${fact.at.file}\u0000${String(fact.at.line).padStart(8, "0")}\u0000${JSON.stringify(fact)}`;
  return facts
    .map((fact) => [key(fact), fact] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, fact]) => fact);
}
