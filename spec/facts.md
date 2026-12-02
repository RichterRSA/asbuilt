# Extractors and facts

Version 0.1, draft.

An **extractor** reads code in one language or framework and reports **facts**: small, local observations such as
"this file registers `POST /orders`" or "this line calls `collection('orders')`". Extractors know nothing about the
design. The core turns facts into a scan and compares it with the design (see [scan.md](scan.md)).

Keeping extractors this small is what makes new languages cheap: an extractor only has to find things, never decide
what they mean.

## Kinds of extractor

1. **Built-in.** Shipped with asbuilt for common stacks.
2. **Programs.** Any executable that speaks the protocol below, written in whatever suits the language: Python's `ast`,
   Roslyn for C#, ts-morph for TypeScript. A design declares the programs its repository brings, under `extractors`
   in `system.yaml` (see [design.md](design.md#fields)).
3. **Rules** (planned, not built yet). ast-grep rules in YAML, each mapping a pattern's captures to a fact. ast-grep
   parses many languages via tree-sitter, so most framework support would need rules only.

## The protocol

The core starts the program in the repository's root and writes one JSON object to its standard input:

```json
{
  "protocol": "asbuilt-facts/0.1",
  "root": "/abs/path/to/repo",
  "repo": "shop",
  "files": ["api/src/routes/orders.ts", "api/src/db/orders.ts"],
  "options": {}
}
```

`files` lists the files to read, relative to `root` (an extractor may ignore files it doesn't understand). `repo` is the
primary repo's id, or the system's when the design lists no repos. `options` is the extractor's `options` from the
design, passed through untouched.

The program writes facts to standard output as JSON Lines, one fact per line, and exits 0. It also writes, for each
kind of fact it looked for, a coverage line `{"covers":{"kind":"route","root":"web/"}}`: the kind, the folder it looked
in (`""` for the whole repository), and for `data`, `publish` and `subscribe` optionally the `store` it reads. Coverage is what lets the diff tell
"not in the code" from "nothing looked" (see [scan.md](scan.md)). A root names a folder, so `web` is read as `web/`.
Standard error is a log for people. A non-zero exit fails the scan, naming the extractor, and so does a line that
isn't a fact or a coverage line, a fact about a file the program wasn't given, or more than 256 MB of output. The core
ignores fact kinds it doesn't know, with a warning, so newer extractors work with older cores.

[`schema/facts.schema.json`](../schema/facts.schema.json) is the JSON Schema for one line of output, a fact or a
coverage line, for checking a program in its own tests. It knows this version's kinds of fact only; the core itself
skips an unknown kind with a warning, as above.

The core can't see inside a program, so keeping it deterministic (below) is the program's part of the bargain.

## Facts

Every fact has:

| Field | Meaning |
| --- | --- |
| `fact` | Its kind (below) |
| `at` | `{ file, line, endLine? }`: where it is, `file` relative to the root, lines from 1 |
| `by` | The extractor's id; for a program, the core sets it to the id the design gives it |

| Kind | Fields | Example |
| --- | --- | --- |
| `route` | `method`, `path`, `handler?`, `auth?`, `request?`, `response?` | A handler for `POST /orders`. `auth` is what a caller must present, as the design writes it (`none`, `user`, `service`, `signature`, `key`, `other`), when the code says. `request` and `response` are JSON Schemas when the extractor can read them from validation code |
| `schedule` | `name`, `cron?`, `once?`, `handler?` | A timer or cron registration. `once` is `true` for work set to run once, later (a delayed task), `false` for work that repeats, absent when the code doesn't say |
| `subscribe` | `topic`, `source?`, `store?`, `handler?` | A handler for a queue, topic or event. `source` is what delivers it (below); `store` is the client of the queue or storage it reads, as for `data` |
| `action` | `name`, `file` | A function the client calls directly, such as an export of a `"use server"` file |
| `publish` | `topic`, `store?` | Code that sends to a queue or topic. `store` as for `subscribe` |
| `package` | `package` (a purl) | Use of a package that matters: an SDK, a driver. Not every import |
| `http` | `method?`, `url` | An outbound HTTP call. `url` is `{ literal }` or `{ env, path? }` when built from an environment variable |
| `env` | `name` | A read of an environment variable |
| `data` | `store`, `collection`, `op` | Access to a collection or table. `store` is `{ package }` or `{ env }`, whatever identifies the client; `op` is `read`, `write`, `delete` or `index` |
| `import` | `to` | This file imports `to`, another file in the repo |

A `source` is one of:

| Source | Delivers | Examples |
| --- | --- | --- |
| `queue` | Messages from a queue, each to one handler | Azure Storage queues, SQS, a Service Bus queue |
| `pubsub` | Messages from a topic, to each subscription | Service Bus topics, SNS, Google Pub/Sub |
| `stream` | Records from a log, read in order | Event Hubs, Kafka, Kinesis |
| `storage` | Changes to stored files | Blob triggers, S3 events |
| `database` | Changes to a database | Cosmos DB change feed, DynamoDB streams |
| `event` | Events a platform or a program raises | Event Grid, Business Central event subscribers |
| `other` | Anything else | |

`handler` is the name of the function that handles the trigger, when it has one (`orderRoutes.createOrder`, or the
function's own name). It is what lets the diff recognise a renamed route: same handler, new path.

Examples, one per line on the wire:

```json
{"fact":"route","method":"POST","path":"/orders","at":{"file":"api/src/routes/orders.ts","line":14},"by":"fastify"}
{"fact":"schedule","name":"sendDailyDigest","cron":"0 7 * * *","at":{"file":"api/src/jobs/digest.ts","line":9},"by":"node-cron"}
{"fact":"package","package":"pkg:npm/@sendgrid/mail","at":{"file":"api/src/clients/mail.ts","line":1},"by":"packages"}
{"fact":"http","method":"POST","url":{"env":"PAYMENTS_BASE_URL","path":"/charges"},"at":{"file":"api/src/clients/payments.ts","line":8},"by":"fetch"}
{"fact":"data","store":{"package":"pkg:npm/mongodb"},"collection":"orders","op":"write","at":{"file":"api/src/db/orders.ts","line":21},"by":"mongodb"}
```

## Extractors are deterministic

The same files give the same facts, in any order. No network, no models, no clock. That is what lets a scan run on
every branch and be trusted when it disagrees with the design.

## Built-in extractors

**`nextjs`.** A Next.js app is a folder with a `next.config.*`, or a `package.json` that depends on `next`. It reports:

- a `route` for each HTTP method a route handler exports (`app/**/route.ts`), however it is exported (`export function
  GET`, `export const POST =`, `export { handler as PATCH }`, which gives `handler: "handler"`);
- a `GET` route for each page (`app/**/page.tsx`, and pages under `pages/`), with the component's name as `handler`;
- an `ANY` route for each API route under `pages/api/`;
- an `action` for each export of a `"use server"` file, and for each named function whose body starts with
  `"use server"`.

Paths come from folders: route groups `(name)` and slots `@name` drop out, `[id]` is `{id}`, and `[...rest]` and
`[[...rest]]` are `{...rest}`. Private folders (`_name`) and intercepting routes (`(.)name`) give nothing. It covers
`route` and `action` in each app's folder.

**`prisma`.** Reads the models of every `.prisma` file, then reports a `data` fact, with store
`{ package: "pkg:npm/@prisma/client" }`, for each call of a model's client method: `x.user.findMany(…)` reads the
`User` model's table, `x.user.update(…)` writes it. The collection is the table's real name: the model's `@@map`, or
the model's name. The variable holding the client isn't checked, so a client passed as a parameter, or a transaction's
`tx`, counts too. Raw SQL through `$queryRaw` and `$executeRaw` (and their `Unsafe` forms) counts for each known table
named after `FROM`, `JOIN`, `INTO` or `UPDATE`. It covers `data` for that store, when the repository has a schema.

**`fastify`.** A package that depends on `fastify` is a server. It reports a `route` for each call of
`<anything>.get(path, …)` (and `head`, `post`, `put`, `patch`, `delete`, `options`, and `all` as `ANY`) whose path is
a string starting with `/` or `*`, and whose handler is in the call: a function as the last argument, or an options
object with a `handler`. `<anything>.route({ method, url, handler })` counts too. The receiver isn't checked, so
routes registered on an instance passed in as a parameter count. `:id` is `{id}` and a trailing `*` is `{...}`. A
`register` prefix isn't applied yet. It covers `route` in each such package's folder.

**`kysely`.** In a package that depends on `kysely`, reports a `data` fact, with store `{ package: "pkg:npm/kysely" }`,
for each query builder call that names a table in a string: `selectFrom` and the joins read, `insertInto`,
`replaceInto`, `updateTable` and `mergeInto` write, `deleteFrom` deletes. The collection is the name as written, without
its alias (`"engine.jobs as j"` is `engine.jobs`). When the package has a database interface (`interface DB`, as
kysely-codegen writes it), only its tables count, and `sql` templates count for the tables their text names. It covers
`data` for that store in each such package's folder.

**`imports`.** Every `import`, `export … from`, `require(…)` and `import(…)` with a string. A relative one found among
the repository's files is an `import` fact to that file; one of the repository's own packages (by its `package.json`
name) is an `import` fact to that `package.json`; any other package is a `package` fact. Node's own modules are left
out. It covers `import` and `package` in each package's folder (the repository's root package only when it is the only
one).

**`outbound`.** `fetch(url, …)` is an `http` fact when the file states the URL: a string, a template or a `+` starting
with one, a `const` of the file holding one, or `process.env.X`. A module-level `const` or a parameter default holding an
absolute URL is an `http` fact with no method: a stated base URL. An `env` fact is a read of `process.env.X`,
`process.env["X"]` or `import.meta.env.X`; in a file that reads `process.env` or names `ProcessEnv`, as a config module
does, any read of an upper-case name with an underscore (`e.API_URL`), and such a key of an object literal (a schema's
`API_URL: z.string()`), count too. It covers `http` and `env` where `imports` covers `import`.

