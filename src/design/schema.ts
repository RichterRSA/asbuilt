import { z } from "zod";

/** The format version this code reads and writes. */
export const FORMAT_VERSION = "0.1";

/** A name used as an id (a service, a component) or an endpoint's id: lower case, digits and hyphens. */
export const Id = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,62}$/, "An id is lower case letters, digits and hyphens, starting with a letter.");

export const REF_KINDS = ["service", "external", "datastore", "component", "endpoint", "collection"] as const;
export type RefKind = (typeof REF_KINDS)[number];

/**
 * A collection's real name, as the code uses it: `orders`, `syncLog`, `public.invoices`, or Business Central's
 * `Sales Header`. Any text on one line, without spaces at either end.
 */
const CollectionName = z
  .string()
  .regex(/^\S(?:.*\S)?$/, "A collection name: its real name, without spaces at either end.");

/** `kind:id` for top-level items, `kind:parent/id` for items inside a service or datastore. */
const Ref = z
  .string()
  .regex(
    /^(service|external|datastore):[a-z][a-z0-9-]*$|^(component|endpoint):[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$|^collection:[a-z][a-z0-9-]*\/\S(?:.*\S)?$/,
    "A reference is kind:id (service, external, datastore) or kind:parent/id (component, endpoint, collection).",
  );

const About = z.string().optional();
const Globs = z.array(z.string().min(1)).min(1);
const EnvName = z
  .string()
  .regex(
    /^(?:[A-Za-z_][A-Za-z0-9_]*|\S(?:.*\S)?\.\S(?:.*\S)?)$/,
    "An environment variable name, or a setting as Table.Field, without spaces at either end of either part.",
  );
const Purl = z
  .string()
  .regex(/^pkg:[a-z0-9.+-]+(\/@?[^@\s/]+)+$/, "A package URL without a version, such as pkg:npm/@sendgrid/mail.");

/**
 * An object whose unknown fields are errors, except those starting with `x-`, which belong to tools built on asbuilt.
 */
function item<T extends z.ZodRawShape>(shape: T) {
  return z.looseObject(shape).superRefine((value, ctx) => {
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(shape, key) && !key.startsWith("x-")) {
        // In `{ about: one, two }` YAML reads `two` as a second field, which is easy to miss.
        const hint = key.includes(" ")
          ? " If it is part of a sentence, quote the sentence: inside { } a comma starts a new field."
          : "";
        ctx.addIssue({ code: "custom", message: `Unknown field "${key}".${hint}`, path: [key] });
      }
    }
  });
}

/**
 * How the code names an item: a package, an environment variable or setting, or a host. A service's host hint with
 * `route: true` matches only a call whose path ends in one of the service's routes: an app served on another product's
 * host.
 */
export const Detect = z.array(
  z.union([
    item({ package: Purl }),
    item({ env: EnvName }),
    item({ host: z.string().min(1), route: z.literal(true).optional() }),
  ]),
);

const Repo = item({
  primary: z.boolean().optional(),
  /** Where a checkout of the repo is, from the primary repo's root: `../billing`. */
  path: z.string().min(1).optional(),
  url: z.string().optional(),
  scan: z.boolean().optional(),
  about: About,
});

export const SERVICE_KINDS = [
  "service",
  "function",
  "job",
  "worker",
  "web",
  "cli",
  "library",
  "extension",
  "other",
] as const;

const Service = item({
  kind: z.enum(SERVICE_KINDS),
  paths: Globs,
  repo: Id.optional(),
  name: z.string().optional(),
  detect: Detect.optional(),
  about: About,
});

const External = item({ name: z.string().optional(), detect: Detect.optional(), about: About });

export const DATASTORE_KINDS = ["relational", "document", "key-value", "blob", "queue", "search", "other"] as const;

const Collection = item({ about: About });

const Datastore = item({
  kind: z.enum(DATASTORE_KINDS),
  engine: z.string().optional(),
  /** The outside system the datastore is part of, when it isn't the system's own: another product's database. */
  in: Ref.optional(),
  detect: Detect.optional(),
  collections: z.record(CollectionName, Collection).optional(),
  about: About,
});

const METHOD_NAMES = "(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ANY)";

export const VIA = ["http", "sdk", "driver", "queue", "import", "other"] as const;

/** The types a contract's field may have (see spec/design.md#contracts). */
export const FIELD_TYPES = ["string", "number", "integer", "boolean", "object", "array", "any"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

const TypeText = z
  .string()
  .regex(
    new RegExp(`^(${FIELD_TYPES.join("|")})(\\[\\])?$`),
    `A field's type is one of ${FIELD_TYPES.join(", ")}, or a list of one: string[].`,
  );

/**
 * The fields of a body: field name to a type, a map of the fields of an object, or a list of one such map. A name
 * ending in `?` is an optional field.
 */
export type Fields = { [name: string]: string | Fields | [Fields] };
const FieldName = z
  .string()
  .regex(/^\S(?:.*\S)?$/, "A field name, without spaces at either end.")
  .refine((name) => name !== "?", "A field name before its ?.");
const Fields: z.ZodType<Fields> = z.record(
  FieldName,
  z.union([TypeText, z.lazy(() => Fields), z.lazy(() => z.tuple([Fields]))]),
);

/** A route without wildcards: a contract is for the routes the caller uses. */
const OperationRoute = z
  .string()
  .regex(new RegExp(`^${METHOD_NAMES} /\\S*$`), "An operation is a route: POST /orders/{id}/refund.")
  .refine((route) => !route.includes("*"), "A contract's route has no wildcard.");

const Operation = item({ request: Fields.optional(), response: Fields.optional() }).superRefine((value, ctx) => {
  if (value.request === undefined && value.response === undefined) {
    ctx.addIssue({ code: "custom", message: "An operation has a request, a response, or both." });
  }
});

const Contract = item({
  version: z
    .string()
    .regex(/^\S(?:.*\S)?$/, "A version: text on one line, without spaces at either end.")
    .optional(),
  operations: z.record(OperationRoute, Operation),
  about: About,
});

const Connection = item({
  from: Ref,
  to: Ref,
  via: z.enum(VIA).optional(),
  contract: Contract.optional(),
  about: About,
});

/** An extractor program the repository brings: the command to run, without a shell, and its options. */
const ExtractorProgram = item({
  run: z.array(z.string().min(1)).min(1),
  options: z.record(z.string(), z.unknown()).optional(),
  about: About,
});

export const SystemFile = item({
  asbuilt: z.literal(FORMAT_VERSION),
  system: Id,
  about: About,
  repos: z.record(Id, Repo).optional(),
  ignore: Globs.optional(),
  services: z.record(Id, Service),
  externals: z.record(Id, External).optional(),
  datastores: z.record(Id, Datastore).optional(),
  connections: z.array(Connection).optional(),
  extractors: z.record(Id, ExtractorProgram).optional(),
});
export type SystemFile = z.infer<typeof SystemFile>;

const Route = z
  .string()
  .regex(new RegExp(`^${METHOD_NAMES} /\\S*$`), "A route is a method (or ANY) and a path: POST /orders/{id}/refund.")
  .refine(
    (route) => route.split("/").every((segment) => !segment.includes("*") || segment === "*" || segment === "**"),
    "A wildcard is a whole path segment: * for one segment, ** for any number.",
  );

/**
 * An action: its name as the code gives it (an exported function, a page action), or `file#name` when two files have
 * the same name. A name or file may hold spaces, but not `#`, nor a space at either end.
 */
const Action = z
  .string()
  .regex(
    /^([^\s#](?:[^#]*[^\s#])?#)?[^\s#](?:[^#]*[^\s#])?$/,
    "An action is a name, or file#name: src/app/login/actions.ts#login.",
  );

export const AUTH = ["none", "user", "service", "signature", "key", "other"] as const;
/** What delivers the messages a topic endpoint handles (see spec/design.md). */
export const SOURCES = ["queue", "pubsub", "stream", "storage", "database", "event", "other"] as const;
export const TRIGGERS = ["route", "schedule", "topic", "action"] as const;
/** The kinds of auth a role can narrow. */
const ROLE_AUTH: readonly string[] = ["user", "service"];

const Endpoint = item({
  id: Id.optional(),
  route: Route.optional(),
  schedule: z.string().min(1).optional(),
  topic: z.string().min(1).optional(),
  action: Action.optional(),
  cron: z.string().optional(),
  once: z.boolean().optional(),
  source: z.enum(SOURCES).optional(),
  component: Id,
  auth: z.enum(AUTH).optional(),
  role: Id.optional(),
  about: About,
}).superRefine((value, ctx) => {
  const given = TRIGGERS.filter((trigger) => value[trigger] !== undefined);
  if (given.length !== 1) {
    ctx.addIssue({ code: "custom", message: "An endpoint has exactly one trigger: route, schedule, topic or action." });
  }
  if (value.source !== undefined && value.topic === undefined) {
    ctx.addIssue({ code: "custom", message: "Only a topic has a source.", path: ["source"] });
  }
  if (value.once !== undefined && value.schedule === undefined) {
    ctx.addIssue({ code: "custom", message: "Only a schedule runs once.", path: ["once"] });
  }
  if (value.once === true && value.cron !== undefined) {
    ctx.addIssue({ code: "custom", message: "A schedule that runs once has no cron.", path: ["once"] });
  }
  if (value.role !== undefined && (value.auth === undefined || !ROLE_AUTH.includes(value.auth))) {
    ctx.addIssue({ code: "custom", message: "A role needs auth: user or auth: service.", path: ["role"] });
  }
});

const Component = item({ paths: Globs, about: About });

export const ServiceFile = item({
  components: z.record(Id, Component).optional(),
  endpoints: z.array(Endpoint).optional(),
  connections: z.array(Connection).optional(),
});
export type ServiceFile = z.infer<typeof ServiceFile>;
export type Connection = z.infer<typeof Connection>;
export type Contract = z.infer<typeof Contract>;
export type Operation = z.infer<typeof Operation>;
export type Endpoint = z.infer<typeof Endpoint>;
export type Detect = z.infer<typeof Detect>;
export type ExtractorProgram = z.infer<typeof ExtractorProgram>;
