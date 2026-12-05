# init: drafting a design from the code

`asbuilt init [repo...] [--design <dir>] [--add] [--no-programs]` writes a design for code that has none, of one
repository or several, and with `--add` adds what a design lacks. The draft is held to one test: `asbuilt diff` on it finds **no drift and no problems**.
Nothing is invented (every item is something the extractors found) and nothing found is left out. `repo` and
`--design` are as for the other commands; the folder defaults to `<repo>/docs/design`. A draft has no `about:` fields
and no placeholders: those are for people to write.

## Without `--add`

The command exits 2, writing nothing, when the folder already has a `system.yaml` or a `services/<id>.yaml` it would
write. Otherwise it runs the built-in extractors (extractor programs live in a design, so there are none yet) and
writes `system.yaml` and `services/<id>.yaml`, then prints what it wrote and counts: services, components, endpoints,
datastores, externals, connections. The same repository gives the same files, byte for byte: everything is sorted.

**Services.** One per app. The roots of an app are the roots the extractors' `covers` name. A root inside another is
part of it; a root under which the extractors that cover it found no fact is not an app. When the repository's own root
is covered and the extractors that cover it found facts outside the other roots, it is one app, and so are all of them.
With no app found, the repository is one service. A root that another root imports (not counting imports in test files)
is a library, not an app: a library that only one app uses, directly or through other libraries, is part of that app's
service, and one that several apps use is a service of its own. When every root is imported by another, each is its own
service. A service has `paths: ["<root>**"]` (`**` for the root), and `<library>**` for each library it takes in, and
its id is the folder's name, slugged, or, for the repository's root, the name in its `package.json` or `app.json` (scope
removed), else the repository folder's. Two equal ids get `-2`, `-3`. Files outside every service are outside the
design.

`kind`: `function` when an Azure Functions extractor reported facts in it; else `extension` for AL; `web` for Next.js;
else `service`.

**Components.** Only files that carry facts, or are imported by a file in the same service, count; root manifest
files (`package.json`, `requirements.txt`, `pyproject.toml`, `app.json`) do not create a `main` component on their
own. Files under `<root>src/` expand into one component per immediate subfolder (`paths: ["<root>src/<folder>/**"]`,
id the folder's name slugged), plus a component for loose files at `<root>src/*` (`main` if there are no loose files
at `<root>`, else `src`). Sibling folders under `<root>` each become a component (`paths: ["<root><folder>/**"]`), and
non-manifest files directly at `<root>` become `main` (`paths: ["<root>*"]`). Each library a service takes in is one
component, named for its folder (`packages/data-schemas/` is `data-schemas`).

**Endpoints.** Every route, schedule, topic and action found, in full (no patterns), in its file's component, in the
form the scan matches: a route as `METHOD /path`; a schedule by name, with `cron` and `once` as stated; a topic with its
`source` when the code states it; an action by name, or `file#name` when two files have the name. `auth` is written
when the code states it. An endpoint gets an `id` of its own only where its trigger's id is already used.

**Datastores.** One for each client named in `data`, `publish` and `subscribe` facts: `detect` is the client
(`{ package }` or `{ env }`), `collections` the real names found. Clients of the same database make one datastore
that detects each: Mongoose and the MongoDB driver are `mongodb`. The id comes from the environment variable (without an
ending such as `_URL`, `_CONNECTION_STRING`, `_CONN`; a platform's own setting has a fixed id, so `AzureWebJobsStorage`
is `function-storage`) or the package's name (`@prisma/client` is `prisma`; an AL app's
tables are `<app>-tables`). `kind` is guessed from the client: relational for SQL clients, Prisma, Kysely and AL
tables; document for MongoDB and Cosmos; key-value for Azure Tables; blob for blob storage; queue for storage queues,
Service Bus and Event Hubs, and for a client only seen through topics sent and taken; else `other`. AL tables, the app's
own and the base application's, are `in: external:business-central`, an external `init` adds.

**Externals.** For each literal-URL host the code calls (id: the main label of its registrable domain, so
`api.stripe.com` is `stripe`, and on a cloud platform's domain the label before it, so
`vision.cognitiveservices.azure.com` is `cognitiveservices`, unless that label is `www` or `api`; `detect: [{ host }]`,
one external for the hosts of one domain, so `api.github.com` and `github.com` are both `github`); each environment
variable or setting a URL is built from (id from its name without `_BASE_URL`, `_API_URL`, `_URL`, `_ENDPOINT`, `_HOST`,
or for `Table.Field` the field; `detect: [{ env }]`); each package on the SDK list (`src/init/sdks.ts`, by package URL
or prefix: payments, mail and SMS, AI, auth, monitoring, search, and AWS, Azure and Google cloud services; datastore
clients are not on it); and each AL app dependency. Ids that collide are told apart in this order: SDKs first, then
dependencies, hosts, environment variables; a later one that finds its id taken uses its full host slug, then `-2`,
`-3`. A host that a service on the SDK list answers on (`src/init/sdk-hosts.ts`: `api.stripe.com`,
`login.microsoftonline.com`, …), or another host of its domain (`github.com` with `api.github.com`), is that service's:
it joins the external the SDK made, or makes one with the service's id, so one system is one external. An AL dependency
Microsoft publishes (System Application, Base Application, …) is part of Business Central: it joins the
`business-central` external's `detect` rather than making one of its own. An environment variable whose id would be one
of the system's own services (`API_BASE_URL` for `api`) is that service's instead: the service gets `detect: [{ env }]`,
and the connection to it is `via: http`.

**Connections.** In `system.yaml`, from each service to each datastore and external the code reaches, with `via`:
`driver` (datastore), `queue` (queue datastore), `sdk` (package external), `http` (host or environment external), `other`
(AL dependency). In a service file, every inner connection the scan finds: between components (imports), and from a
component to a collection or an external. Since the diff compares the kinds of connection a design draws, drawing all of
them leaves no drift.

**Contracts.** On a connection `via: http` for which the scan has shapes for routes, the draft writes `contract` (see
[design.md](design.md#contracts)), with an operation for each route that has fields:

- To a service, the routes are those of its endpoints that callers reach (see
  [scan.md](scan.md#contracts)). `request` and `response` are the receiver's shapes, and where it has none, those of the
  callers, several callers merged into one object with the fields of all, required where all have them.
- To an external there is no receiver, so the route is each call's own method and path (`GET /latest`), with the
  callers' shapes. A call without a method or with a path that isn't literal gives none.
- `version` is the version the code states for the routes, when it states exactly one.

A body with no fields to write gives no `request` or `response`, and a route with neither gives no operation. A
contract that would add a mismatch the code doesn't already show between the design, the receiver and the callers is
left out and reported, so the draft's diff holds to the test above. A connection with a contract is written in a
block, not on one line.

## Several repos

`asbuilt init <repo> <repo>…` drafts one design of a system whose code is in several repositories, into the first
one's design folder (`<first>/docs/design` by default). Each repo is drafted as above, on its own, and then:

- **Repos.** `repos` lists each, by its folder's name slugged (`-2`, `-3` for a name already taken), in the order
  given: the first is `primary`, and each other has `path`, its folder from the first one's
  (`scan-function: { path: ../scan-function }`), so `check` in the first repo finds it there (see
  [scan.md](scan.md#several-repos)). The system's id is the first repo's.
- **Services.** Every repo's services, each with `repo:`, in the order of the repos. A service id another repo's
  service has already taken gets `-2`, `-3`.
- **Externals and datastores** of the same id are one item: their `detect` hints joined, a datastore's collections
  too, and the first `name`, `engine` or `in` given. A datastore of an id taken by one of another kind gets `-2`.
- **Calls between repos.** An `http` fact whose URL's path ends in a route of a service of another repo (see
  [design.md](design.md#detect)) reaches that service. A URL from a setting or environment variable makes it the
  service's `detect: [{ env }]`, and the hint leaves the external that had it, which goes when nothing else is left of
  it. A literal URL makes it the service's `detect: [{ host, route: true }]`, and the external of the host stays, for
  the calls to it that end in none of the service's routes: an extension's API on its product's host, beside the
  product's own.
- **Connections** are drawn as above, over the code of all the repos at once, so the calls between them are
  connections too, and the draft holds to the same test with every repo read: `asbuilt check` in the first repo finds
  no drift and no problems.

What the draft couldn't hold of one repo alone is reported with that repo's id first. `--add` and `--repo` go with one
repo: `--add` reads the design's other repos as `check` does.

## With `--add`

The design must load and check, else exit 2. The command extracts, takes the diff, and adds every **drift** item,
changing and removing nothing:

- endpoints, to the service file's `endpoints`, each in its file's component (the one that holds it, else a new one);
- a datastore the code reaches that no design datastore detects (with its collections, and its external if it is in
  Business Central and the design lacks it); a collection a datastore lacks;
- an external for a host the design's externals don't detect;
- connections, to `system.yaml` (with `via`) or the service file, with the `contract` a new `http` connection would
  have drafted;
- a `contract`, drafted as above, to a connection of `system.yaml` that has none (not drift, but the draft's own part of
  a connection): a connection with a contract is never touched, and a connection written on one line is written again
  as a block to hold it.

A route, topic or action whose file is in no component gets a component made as above (the folder under the service's
source root, or `main`), added to the service file; when the file is in no service either, it is reported as not added.
So is drift the format can't write, such as a collection name with spaces at its ends.

Files are edited as text: lines are inserted after the last item of a list or map, in the house style, and nothing else
in the file changes, comments included. A missing `services/<id>.yaml` is made. The run prints what it added; a second
run adds nothing. What the diff doesn't call drift isn't added: a package that is a service's SDK, or an environment
variable a URL is built from, that no external's `detect` names, shows no drift, so the person who writes the external
does it.
