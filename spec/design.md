# The design format

Version 0.1, draft. Anything here may change before 1.0.

A design describes a system as its authors intend it: the services it is made of, the outside things it talks to, the
data it keeps, and how they connect. It lives in the system's repository, is reviewed like code, and is compared with
a scan of the code (see [scan.md](scan.md)). The comparison is the point: the design says what we agreed, the scan says
what the code does, and every difference is shown.

## Files

```
docs/design/
  system.yaml          the system: repos, services, externals, datastores, connections
  services/<id>.yaml   one per service that has more to say: components, endpoints, inner connections
```

The folder is `docs/design/` unless configured otherwise. A service file is optional; a service without one is a box
with no inside. A service file whose name matches no service is an error.

Splitting by service, rather than by kind of item, keeps unrelated changes in different files, so parallel work on two
services rarely conflicts.

The JSON Schemas in [`schema/`](../schema) validate each file. Editors that use yaml-language-server pick them up from
a first-line comment:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/RichterRSA/asbuilt/main/schema/system.schema.json
```

## Ids and references

Every item has an **id**: what history, comments and other tools link to. Nobody has to choose one.

- **Services, externals, datastores and components** are named by their key in the file (`api`, `sendgrid`). The name is
  the id: lower case letters, digits and hyphens, starting with a letter, at most 63 characters.
- **Collections** are keyed by their real name, as the code uses it (`orders`, `syncLog`, or Business Central's
  `Sales Header`): any text on one line, without spaces at either end. The name is the id and the match key; in a
  reference it is everything after the datastore's id and its `/` (`collection:bc/Salesperson/Purchaser`).
- **Endpoints** are a list. Each may carry an `id`; without one, its id is made from its trigger (below):
  `GET /orders/{id}/refund` is `get-orders-id-refund`, the schedule `sendDailyDigest` is `schedule-send-daily-digest`,
  the topic `order.placed` is `topic-order-placed`. A made id longer than 63 characters keeps its first whole words
  and ends in eight hex digits of the SHA-256 of all of it, so two long triggers that start alike make different ids.
  A suffix added to a made id (`-2`, or a component's name) is added first, and the whole is shortened the same way.

The scanner finds items by their **match key**, never by id: a route, a schedule name, a topic, a collection name, path
globs. An item found in the code takes the id of the design item it matches, or the id its trigger makes.

**Keeping an id across a rename.** A made id changes when its trigger does, which would cut the item off from its
history. So whatever changes a trigger, a person or a tool, writes the old id into the entry:

```yaml
  - { id: post-webhooks-payment, route: POST /hooks/payfast, component: routes }
```

Tools do this for you: the diff reports a likely rename (see [scan.md](scan.md)), and accepting it writes the line
above. An `id` is also how to give an endpoint a better name, if you want one; it is never required.

A **reference** names an item and its kind:

| Reference | Item |
| --- | --- |
| `service:<service>` | a service |
| `external:<external>` | an outside system |
| `datastore:<datastore>` | a datastore |
| `component:<service>/<component>` | a component of a service |
| `endpoint:<service>/<endpoint>` | an endpoint of a service |
| `collection:<datastore>/<name>` | a collection (or table, bucket, topic) of a datastore, by its real name |

## system.yaml

```yaml
asbuilt: "0.1"
system: shop
about: Orders, payments and the customer site.

repos:                       # optional; without it the system is the one repo holding docs/design
  shop: { primary: true }
  shop-mobile: { url: https://github.com/example/shop-mobile, scan: false }

services:
  api:
    kind: service
    paths: [api/**]
    about: The HTTP API, and the jobs that run beside it.
    detect: [{ env: API_BASE_URL }]
  web:
    kind: web
    paths: [web/**]

externals:
  sendgrid:
    name: SendGrid
    detect: [{ package: pkg:npm/@sendgrid/mail }]
  payments:
    name: PayFast
    detect: [{ env: PAYMENTS_BASE_URL }]

datastores:
  main:
    kind: document
    engine: mongodb
    detect: [{ package: pkg:npm/mongodb }]
    collections:
      orders: {}
      customers: {}
      syncLog: {}

connections:
  - { from: service:web, to: service:api, via: http }
  - { from: service:api, to: datastore:main, via: driver }
  - { from: service:api, to: external:sendgrid, via: sdk }
  - { from: service:api, to: external:payments, via: http }
```

### Fields

**`asbuilt`** (required): the format version, a string. Only `system.yaml` carries it.

**`system`** (required): the system's id. **`about`**: a sentence or two in Markdown, on any item.

**`repos`**: map of repo id to `{ primary?, path?, url?, scan? }`. Exactly one repo is primary: the one holding the
design. A system of several repos is scanned as one (see [scan.md](scan.md#several-repos)): `path` is where a checkout
of another repo is, from the primary repo's root (`../billing`), for the scan to read it; the primary repo has no
`path`. `scan: false` marks a repo whose code calls into the system but is not scanned; its services are shown as such.

```yaml
repos:
  yard-planner: { primary: true }
  scan-function: { path: ../scan-function }
```

**`services`**: map of id to:

| Field | Required | Meaning |
| --- | --- | --- |
| `kind` | yes | `service`, `function`, `job`, `worker`, `web`, `cli`, `library`, `extension`, `other` |
| `paths` | yes | Globs, relative to its repo's root, of the files that make it up |
| `repo` | no | Repo id; defaults to the primary repo. Its `paths` match that repo's files only |
| `name` | no | Display name; defaults to the id |
| `detect` | no | How to recognise calls *to* this service from other code (see Detect) |

Code that runs inside another product (a Business Central extension, an editor extension, a CMS plugin) is a
service of kind `extension`. Code shared between services is a service of kind `library`. A file belongs to one service: overlapping `paths` are an
error once the scan sees a file matched by two. Services of different repos never overlap: each has its own files.

**`ignore`**: globs of files that belong to no service, even where a service's `paths` match them: tests, fixtures,
generated code. What they do isn't evidence for the design: a table only a test reads isn't in use.

```yaml
ignore: ["**/*.test.ts", "**/testing/**"]
```

**`externals`**: map of id to `{ name?, about?, detect? }`. An outside system: an API, a SaaS, another team's service.
An external that only calls in (a cron outside the repo, a webhook sender) has nothing in the code to detect, so
`detect` is optional.

**`datastores`**: map of id to:

| Field | Required | Meaning |
| --- | --- | --- |
| `kind` | yes | `relational`, `document`, `key-value`, `blob`, `queue`, `search`, `other` |
| `engine` | no | Free text: `postgres`, `mongodb`, `azure-blob`, `rabbitmq` |
| `in` | no | `external:<id>`, when the datastore is part of an outside system rather than the system's own: the tables of the product an extension runs in. Where the datastore is found, so is that external |
| `detect` | no | How to recognise access to it |
| `collections` | no | Map of real name to `{ about? }`: its tables, collections, containers or topics. The name is the match key. Without it, the collections the scan finds are shown but not compared |

**`connections`**: a list of `{ from, to, via?, contract?, about? }`. `from` and `to` are references to services,
externals or datastores. `via` is `http`, `sdk`, `driver`, `queue`, `import` or `other`. A connection has no id: the
pair `from`, `to` is its identity, so each pair appears once. A connection `via: http` may carry a `contract`, the shape
of what crosses it (see [Contracts](#contracts)).

**`extractors`**: map of id to `{ run, options?, about? }`: extractor programs the repository brings, for code the
built-in extractors don't read (see [facts.md](facts.md#the-protocol)). `run` is the command and its arguments, a list
of strings run without a shell, in the repository's root. `options` is handed to the program untouched. The id is the
extractor's, and can't be a built-in extractor's.

```yaml
extractors:
  django: { run: [python3, tools/asbuilt_django.py], options: { settings: shop.settings } }
```

A program is the repository's own code, so running one is up to whoever runs asbuilt: the command runs them unless
told `--no-programs`, and a program embedding asbuilt, which may be reading code it doesn't trust, runs them only
when it asks to.

### Detect

A list of matchers; code matches the item if it matches any of them.

| Matcher | Matches |
| --- | --- |
| `{ package: <purl> }` | Use of a package, named by [Package URL](https://github.com/package-url/purl-spec) without a version: `pkg:npm/@sendgrid/mail`, `pkg:pypi/sendgrid`, `pkg:nuget/SendGrid` |
| `{ env: <NAME> }` | A URL or connection string read from this environment variable, or from a setting such as a Business Central setup field, `Table.Field` (`Tracker Setup.Carrier Api Url`) |
| `{ host: <host> }` | A literal URL with this host (`api.sendgrid.com`). `*.` at the start matches any subdomain (`*.sendgrid.com`) |
| `{ host: <host>, route: true }` | On a service only: a literal URL with this host whose path ends in one of the service's routes. For a service served on a host that serves more than it, such as an extension's API on its product's host. A call it matches reaches only the services whose route hints match it, not an external or service that names the host by a plain `host` hint |

A URL's path ends in a route when its last segments are the route's, whatever comes before them: a base path the
route doesn't know of, such as Business Central's `/v2.0/{tenant}/{environment}`, is allowed.
`https://api.businesscentral.dynamics.com/v2.0/{}/production/api/harbourline/yard/v1.0/companies({})/containers` ends
in `GET /api/harbourline/yard/v1.0/companies({companyId})/containers`. A parameter of the route stands for any text in
its segment, including a part of the URL the code doesn't state (`{}`); a part the code doesn't state matches only a
parameter. The route's method must be the call's, unless it is `ANY` or the call states none.

Detect hints exist for what the scanner can't see on its own, such as a URL built at runtime from configuration. They
are data, never code, so a new hint never needs a new extractor.

## services/&lt;id&gt;.yaml

```yaml
components:
  routes:  { paths: [api/src/routes/**], about: HTTP handlers. }
  data:    { paths: [api/src/db/**] }
  clients: { paths: [api/src/clients/**] }
  jobs:    { paths: [api/src/jobs/**] }

endpoints:
  - { route: "GET /orders/{id}", component: routes, auth: user }
  - { route: POST /orders, component: routes, auth: user }
  - { route: POST /webhooks/payment, component: routes, auth: signature }
  - { route: "POST /orders/{id}/refund", component: routes, auth: user }
  - { route: "ANY /admin/**", component: routes, auth: user, role: admin }
  - { schedule: sendDailyDigest, cron: "0 7 * * *", component: jobs }

connections:      # optional; see below
  - { from: component:api/routes, to: component:api/data }
  - { from: component:api/data, to: collection:main/orders }
```

**`components`**: map of id to `{ paths, about? }`. Globs as for services, and every component's files lie inside its
service's `paths`. A file belongs to the first component, in file order, whose globs match it.

**`endpoints`**: a list of items, each with exactly one **trigger**, which is its match key:

| Trigger | Matches | Example |
| --- | --- | --- |
| `route` | An HTTP method (or `ANY`) and path | `POST /orders/{id}/refund` |
| `schedule` | A scheduled handler, by the name the framework registers it under, or the handler's name when it has none | `sendDailyDigest` |
| `topic` | A subscription to a queue, topic or event, by its name. With `source`, only a subscription with that source, or none stated, matches (see [facts.md](facts.md#facts)): `queue`, `pubsub`, `stream`, `storage`, `database`, `event`, `other` | `order-placed` |
| `action` | Something a client calls directly, by the name the code gives it: a Next.js server action's exported name, a Business Central page action's name (`"Release Order"` is `Release Order`) or a control add-in event handled by a page. A name may hold spaces, but not `#`. When two files have the same name, `file#name`; the file may hold spaces too | `deleteUser` |

Path parameters are written `{name}`; the scan treats `:id`, `{id}`, `[id]` and `<id>` alike, and compares paths
without regard to the parameter names.

**Route patterns.** A path segment `*` matches any one segment, and `**` any number of them, including none:
`ANY /api/admin/**` covers `POST /api/admin/tutors/promote` and `GET /api/admin`. A wildcard is always a whole
segment. A pattern is one endpoint standing for a group: every route it covers counts as designed, so the design lists
individual routes only where they matter. A route covered by a written route is matched to that; otherwise to the most
specific pattern covering it (most literal segments, then fewest wildcards, then a named method over `ANY`). A pattern
covers only routes whose files are in its own component, so a broad pattern for pages (`GET /**`) can't swallow an API
route the design forgot. A pattern that covers nothing in the code is planned, like any other endpoint.

**Auth.** `auth` says what a caller must present: `none`, `user` (a signed-in person), `service` (another system's
credentials), `signature` (a signed request, as webhooks are), `key` (a shared secret) or `other`. `role` narrows `user`
or `service` to a role: `{ auth: user, role: admin }`. Where an extractor reads a route's auth and it differs from the
design's, the diff reports a problem; `role` isn't compared.

**App settings.** A name the code reads from configuration rather than stating, as a queue named by an app setting, is
written `${NAME}`: the value of the setting `NAME`. The real name is in the deployment's settings, which the scan
doesn't read, so the design names the setting, as the code does: `{ topic: "${ORDERS_QUEUE}", component: jobs }`.
Extractors write a setting the same way, whatever its form in the code (see [facts.md](facts.md#app-settings)). It
works wherever a name is matched: a topic, a schedule's name, a collection.

**Queues.** A `queue` datastore lists its queues and topics as `collections`. Code that publishes to one, or
subscribes to it, reaches it as code that writes or reads a table does, so the connections to it are compared too.

Other endpoint fields: `component` (required, an id in this file), `id` (optional; see Ids), `cron` (for schedules;
shown, not matched), `once` (for schedules: `true` for work set to run once, later, such as a delayed task; compared
like `auth`; not with `cron`), `about`. Two endpoints of a service can't share an id. Nor can two of one component share a
route; two components can, as when a server answers one path differently by host. The code's route then goes to the
endpoint of the component its file is in, and the second endpoint needs an `id`, since the trigger gives both the same.

**`connections`**: as in `system.yaml`, between components of this service and the things it uses (components,
services, externals, datastores, collections). Inner connections are optional. When a service file has none, the scan's
inner connections are shown but not compared; when it has any, they are compared like the system's.

## Contracts

A **contract** says what crosses an HTTP connection: for each route the caller uses, the fields of the body the caller
sends (`request`) and of the body that comes back (`response`). It is written on the connection, in `system.yaml`, so a
change to it is reviewed like any other change to the design, and both sides are compared with it (see
[scan.md](scan.md#contracts)).

```yaml
connections:
  - from: service:scan-function
    to: service:yard-planner
    via: http
    contract:
      version: v1.0
      operations:
        "GET /api/harbourline/yard/v1.0/companies({companyId})/containers":
          response:
            value:
              - containerNo: string
                slot?: string
                kind?: string
        "POST /api/ClassifyScan":
          request:
            containerNo: string
            scanId: integer
```

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | no | A label for the agreed version of the contract: `v1.0`, `2`, any text on one line. Compared with the version the code states (below) |
| `operations` | yes | Map of route to what crosses it. The key is a route as an endpoint writes it, `POST /orders/{id}/refund`, without wildcards |
| `request`, `response` | no | The fields of the JSON body sent in the call, and of the body of the answer to it. A route needs at least one |

An operation's key names a route of the receiving side: the endpoint of the `to` service whose route is the same one,
whatever its parameters are called (`{id}` and `{companyId}` match). When `to` is an external, no endpoint is
scanned, so the operation's key is the route as the caller's URL ends in it, and only the caller's side is compared.
An operation's route is declared once per connection.

**Shapes.** A shape is a map of field name to what the field holds. A field's name is its real name in the body, as
the code spells it (`containerNo`, `@odata.etag`); it is the key, so it is also what the code is matched by. A name
that ends in `?` marks an optional field and the `?` isn't part of the name, so a field whose real name ends in `?`
can't be written. YAML needs a name like `@odata.etag` quoted, with its mark inside the quotes: `"@odata.etag?": string`.

| Written | Means |
| --- | --- |
| `containerNo: string` | A required field of this type |
| `slot?: string` | An optional field: the body may leave it out |
| `tags: string[]` | A required list of values of one type |
| `address:` followed by a map | A required object with these fields |
| `value:` followed by a list holding one map | A required list of objects with these fields |

The types are `string`, `number`, `integer`, `boolean`, `object` (an object whose fields aren't stated), `array` (a list
whose items aren't stated) and `any`. `date` and `datetime` are `string`: the body is JSON and holds text. `integer` and
`number` match each other, since JSON has one number type, and `any` matches every type. A field whose type isn't
stated is `any`. A shape is **closed** where it lists the fields of an object: a field that isn't listed isn't there.
`object`, `array` and `any` leave what is inside open: nothing in it is compared.

**Version.** `version` is only a label. It is compared with the version the code states, where the code states one:
a Business Central API page's `APIVersion`. A route that states its own version in its path (`/v1.0/`) is matched by
its path, not by this field. A contract that changes without a new `version` shows in the diff of the change, as any
edit of the design does; asbuilt doesn't judge whether an edit warrants a new version.

**What isn't a contract.** Status codes, headers, query parameters and path parameters are not compared; only the body.
A body that isn't JSON isn't described. Messages on a queue are not contracts here: a queue's topic is already a
collection of its datastore.

## Planned, drift and proposals

There is no status field. Every state comes from comparing the design with a scan:

| State | Meaning |
| --- | --- |
| both | In the design and found in the code |
| planned | In the design, not found in the code |
| drift | Found in the code, not in the design |
| unchecked | In the design, but nothing scanned for its kind where it would be (no extractor for that framework or client yet) |
| outside | In the design, and nothing in the code could show it: a caller from outside the system and its connections in |

A **proposal** is a change to the design that is not merged: a branch or a pull request. Approving a design change is
merging it; from then on its new items show as planned until the code catches up.

## Writing it

YAML's short `{ … }` form suits one-line items, but a comma inside it starts a new field, so text with commas must be
quoted: `{ about: "Pages, components and CSS." }`. Longer text reads better in the indented form, where commas are
safe:

```yaml
  pages:
    paths: [src/app/**]
    about: Pages, their client components, shared components and CSS.
```

## Extensions

Any object may carry fields whose names start with `x-`. asbuilt ignores them and keeps them; tools built on asbuilt use
them for their own data (`x-felix-patterns: [webhook-handler]`). Any other unknown field is an error.
