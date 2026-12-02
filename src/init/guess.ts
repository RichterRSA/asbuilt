import type { Detect, SOURCES } from "../design/schema.ts";
import { purlParts } from "./names.ts";

export type ServiceKind = "service" | "function" | "extension" | "web";
export type DatastoreKind = "relational" | "document" | "key-value" | "blob" | "queue" | "search" | "other";
export type Via = "http" | "sdk" | "driver" | "queue" | "import" | "other";

/** What kind of service an app is, from which extractors found facts in it: the first of function, extension, web. */
export function serviceKind(extractors: ReadonlySet<string>): ServiceKind {
  if (extractors.has("azure-functions") || extractors.has("python-azure-functions")) return "function";
  if (extractors.has("al")) return "extension";
  if (extractors.has("nextjs")) return "web";
  return "service";
}

const RELATIONAL = new Set([
  "@prisma/client",
  "prisma",
  "kysely",
  "pg",
  "postgres",
  "mysql",
  "mysql2",
  "mssql",
  "tedious",
  "better-sqlite3",
  "sqlite3",
  "knex",
  "typeorm",
  "sequelize",
  "drizzle-orm",
  "psycopg",
  "psycopg2",
  "pymysql",
  "pyodbc",
  "sqlalchemy",
  "asyncpg",
  "aiomysql",
]);
const DOCUMENT = new Set([
  "mongodb",
  "mongoose",
  "@azure/cosmos",
  "azure-cosmos",
  "pymongo",
  "motor",
  "firebase-admin",
]);
const KEY_VALUE = new Set(["@azure/data-tables", "azure-data-tables", "redis", "ioredis", "@aws-sdk/client-dynamodb"]);
const BLOB = new Set(["@azure/storage-blob", "azure-storage-blob"]);
const QUEUE = new Set([
  "@azure/storage-queue",
  "azure-storage-queue",
  "@azure/service-bus",
  "azure-servicebus",
  "@azure/event-hubs",
  "azure-eventhub",
  "amqplib",
  "kafkajs",
  "bullmq",
]);
const SEARCH = new Set(["@elastic/elasticsearch", "elasticsearch", "@azure/search-documents"]);

/** The package's name as the lists above have it: scope and name for npm, the name otherwise. */
function packageName(purl: string): string {
  const { type, scope, name } = purlParts(purl);
  return type === "npm" && scope !== undefined ? `${scope}/${name}` : name;
}

/** What kind of datastore a client package is the client of; `other` for one not known. */
export function storeKindFromPackage(purl: string): DatastoreKind {
  const { type } = purlParts(purl);
  // An AL app's tables are in the tenant's SQL database.
  if (type === "generic") return "relational";
  const name = packageName(purl);
  if (RELATIONAL.has(name)) return "relational";
  if (DOCUMENT.has(name)) return "document";
  if (KEY_VALUE.has(name)) return "key-value";
  if (BLOB.has(name)) return "blob";
  if (QUEUE.has(name)) return "queue";
  if (SEARCH.has(name)) return "search";
  return "other";
}

/** What kind of datastore a client named only by an environment variable is, from how messages are sent to it. */
export function storeKindFromSources(sources: ReadonlySet<(typeof SOURCES)[number] | undefined>): DatastoreKind {
  if ([...sources].some((source) => source === "queue" || source === "pubsub" || source === "stream")) return "queue";
  if (sources.has("storage")) return "blob";
  if (sources.has("database")) return "document";
  return "other";
}

/** How a connection to an external is made: through the SDK of a package, by HTTP, or by neither. */
export function viaOfExternal(detect: Detect | undefined): Via {
  const hints = detect ?? [];
  if (hints.some((hint) => "host" in hint || "env" in hint)) return "http";
  const packages = hints.flatMap((hint) =>
    "package" in hint && typeof hint.package === "string" ? [hint.package] : [],
  );
  if (packages.length > 0 && packages.every((purl) => purlParts(purl).type !== "generic")) return "sdk";
  return "other";
}
