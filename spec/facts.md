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
| `at` | `{ file, line, endLine? }`: where it is, `file` relative to the root, lines from 1. `endLine` is the last line of what the fact is, where it spans several: a handler, an AL action or event subscriber |
| `by` | The extractor's id; for a program, the core sets it to the id the design gives it |

| Kind | Fields | Example |
| --- | --- | --- |
| `route` | `method`, `path`, `handler?`, `auth?`, `version?`, `request?`, `response?` | A handler for `POST /orders`. `auth` is what a caller must present, as the design writes it (`none`, `user`, `service`, `signature`, `key`, `other`), when the code says. `version` is the version the code states for the route (a Business Central API page's `APIVersion`). `request` is the shape of the JSON body the handler reads and `response` of the body it answers with, when the extractor can read them (see [Shapes](#shapes)) |
| `schedule` | `name`, `cron?`, `once?`, `handler?` | A timer or cron registration. `once` is `true` for work set to run once, later (a delayed task), `false` for work that repeats, absent when the code doesn't say. The `at` is the handler's location when the extractor knows where the handler is, otherwise where the schedule is registered |
| `subscribe` | `topic`, `source?`, `store?`, `handler?` | A handler for a queue, topic or event. `source` is what delivers it (below); `store` is the client of the queue or storage it reads, as for `data` |
| `action` | `name`, `file` | A function the client calls directly, such as an export of a `"use server"` file |
| `publish` | `topic`, `store?` | Code that sends to a queue or topic. `store` as for `subscribe` |
| `package` | `package` (a purl) | Use of a package that matters: an SDK, a driver. Not every import |
| `http` | `method?`, `url`, `sent?`, `read?` | An outbound HTTP call. `url` is `{ literal }` or `{ env, path? }` when built from an environment variable. `sent` is the shape of the JSON body the call sends and `read` the shape of the fields of the answer that the code uses, when the extractor can read them (see [Shapes](#shapes)) |
| `env` | `name` | A read of an environment variable |
| `data` | `store`, `collection`, `op?` | Access to a collection or table. `store` is `{ package }` or `{ env }`, whatever identifies the client; `op` is `read`, `write`, `delete` or `index`, left out when the code doesn't show which |
| `import` | `to` | This file imports `to`, another file in the repo |
| `unread` | `kind`, `detail`, `reason?`, `fn?`, `param?` | A call or import an extractor saw but couldn't read (diagnostic only; never in `covers` or drift). `kind` is what it would have been (`http`, `import`, `route`, `data`, `schedule`, `subscribe`, `publish`, `action`, and `shape` for a body whose fields couldn't be read); `fn` and `param` name the enclosing function and parameter when the target was a parameter |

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
{"fact":"route","method":"POST","path":"/orders","request":{"type":"object","properties":{"sku":{"type":"string"},"qty":{"type":"integer"}},"required":["sku","qty"]},"at":{"file":"api/src/routes/orders.ts","line":14},"by":"fastify"}
{"fact":"http","method":"GET","url":{"env":"PAYMENTS_BASE_URL","path":"/charges/{}"},"read":{"type":"object","properties":{"status":{"type":"string"}}},"at":{"file":"api/src/clients/payments.ts","line":20},"by":"fetch"}
{"fact":"data","store":{"package":"pkg:npm/mongodb"},"collection":"orders","op":"write","at":{"file":"api/src/db/orders.ts","line":21},"by":"mongodb"}
```

## Shapes

A shape is the fields of a JSON body, as a JSON Schema object written to the subset below. Every extractor that reads
one writes the same subset, so the core compares them without knowing where they came from.

| Keyword | Means |
| --- | --- |
| `type` | `string`, `number`, `integer`, `boolean`, `object`, `array` or `null`; a list of types with `null` in it is that type, optional. Left out, any type |
| `properties` | An object's fields, each a shape |
| `required` | The names of the fields that are always there |
| `items` | An array's item shape |
| `additionalProperties` | `true` when the object has fields it doesn't list. Left out, an object that has `properties` is closed |

Anything else (`anyOf`, `$ref`, `enum`, formats) is ignored, and a field it describes is `any`: an extractor writes
what it can read and leaves the rest open, never a guess. A date is `{ "type": "string" }`.

Where a shape comes from decides what it means:

| Fact field | The shape is | `required` means |
| --- | --- | --- |
| `route.request` | The body the handler reads | The handler's validation demands it |
| `route.response` | The body the handler answers with, when it succeeds | The handler always sends it |
| `http.sent` | The body the call sends | The code always sets it |
| `http.read` | The fields of the answer the code uses, and nothing it ignores | Not used: every field listed is one the code uses |

A shape is only written where the extractor reads all of it: a response built by a helper, or a body passed on as it
was, gives no shape, and an `unread` fact with `kind: "shape"` says that something was there and couldn't be read. A
`route` or `http` fact with no shape and no `unread` says nothing: no extractor looked.

**JavaScript and TypeScript handlers.** The extractors for Fastify, Express, Next.js and Azure Functions (Node.js) read a
route's handler, written in place or named (in the file, or imported), the same way:

- *The body it reads* (`request`): the shape of what the body is checked against, first found. A Zod schema it parses with
  (`Schema.parse(req.body)`, `safeParse`, `parseAsync`), or a TypeScript type it casts or declares it as
  (`req.body as Order`, `const b: Order = req.body`, `Request<P, Res, Order>`), or, for Fastify, the `Body` type argument
  or the `schema.body` of the route. Types are read from literal types, interfaces (with `extends`), type aliases,
  `Partial`, `Array`, `z.infer<typeof Schema>`, unions with `null` and `undefined`; schemas from `z.object` and its
  modifiers (`optional`, `nullable`, `default`, `int`, `extend`, `merge`, `partial`, `array`), in the file or one it
  imports. With nothing to check it against, the fields the handler reads (`req.body.sku`, `const { sku } = req.body`,
  `body.items.map((i) => i.id)`), none required and of no type; a body the handler passes on whole is open.
- *The answer it sends* (`response`): the object or array it passes to `res.json`, `res.send`, `reply.send`, returns
  from a Fastify handler, sends as `NextResponse.json` or `Response.json`, or returns as an Azure handler's `jsonBody`,
  read from literals, a `const` of the handler holding one, a Zod-parsed value, or a type it is cast to. Answers whose
  status is stated and is 400 or more aren't the contract; several answers are merged, a field required if all have it.
- *Unread*: a body the handler uses and a type or schema this can't find (a library's type, an imported one that isn't in the
  repository), and an answer that isn't built in place (`res.json(await load(id))`), give an `unread` fact of `kind:
  "shape"` and no shape.

Which built-in extractors read shapes, and from what:

| Extractor | Receiving (`route`) | Calling (`http`) |
| --- | --- | --- |
| `al` | An API page's fields, typed by its source table's fields | Not read: a call in a procedure that uses `JsonObject` is an `unread` shape |
| `fastify`, `express`, `nextjs`, `azure-functions` (Node.js) | `request`: a Zod schema or TypeScript type the handler parses the body with; `response`: the object literal, Zod-typed value or TypeScript type it answers with | |
| `outbound` (JavaScript, TypeScript) | | `sent`: an object literal, or a typed or Zod-checked value, as the body; `read`: a Zod schema or TypeScript type the answer is parsed with, or the properties the code reads from the parsed answer |
| `python-azure-functions` | `request`: the properties the handler reads from `req.get_json()`; `response`: a dict literal passed to `json.dumps` or `HttpResponse` | |
| `python` | | `sent`: a dict literal passed as `json=`; `read`: the keys the code reads from `.json()` |

## App settings

A name the code reads from configuration, rather than states, is written `${NAME}`: the value of the setting or
environment variable `NAME`. A queue trigger whose name is `%ORDERS_QUEUE%` (an Azure binding expression), or
`os.environ["ORDERS_QUEUE"]`, is `{"fact":"subscribe","topic":"${ORDERS_QUEUE}",…}` either way, and a design matches it
by writing the same. An extractor writes a setting so only where the value is a name or a schedule; a path, URL or
connection read from configuration is left out as before, since the setting's name can't stand for those.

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
`[[...rest]]` are `{...rest}`. Private folders (`_name`) and intercepting routes (`(.)name`) give nothing. A route handler's `request` and `response` are
read from its function as for other JavaScript handlers (see [Shapes](#shapes)), the body from `await request.json()`, the
answer from `Response.json`, `NextResponse.json` and `new Response(JSON.stringify(…))`; an API route of the Pages Router is
read like an Express handler. Pages and server actions have no shape. It covers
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

**`express`.** A package that depends on `express` is a server. It reports a `route` for each call of
`<router>.get(path, …handlers)` (and `head`, `post`, `put`, `patch`, `delete`, `options`, and `all` as `ANY`) with
at least one handler, and for each method chained on `<router>.route(path)`, as in `.route("/books").get(list)`. The
path is a string starting with `/` or `*`, or a list of them, each its own route. A router is a name the file assigns
`express()` or `Router()` (however `Router` is reached), or one named like a router: `app`, `router`, `server`, or
ending in `App` or `Router`; that keeps HTTP clients (`client.post("/orders", body)`) out.

Paths are full paths. `<router>.use(prefix, …, other)` mounts another router under the prefix (a list of prefixes
mounts it at each; no prefix mounts it at `/`), and the extractor follows `other` to where it is made: through
`require` and `import`, `module.exports` (`= router`, `= { a, b: c }`, `.a =`) and `export`, properties of them
(`routes.convos`), and calls of a function that returns a router it makes (`await routes.files.initialize()`).
Imports are relative, or through the package's path aliases: `compilerOptions.paths` of its `tsconfig.json` or
`jsconfig.json`, or of a config either extends by a relative path. A router mounted in two places has both paths. A
mount in a test file (`*.test.*`, `*.spec.*`, `__tests__/`, `__mocks__/`) doesn't count, so a test can't give a router
a path it doesn't have. A router mounted nowhere the extractor can follow reports its routes at the paths written, and
the extractor warns, naming its file. `:id` is `{id}`, and `*` or Express 5's `*name` as a whole segment is `{...}`.

`handler` is the last handler's name: a function's own name, a name, or a dotted member (`orders.update`). A call
with one argument that is itself a handler is a wrapper, named by what it wraps (`asyncHandler(orderHistory())` is
`orderHistory`); any other call is named by what it calls (`login()` is `login`). Middleware given to `use` without a
router isn't a route. Each route has the shapes its last handler has (see [Shapes](#shapes)): a function written in place, named
in the file or imported, or wrapped by a call that takes only it; a route in a test file has none. It covers `route` in each such package's folder.

**`azure-functions`.** A package that depends on `@azure/functions` is a function app. It is read in two models.

*Node.js v4*, from calls of `app` however it is imported (`import { app }`, an alias, `import * as`, or `require`):

- `app.http(name, { methods, route, authLevel, handler })` is a `route` for each method, and so are the shortcuts
  `app.get`, `post`, `put`, `patch` and `deleteRequest`, which take a handler or options and fix the method. The path is
  the route prefix and the `route`. A missing `route` is the function's name; a missing `methods` is `GET` and `POST`,
  the library's own default (Microsoft's reference says "all methods", but `@azure/functions` v4 registers `GET` and
  `POST`); a missing `authLevel` is `anonymous`. The prefix is `api`, or the `extensions.http.routePrefix` of the
  package's `host.json`, which may be `""`. Parameters are written `{id}`: a constraint (`{id:int}`), an optional mark
  (`{id?}`) and a default (`{id=7}`) are dropped, and a catch-all `{*rest}` is `{...rest}`. `auth` is `none` for
  `anonymous` and `key` for `function` and `admin`. `handler` is the name of the function given, when it is a name.
- `app.timer(name, { schedule })` is a `schedule` named for the function, with the NCRONTAB expression as written
  as `cron`, and `once: false`.
- `app.storageQueue` and `serviceBusQueue` (`queue`), `serviceBusTopic` (`pubsub`), `eventHub` (`stream`), `storageBlob`
  (`storage`) and `cosmosDB` (`database`) are each a `subscribe`. The `topic` is the `queueName`, `topicName`,
  `eventHubName`, `path` (as written, `uploads/{name}`) or `containerName`. The `store` is `{ env }` of the `connection`
  setting; a storage queue or blob trigger with none (or `""`) uses the host's storage, `AzureWebJobsStorage`.
- `output.storageQueue`, `serviceBusQueue`, `serviceBusTopic` and `eventHub` are each a `publish`, with `topic` and
  `store` as above, when the function lists them in `extraOutputs` or `return`, written there or held by a
  module-level `const` of the same file. An output no function lists gives nothing.
- A `%Name%` binding expression, in a name or a schedule, is written `${Name}` (see [App settings](#app-settings)), as is
  a name read as `process.env.X` or `process.env["X"]`. A route or connection read from the environment says nothing.

*Node.js v3*, from each `function.json` (the function is named for its folder): its `httpTrigger`, `timerTrigger`,
`queueTrigger`, `serviceBusTrigger` (a queue, or a topic when it has `topicName`), `eventHubTrigger`, `blobTrigger`
and `cosmosDBTrigger` bindings, and its `queue`, `serviceBus` and `eventHub` outputs, read as above, with the v3
defaults: a missing `authLevel` is `function`, and a missing `methods` is `ANY`. A `disabled` binding gives nothing.

A name, route, method or other option that isn't a string the file states (a literal, or a module-level `const` holding
one), or that comes from a spread, leaves that fact out; a `schedule` that isn't a string gives the `schedule` without
a `cron`, and an `authLevel` or `connection` that isn't one gives the fact without `auth` or `store`. Event Grid
triggers (`app.eventGrid`) name nothing the code states, so they give nothing, nor do other kinds of binding (Cosmos DB
outputs, tables, SQL), `app.generic`, or `app.setup`. Functions registered by code that loops or calls a helper aren't
seen. In the v4 model, each `route` has the shapes its handler has (see [Shapes](#shapes)): the body from `await request.json()`,
the answer from the `jsonBody` it returns (or `body: JSON.stringify(…)`). The v3 model's handlers, which answer through
`context.res`, give no shape. It covers `route`, `schedule`, `subscribe` and `publish` in each such package's folder.

**`python-azure-functions`.** A folder with a `host.json` is a function app when a Python file in it imports
`azure.functions` (`import azure.functions`, `from azure.functions import …`, `from azure import functions`) or its
`requirements.txt` lists `azure-functions`. Folders named `.venv`, `venv`, `env`, `site-packages`,
`.python_packages` and `__pycache__`, and apps nested in the folder, are left out. It is read in two models.

*Python v2*, from the decorators of a name assigned at a file's top level to `func.FunctionApp(...)` or
`func.Blueprint()` (however `azure.functions` is imported or aliased). A Blueprint's functions are the app's, whether or
not `register_functions` is called. Decorators of an object imported from another file, or assigned in a branch or
function, aren't seen. A function has a trigger decorator (`route` or `*_trigger`); its name is the `name` of its
`function_name` decorator, else the Python function's, and its `handler` is the Python function's name.

- `@app.route(route, methods, auth_level)` is a `route` for each method. A missing `route` is the function's name; a
  missing `methods` is `ANY` (the library sends none, so the host answers every method, as Microsoft's reference
  says); the prefix is `api`, or the `extensions.http.routePrefix` of the app's `host.json`, which may be `""`.
  Parameters are written as in `azure-functions`. A missing `auth_level` is the app's `http_auth_level`, whose own
  default is `AuthLevel.FUNCTION`; on a Blueprint it is the app's when the folder has one `FunctionApp` or all agree,
  else `auth` is left out. `AuthLevel.ANONYMOUS` is `none`; `FUNCTION` and `ADMIN` are `key`. A string level is read as
  its member name; the library reads a route's in any case, but the app's only as `"ANONYMOUS"`, `"FUNCTION"` or
  `"ADMIN"` (`AuthLevel["anonymous"]` raises), so other spellings of the app's say nothing. Methods are strings or
  `HttpMethod` members, in a list or tuple. The route has the shapes its handler has (see [Shapes](#shapes)):
  `request` from the body it gets with `req.get_json()` (or `json.loads(req.get_body())`): a class of the file it is
  validated with (`Scan(**body)`, `Scan.model_validate(body)`, `body: Scan = …`, `cast(Scan, body)`; a class with annotated
  fields, as pydantic, a dataclass or a `TypedDict` has, where `str` is `string`, `int` `integer`, `float` `number`,
  `bool` `boolean`, `list[X]` an array, `Optional[X]` and `X | None` optional, a field with a default not required),
  else the keys it reads (`body["sku"]`, `body.get("sku")`, `item["id"]` for `item` in `body["items"]`), none required; and
  `response` from `func.HttpResponse(json.dumps(x))`, where `x` is a dict or list literal, or a name assigned once to one,
  of a status below 400. A body that isn't built so (`func.HttpResponse(upstream.text)`) is `unread`, and a plain string
  says nothing.
- `@app.timer_trigger(schedule=…)` is a `schedule` named for the function, with `cron` as written and `once: false`.
- `queue_trigger` (`queue_name`, `queue`), `service_bus_queue_trigger` (`queue_name`, `queue`),
  `service_bus_topic_trigger` (`topic_name`, `pubsub`), `event_hub_message_trigger` (`event_hub_name`, `stream`),
  `blob_trigger` (`path`, `storage`) and `cosmos_db_trigger` (`container_name`, `database`) are each a `subscribe`,
  with `store` from `connection` as in `azure-functions`: only a storage queue or blob trigger with no (or `""`)
  `connection` uses the host's `AzureWebJobsStorage`.
- `queue_output`, `service_bus_queue_output`, `service_bus_topic_output` and `event_hub_output` on such a function are
  each a `publish`, with `topic` and `store` as above.

Arguments are read by name or by position, in the library's order.

*Python v1*, from each `function.json` of the app, exactly as the Node.js v3 model (the defaults hold: `authLevel`
`function`, every method), with the function named for its folder.

A value is what the code states: a string literal (not an f-string, bytes, or one with escapes), a module-level name
assigned once to one, or an `AuthLevel` or `HttpMethod` member. A name or schedule read with `os.environ["X"]`,
`os.environ.get("X")` or `os.getenv("X")` (a default is ignored), and a `%X%` expression, is `${X}` (see
[App settings](#app-settings)); a route or connection read so says nothing. Anything else leaves that fact (or, for
`schedule`, `auth_level` and `connection`, that field) out; so does an argument list with `*args` or `**kwargs` for
the fields it might hold. Other
decorators (`event_grid_trigger`, `cosmos_db_trigger_v3`, other outputs, input bindings) give nothing. A route,
timer, trigger or output it leaves out for want of a stated value gets a warning at its decorator, since a designed
endpoint for it then shows as planned. It covers `route`, `schedule`, `subscribe` and `publish` in each app's folder.
The parser, `@ast-grep/napi` with its Python grammar, is a native module, loaded only once a Python file of a function
app is read.

**`python`.** Python code, in any folder with `.py` files, outside `.venv`, `venv`, `env`, `site-packages`,
`.python_packages`, `__pycache__` and `node_modules`. A **project** is a folder with a `pyproject.toml`, `setup.py`,
`setup.cfg`, `host.json` or `requirements*.txt`; a file belongs to the nearest one above it, and files with none make a
project of the repository's root. A project declares the distributions its `requirements*.txt` (and the files they
include with `-r`), `pyproject.toml` (`[project]`, its optional dependencies and dependency groups, Poetry's tables),
`setup.cfg` (`install_requires`, `extras_require`) and `setup.py` (an `install_requires=[…]` written in the call) list,
by their PEP 503 names. It reports:

- an `import` for the first import from a file of each other file of the repository, as a syntax tree reads it, at any
  depth (inside a function too): `from .x import y`, `from . import x`, `import a.b.c` (the longest prefix that is a
  module) and `from a.b import c` (the submodule `c` if there is one, else `a.b`). An absolute import is resolved from the
  project's folder and its `src/`, and from the importing file's own folder (a script's siblings). A module is
  `<path>.py` or `<path>/__init__.py`;
- a `package` for an import of anything else that a project declares, `pkg:pypi/<distribution>`, at the import's line.
  The distribution is the longest dotted prefix of the import with dots as hyphens that the project declares
  (`azure.data.tables` is `azure-data-tables`, `google.cloud.storage` is `google-cloud-storage`; `-` and `_` are one),
  else a fixed table of names that differ: `PIL` (`pillow`), `yaml` (`pyyaml`), `dateutil` (`python-dateutil`), `bs4`
  (`beautifulsoup4`), `jwt` (`pyjwt`), `dotenv` (`python-dotenv`), `sklearn` (`scikit-learn`), `cv2` (`opencv-python`, or
  its headless and contrib builds), `docx` (`python-docx`) and `fitz` (`pymupdf`). The standard library and an
  undeclared package give nothing;
- an `env` for each read of `os.environ["X"]`, `os.environ.get("X")` and `os.getenv("X")`, however `os` is imported
  (`from os import environ, getenv`); setting `os.environ["X"] = …` isn't one;
- an `http` for a call of `requests` or `httpx` (`get`, `post`, `put`, `patch`, `delete`, `head`, `options`, and
  `request(method, url)`; `httpx.stream`), `urllib.request.urlopen` and `urllib.request.Request` (`POST` with `data`, else
  `GET`, or the `method`), and the same methods of a `requests.Session`, `httpx.Client`, `httpx.AsyncClient` and
  `aiohttp.ClientSession`, which are followed from where they are made through locals, `with … as`, and `self.x` (see
  below). A client made with a `base_url` puts a relative path under it. The method is the call's, and is left out when
  it is read from a variable. The URL is read as for the JavaScript `outbound`: a literal (`{}` where the code has a
  part it doesn't state), or `{ env, path? }` when it starts with an environment read. Strings, f-strings (also
  implicitly concatenated), `+`, `%` and `.format` text, `urljoin(base, path)`, and `.rstrip(…)` and `.strip()` of a value
  are read, and names are followed when assigned once (in the function, or at module level), as are `self.x` assigned
  once in the class, a call of a parameterless function or method of the file with one `return`, and a name imported from
  another file of the repository (`from .config import API`, `config.API`). A parameter isn't followed: the caller may
  pass another value. A call whose URL can't be read is reported as `unread` (`kind: "http"`), as in `outbound`. A module-level
  name or a parameter default that is an absolute URL is an `http` with no method, as in `outbound`. A call of `requests` or
  `httpx` has `sent` where it passes `json=` (or `data=json.dumps(x)`) a dict or list literal, or a name assigned once to
  one (see [Shapes](#shapes)); anything else there is `unread`. It has `read` from the keys the code uses of the answer's
  JSON, found where `.json()` is called on the call, or on the name the call is assigned to: `r.json()["value"]`, `data["kind"]`,
  `data.get("slot")`, `c["id"]` for `c` in a loop over a key's list; a class of the file the JSON is validated with
  (`Scan(**data)`) gives its shape. Calls of `urllib` and `aiohttp` have no shape;
- `data` and `publish` for the Azure SDK, where the client is made in the code. A name is a string literal or
  `${X}` for an environment read (a default is ignored, see [App settings](#app-settings)); any other, such as a
  parameter, leaves the fact out. A client is made by a class (`TableClient`, `TableServiceClient`, `BlobServiceClient`,
  `ContainerClient`, `BlobClient`, `QueueClient`, `QueueServiceClient`; also `.from_connection_string` and the `aio`
  versions) or a method of a service client (`create_table_if_not_exists`, `create_table`, `get_table_client`,
  `get_container_client`, `create_container`, `get_blob_client`, `get_queue_client`, `create_queue`). Tables, containers
  (the `collection` is the container, for its blobs too) and queues are followed as above, and through a property of the
  class that returns one. The `store` is `{ package: "pkg:pypi/azure-data-tables" }` for a table,
  `{ package: "pkg:pypi/azure-storage-blob" }` for a container and a blob, and `{ package: "pkg:pypi/azure-storage-queue" }`
  for a queue, not the connection string's setting: one setting, usually the function app's storage, serves all three,
  and a design could not tell its tables from its queues by it. The `op` of a table's call is `write` for
  `create_entity`, `upsert_entity`, `update_entity` and `submit_transaction`, `read` for `get_entity`, `query_entities`
  and `list_entities`, `delete` for `delete_entity`; a blob's is `write` for `upload_blob` and the calls that set or copy
  it, `read` for `download_blob`, `list_blobs` and the like, `delete` for `delete_blob`. A table or container that is
  made but never used in a call listed here is a `data` with no `op`. A queue's `send_message` is a `publish`, with the
  queue's name as `topic`; receiving isn't reported, as it names no handler.

Not followed: a client or name passed as an argument, held in a container, or made in another file; a parameter's value
or default; `sqlalchemy`, `psycopg`, `pymongo` and other databases; relative `base_url`s of `requests`, which has none;
wildcard imports; dynamic imports (`importlib`, `__import__`); a distribution a project doesn't declare. A file that has
syntax errors is read as far as the parser recovers. It covers `import`, `package`, `http` and `env` in each project's
folder (the root's only when it is the only project, as `imports` does), and `data` and `publish` with the store of
each SDK the project declares (`azure-data-tables`, `azure-storage-blob`, `azure-storage-queue`). The parser,
`@ast-grep/napi` with its Python grammar, is a native module, loaded only once a project with Python files is read.

**`al`.** A Business Central extension is a folder with an `app.json` and `.al` files under it; a file belongs to the app
of the nearest `app.json` above it. Objects are read from a syntax tree (tree-sitter's AL grammar, run as WebAssembly by
`web-tree-sitter`), so comments, strings, `''` escapes, `"quoted names"` and case are read as AL reads them. Names are
matched without regard to case. It reports:

- a `route` for each method of an API page (`PageType = API`) that states `APIPublisher`, `APIGroup`, `APIVersion` and
  `EntitySetName` as string literals. The paths are the standard OData ones:
  `/api/{publisher}/{group}/{version}/companies({companyId})/{entitySet}` for the collection, with `({id})` after the
  entity set for one entity. `GET` is a route for both. `POST` on the collection, `PATCH` on an entity and `DELETE`
  on an entity are routes unless the page sets `InsertAllowed`, `ModifyAllowed` or `DeleteAllowed` to `false`, or
  `Editable` to `false`. A procedure with `[ServiceEnabled]` is a bound action: `POST
  …/{entitySet}({id})/Microsoft.NAV.{procedure}`. The `handler` is the page's name, and `Page.Procedure` for an action.
  `auth` is left out: the code doesn't say. The `at` of the page's routes is its `EntitySetName`. Each route has
  `version`, the `APIVersion`. A page with fields in its layout also gives each of its routes (not the actions) a shape:
  `response` is the entity, or for the collection `{ "@odata.context", "value": [entity] }`, and `POST` and `PATCH`
  have a `request` of the entity's fields, none required. The entity has one property for each `field(name; Rec.Field)`
  of the layout, named as the page names it, with `@odata.etag`; its type is the JSON type of the source table's field
  (`Integer` and `BigInteger` are `integer`, `Decimal` is `number`, `Boolean` is `boolean`, `Code`, `Text`, `Date`,
  `DateTime`, `Time`, `Duration`, `Guid`, `Option` and `Enum` are `string`) read from the `table` named by `SourceTable`
  and the `tableextension`s of it in the app, and of the system fields (`Rec.SystemId`). A field whose source isn't
  a field of a table the app has (a table of the base application, a variable, an expression) is there, with no type,
  and a `part` is an `array`. Page extensions that add fields to an API page aren't read;
- a `subscribe`, with `source: "event"`, for each `[EventSubscriber(ObjectType::T, T::"Publisher", 'Event', 'Element',
  …)]` whose publisher is an object named in the code and whose event and element are literals. The `topic` is
  `T::Publisher#Event`, with `#Element` added when the element is not empty (`Codeunit::Sales-Post#OnAfterPostSalesDoc`,
  `Table::Sales Header#OnAfterValidateEvent#Sell-to Customer No.`); the `handler` is the procedure;
- a `package` for each of `app.json`'s `dependencies`: `pkg:generic/{publisher}/{name}`, each in lower case words joined
  by hyphens (`pkg:generic/ember-works/glaze-base`), since AL dependencies have no package URL of their own;
- a `schedule`, with the codeunit's name as `name` and `handler`, for `TaskScheduler.CreateTask(Codeunit::"Name", …)`
  (`once: true`), and for a job queue entry made in code, `Entry."Object ID to Run" := Codeunit::"Name"`. For that, a
  literal `Entry."Recurring Job" := true` or `false` in the same procedure gives `once` (`false`, `true`), and for a
  recurring job a literal `Entry."No. of Minutes between Runs"` gives the `cron` when one expression says it: every `n`
  minutes under an hour (`*/n * * * *`), or every whole number of hours up to a day (`0 */h * * *`, `0 0 * * *`). The
  `at` is the codeunit's `OnRun` trigger (its declaration, without one) when the app defines the codeunit, as a schedule is
  where its handler is, and where the schedule is made when it doesn't;
- an `http` for a call of an `HttpClient` (`Get`, `Post`, `Put`, `Delete`, `Patch`) or a `SetRequestUri` of an
  `HttpRequestMessage` whose URL is a literal. The method is the client's call, or the one the request names in the
  same procedure (`Request.Method := 'POST'`, `Request.Method('POST')`), when it names exactly one. A URL read from a field
  of a `Record` variable, with literal text after it, is a setting, like an environment variable: `url: { env:
  "<Table>.<Field>", path: "<the text>" }` (`Setup."Carrier Api Url" + '/shipments'` is `Tracker Setup.Carrier Api
  Url` with path `/shipments`; the table is the variable's, in or out of the app, and the names are unquoted). The URL
  is followed through a local variable assigned once with `:=` in the same procedure, and through a call of a
  parameterless procedure of the same object that has one `exit(value)`. Text after the setting that the code doesn't state
  (`Setup."Base Url" + Route`, a parameter) leaves the `path` out; the setting is still what the call reaches. No `env` fact is reported for the field: the
  `http` fact names the setting, and a design's `detect: [{ env: "Tracker Setup.Carrier Api Url" }]` matches it. An `http` in a
  procedure that uses `JsonObject`, `JsonArray` or `JsonToken` is followed by an `unread` fact of `kind: "shape"`, since the
  body AL builds with `Add` and the answer it reads with `Get` are not read: AL has no `sent` or `read`;
- a `data` fact for each table a `Record` variable's call reads (`Get`, `Find`, `FindFirst`, `FindLast`, `FindSet`, `Count`,
  `IsEmpty`, `CalcFields`, `CalcSums`), writes (`Insert`, `Modify`, `ModifyAll`, `Rename`) or deletes (`Delete`,
  `DeleteAll`), once for each table and `op` in an object. The variable is a parameter, a `var`, or a global of the
  object, and a record that is `temporary` is memory, so it gives nothing. `Rec` and `xRec` are the table of a table
  object, the table a table extension extends, a page's `SourceTable`, and a codeunit's `TableNo`. A page's source table
  is also read, and written unless the page sets `Editable` to `false` or turns off all of `InsertAllowed`,
  `ModifyAllowed` and `DeleteAllowed`. Each `key` of a table is an `index`. The `collection` is the table's name, with its
  spaces. A table the app defines (a `table` object that isn't `TableType = Temporary`) is in the store `{ package: <the app's
  own> }`, built from its `app.json` `publisher` and `name` like a dependency's (`pkg:generic/ember-works/kiln-tracker`),
  the identity its dependents use; every other table is in `{ package: "pkg:generic/microsoft/base-application" }`.
  Tables from the app's dependencies can't be told apart from the base application's yet, so they are reported there
  too (an app without a `publisher` and `name` gets no `data` for its own tables, with a warning). A design can say
  these stores are part of Business Central with `in: external:<id>`. Tables of a temporary table
  object give nothing;
- an `action`, with the action's identifier as `name` (`"Release Order"` is `Release Order`) and the file as `file`, for
  each `action(Name)` of a page or page extension's `actions` that has an `OnAction` trigger or a `RunObject`: in an
  `area`, a `group`, or an `addafter`, `addbefore`, `addfirst` or `addlast` block. An action that only sets a caption
  or an image does nothing and isn't reported. Each trigger of a `usercontrol` of a page or page extension (also in an
  `addafter`, `addbefore`, `addfirst` or `addlast` block of a layout) is an `action` named by its control add-in event,
  `ReviewReady`; it is how the add-in's JavaScript calls the AL code. Every such trigger is reported, whether the
  `controladdin` is in the app or not, as AL allows triggers only for the add-in's events. A `controladdin`'s
  `procedure`s (AL calling JavaScript) are not reported;
- an `import` for the first reference from a file to each other file of the app that declares the object referred to: a
  `Record`, `Codeunit`, `Page`, `Report`, `Query`, `XmlPort` or `Enum` variable, a `Codeunit::"Name"` or `Database::"Name"`
  reference, `extends`, `SourceTable` and `TableNo`.

Left out, with a warning at its line where the code is there but not literal: an API page whose path isn't stated in
literals; an `[EventSubscriber]` whose publisher or event isn't; a `TaskScheduler.CreateTask` whose first argument isn't
`Codeunit::"Name"`; an `http` call whose URL isn't a literal or a setup field (a parameter, a
variable assigned more than once or never, a field after other text, a procedure with arguments or several `exit`s); a
`Record` named by its table's id (`Record 18`). A file the grammar can't read in full also gets a warning, and what the
parser recovered is still read. Not read: `RecordRef` and `FieldRef`, a table reached through a page's data items or a
report's, the `modify` of an action, `actionref`, `separator`, `customaction` and
`fileuploadaction`, `[IntegrationEvent]` publishers, the procedures of control add-ins, permission sets and reports. It covers
`route`, `subscribe`, `schedule`, `http`, `action`, `import` and `package` in each app's folder, and `data` for the app's
own package and the base application's. Covering `http` means an external or service a design points at with a host or
setting hint shows as planned when no call reaches it, since the URLs are now read from setup fields too; a URL the
extractor warns about is the one case it can miss. The parser is a native-free WebAssembly module, loaded
only once an AL file of an app is read.

**`kysely`.** In a package that depends on `kysely`, reports a `data` fact, with store `{ package: "pkg:npm/kysely" }`,
for each query builder call that names a table in a string: `selectFrom` and the joins read, `insertInto`,
`replaceInto`, `updateTable` and `mergeInto` write, `deleteFrom` deletes. The collection is the name as written, without
its alias (`"engine.jobs as j"` is `engine.jobs`). When the package has a database interface (`interface DB`, as
kysely-codegen writes it), only its tables count, and `sql` templates count for the tables their text names. It covers
`data` for that store in each such package's folder.

**`mongodb`.** In a package that depends on `mongodb` or `mongoose`, reports a `data` fact for each call of a data
method on a collection or a Mongoose model. The method gives the op: `find`, `findOne`, `findById`, `aggregate`,
`countDocuments`, `estimatedDocumentCount`, `count`, `distinct`, `exists` and `watch` read; `create`, `insertOne`,
`insertMany`, `updateOne`, `updateMany`, `replaceOne`, `findOneAndUpdate`, `findOneAndReplace`, `findByIdAndUpdate`,
`bulkWrite` and `bulkSave` write; `deleteOne`, `deleteMany`, `findOneAndDelete`, `findByIdAndDelete`,
`findOneAndRemove`, `findByIdAndRemove` and `drop` delete; `createIndex`, `createIndexes`, `dropIndex`, `dropIndexes`,
`syncIndexes`, `ensureIndexes` and `createSearchIndex` are `index`. `new Model(…)` writes.

- A driver collection, with store `{ package: "pkg:npm/mongodb" }`, is `<anything>.collection(name)`, whose name is a
  string or a name the file assigns one (`const COLLECTION = "x"`), used directly or through a name the file assigns
  it (`const orders = db.collection("orders")`). That includes Mongoose's connection (`mongoose.connection.db`).
- A Mongoose model, with store `{ package: "pkg:npm/mongoose" }`, is one the repository defines, in any package that
  depends on `mongoose`: `model(name, schema)` or `model(name, schema, collection)`, however `model` is reached. Its
  collection is the third argument; or the `collection` option of a schema made in the same file
  (`new Schema(fields, { collection: "x" })`); or else the name as Mongoose makes it, lower-cased and made plural by
  Mongoose's own rules (`User` is `users`, `AclEntry` is `aclentries`, `Person` is `people`). The code reaches a model
  as `models.Name`, `model("Name")`, a call of a function the repository defines to return one
  (`createTokenModel(mongoose)`), `Name.collection`, a name the file assigns any of those, a name taken from an import
  or destructuring under the model's name (`const { User } = require("./models")`), or a name that is the model's
  name, with or without `Model` after it (`User`, `UserModel`). Names aren't scoped: a name the file assigns anywhere
  counts everywhere in the file.

Calls on a document (`doc.save()`) aren't counted. Test files (`*.test.*`, `*.spec.*`, `__tests__/`, `__mocks__/`)
don't count, for definitions or calls: they make throwaway models and use throwaway databases. It covers `data` for
each store in the folder of each package that depends on its library.

**`imports`.** Every `import`, `export … from`, `require(…)` and `import(…)` with a string. A relative one found among
the repository's files is an `import` fact to that file, and so is one through a path alias of the file's package (the
`compilerOptions.paths` its `tsconfig.json` or `jsconfig.json` gives, as for `express`); one through an alias with a
prefix (`~/*`, `@/*`) that names no file is reported as `unread` (`kind: "import"`), except for non-code asset imports
and test files, and one that only a bare `*` alias matches, and that names no file,
is a package, as TypeScript falls back to packages after the paths. One of the repository's own packages (by its `package.json`
name) is an `import` fact to that `package.json`; any other package is a `package` fact. Node's own modules are left
out. It covers `import` and `package` in each package's folder (the repository's root package only when it is the only
one).

**`outbound`.** `fetch(url, …)` is an `http` fact when the file states the URL: a string, a template or a `+` starting
with one, a `const` of the file holding one, or `process.env.X`. A call whose URL can't be read is reported as `unread`
(`kind: "http"`). A module-level `const` or a parameter default holding an
absolute URL is an `http` fact with no method: a stated base URL. A `fetch` with a body of `JSON.stringify(x)` has `sent`
where `x` is an object or array literal, a name of the function (or file) assigned or declared with one, or a value cast to
a type or parsed by a Zod schema, as for a handler's answer (see [Shapes](#shapes)); a `x` it can't read is `unread`.
It has `read` from what the code does with the JSON of the answer, found as `await res.json()` for the name `res` the call
is assigned to, `(await fetch(…)).json()` and `fetch(…).then((r) => r.json())`: a type it is cast or declared as, a schema
it is parsed with, else the fields it reads (`data.value`, `const { id } = data`, `item.name` for `item` of a loop over
`data.value`, `data.items.map((i) => i.id)`). An `env` fact is a read of `process.env.X`,
`process.env["X"]` or `import.meta.env.X`; in a file that reads `process.env` or names `ProcessEnv`, as a config module
does, any read of an upper-case name with an underscore (`e.API_URL`), and such a key of an object literal (a schema's
`API_URL: z.string()`), count too. Test files (`*.test.*`, `*.spec.*`, `__tests__/`, `__mocks__/`) don't count: the
hosts they call are fixtures. It covers `http` and `env` where `imports` covers `import`.

