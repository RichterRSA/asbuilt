# Changelog

The design format, the facts protocol and the library are 0.x drafts: a minor version may change any of them.

## 0.6.1

- `init` drafts contracts: where the code shows shapes for the routes of an `http` connection, the draft writes
  `contract` on it, from the receiver's shapes (else the callers') and the version the code states
  ([init.md](spec/init.md)). `init --add` adds a contract to a connection that has none, and changes nothing else.
- Library, additive only: `contractExchanges` and `ContractExchange`, the design, the receiver and each caller of every
  route with the evidence of each side, which `diff` is built on; and `shapeFields`, the reverse of `fieldsShape`.
  Nothing that 0.6.0 exported changed.

## 0.6.0

- Contracts: a connection `via: http` can carry a `contract` in `system.yaml`, the fields of the body sent and of the
  body that comes back for each route ([design.md](spec/design.md#contracts)).
- Shapes are read from the code: Zod and TypeScript types on route handlers (Fastify, Express, Next.js, Azure
  Functions in Node.js and Python), outbound calls (`fetch`, `requests`, `httpx`) and Business Central API pages and
  their tables. Where a stack can't show a shape it is reported as a blind spot (an `unread` fact of `kind: "shape"`),
  never guessed.
- `diff` and `check` report a mismatch between the design, the caller and the receiver: a field needed and not sent, a
  field sent and not read, a type that differs, a version that differs, each with the file and line of every side. Each
  designed operation is an item `contract:<from> <to> <route>`.
- Library, additive only: `DiffProblem.contract`, `Scan.calls`, the endpoints' `request`, `response` and `version`, the
  `route.version`, `http.sent` and `http.read` facts, the `shape` kind of `unread`, and `compareShapes`, `fieldsShape`
  and `flatten`. Nothing that 0.5 exported changed.
- Not in 0.6: `init` doesn't draft contracts (0.6.1 does), and the map doesn't show them yet.

## 0.5.0

- Blind spots: a new `unread` fact for calls and imports an extractor saw but couldn't read, `blind` diagnostics on
  each service in the scan, and a "What asbuilt couldn't see" section in `diff`, `check` and `check --base`. It is a
  warning and never fails a check.
- The map reads SQL schemas as well as Prisma, has a system view, and shows a service's blind spots in its inspector
  and in the processes.
- The map is in the spec ([scan.md](spec/scan.md#the-map)) and the README.

## 0.4.0

- `asbuilt map`: an interactive HTML map of the design and the code, in one page that loads nothing from elsewhere,
  with an entity-relationship view of each datastore and the processes each endpoint runs, traced through the code.
- Designs of several repos: `init <repo> <repo>…`, and `--repo <id>=<dir>` to say where the others are.
- `asbuilt init`: draft a design from the code, and `--add` to add its drift to a design that exists.
- Built-in extractors for Python (imports, packages, environment, outbound HTTP and the Azure SDK's tables, blobs and
  queues), Express (routes at their full paths, through routers mounted across files) and MongoDB (the driver's
  collections and Mongoose models).
- Scans about three times faster.

## 0.3.0

- Extractor programs: any executable that speaks the facts protocol, declared under `extractors` in the design.
- Likely renames, and `asbuilt rename --base <ref>` to write them into the design.
- Built-in extractors for Azure Functions (Node.js, and Python on ast-grep) and AL (Business Central extensions).
- In the design: auth, queues, sources, one-off schedules, actions, datastores inside an external, and app settings.
- `facts.schema.json`, the JSON Schema for a line of program output.

## 0.2.1

- Importing the package no longer runs the command.
- `--base` works on a folder inside a repository.

## 0.2.0

- `check --base <ref>`: fail only on what a change moves, with `--markdown` for a CI summary.

## 0.1.0

- The design format, its JSON Schemas and validator; the scanner, the diff and the `asbuilt` command; built-in
  extractors for Next.js, Prisma, Fastify and Kysely, imports, packages, outbound HTTP and environment variables;
  `checkRepo` and `compareDiffs` for embedding.
