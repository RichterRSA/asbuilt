# asbuilt

**Status: early. The format is a 0.x draft; the scanner reads Next.js, Fastify, Express, Azure Functions (Node.js and Python), AL (Business Central), Prisma, Kysely and MongoDB (the driver and Mongoose),
imports, outbound HTTP and environment variables in TypeScript and JavaScript, the same and Azure SDK tables, blobs and
queues in Python, and runs extractor programs a repository
brings for anything else.**

asbuilt keeps an architecture design and the code it describes in step.

- **The design** is a few YAML files in your repo: the services, the outside systems they call, the data they keep,
  their endpoints and how it all connects. You write it and review it like code.
- **The scan** reads the code and finds the same things: routes, scheduled jobs, SDKs and drivers in use, outbound HTTP
  calls, database collections. It is deterministic: no network, no models.
- **The diff** compares them. Every item is in **both**, **planned** (designed, not built) or **drift** (built, not
  designed), **unchecked** when nothing could look for it yet, or **outside** for callers from outside the system,
  which no code can show. Run it in CI and the design can't quietly go stale.

The name is from building: the *as-built drawings* record what was actually built, next to the design.

Architecture docs usually rot because nothing checks them. Diagram-from-code tools have nothing to check against.
asbuilt keeps both halves and shows the difference. That also makes the design something coding agents can rely on.

## The format

```yaml
# docs/design/system.yaml
asbuilt: "0.1"
system: shop
services:
  api: { kind: service, paths: [api/**] }
  web: { kind: web, paths: [web/**] }
externals:
  sendgrid: { detect: [{ package: pkg:npm/@sendgrid/mail }] }
datastores:
  main: { kind: document, engine: mongodb, collections: { orders: {} } }
connections:
  - { from: service:web, to: service:api, via: http }
  - { from: service:api, to: external:sendgrid }
  - { from: service:api, to: datastore:main }
```

- [spec/design.md](spec/design.md): the design files
- [spec/facts.md](spec/facts.md): how extractors report what they find, in any language
- [spec/scan.md](spec/scan.md): how facts become a scan, and the diff
- [spec/init.md](spec/init.md): `asbuilt init`, drafting a design from the code
- [examples/shop](examples/shop): a small system whose design and code disagree on purpose
- [examples/notes](examples/notes): a Next.js and Prisma app, to scan
- [examples/clinic](examples/clinic): an Express API whose routers are mounted across files

## Running it

```
npx @richterrsa/asbuilt diff            # the design in docs/design compared with the code here
npx @richterrsa/asbuilt check           # the same; exits 1 on drift
npx @richterrsa/asbuilt check --base origin/main   # only what the work since main moved, for CI
npx @richterrsa/asbuilt rename --base origin/main  # write the likely renames since main into the design
npx @richterrsa/asbuilt init            # draft a design from the code (--add: add the drift to an existing one)
npx @richterrsa/asbuilt init . ../billing   # one design of two repos, in this one
npx @richterrsa/asbuilt map --out map.html   # an interactive map of the design and the code (--diff: colour it by the diff)
npx @richterrsa/asbuilt facts           # what the extractors found
```

```
$ asbuilt diff examples/notes
drift 2, planned 2, unchecked 0, both 15

In the code, not the design (2)
  endpoint:web/get-api-export  GET /api/export  src/app/api/export/route.ts:3
  collection:db/Tag  write  src/lib/notes.ts:11

In the design, not the code (2)
  endpoint:web/post-api-notes-id-share
  collection:db/audit_events
```

When a service has code asbuilt couldn't follow (calls whose URL it can't read, imports it can't resolve, files in a
language no extractor reads), `diff` and `check` add a "What asbuilt couldn't see" section. It is a warning: it never
fails a check, but it says where the diff may be missing something.

## Contracts

A connection `via: http` can say what crosses it: for each route, the fields of the body sent and of the body that
comes back.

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
```

asbuilt reads each side's shape from the code (Zod and TypeScript on Fastify, Express, Next.js and Azure Functions
handlers, `fetch`, `requests` and `httpx` calls, Business Central API pages) and `diff` and `check` report a field
needed and not sent, a field sent and not read, a type or a version that differs, with the file and line of each side.
Where a shape can't be read it is a blind spot, never a guess. See [spec/design.md](spec/design.md#contracts).

## The map

`asbuilt map --out map.html` writes one page, with nothing loaded from elsewhere, that draws the system: the services,
datastores, externals and connections; inside each service; each datastore's tables, from its Prisma schema or SQL
files; and the processes, the steps each endpoint takes from its guard to the tables it writes and the systems it
calls. With `--diff`, every box and arrow is coloured by whether it is in both, planned or drift. Processes are traced
through TypeScript and JavaScript symbols, and through Python and AL call graphs. See
[the spec](spec/scan.md#the-map).

## Several repos

A system whose code is in several repos has one design, in one of them. `asbuilt init <repo> <repo>…` drafts it:
each service tagged with its repo, and the calls between repos drawn, where a call's URL path ends in a route of a
service in another repo. `check` reads the other repos from their `path`, or where `--repo <id>=<dir>` says; a repo
it can't find is left unchecked, so a check in one repo still works on its own.

```yaml
# docs/design/system.yaml
repos:
  yard-planner: { primary: true }
  scan-function: { path: ../scan-function }
services:
  yard-planner:
    kind: extension
    paths: ["**"]
    repo: yard-planner
    detect: [{ host: api.businesscentral.dynamics.com, route: true }]   # its API, on Business Central's host
  scan-function:
    kind: function
    paths: ["**"]
    repo: scan-function
    detect: [{ env: Yard Setup.Scanner Api Url }]   # the setup field the extension calls it at
```

See [examples/yard](examples/yard).

## In CI

`check --base <ref>` checks the code at the base too, in a temporary worktree, and fails only on what the change
itself does: drift it adds, designed code it removes, design problems it brings. Drift the base already had doesn't
fail every pull request, and planned items never fail. An endpoint whose route changed, with the same handler, shows
as a likely rename, and `asbuilt rename --base <ref>` writes the new route into the design under its old id.
`--markdown` writes the report for a job summary:

```yaml
- uses: actions/checkout@v4
  with: { fetch-depth: 0 }          # the base commit has to be there
- run: npx @richterrsa/asbuilt@0.6.0 check --base origin/${{ github.base_ref }} --markdown >> "$GITHUB_STEP_SUMMARY"
```

## As a library

```ts
import { checkRepo, compareDiffs } from "@richterrsa/asbuilt";

const checked = await checkRepo("/path/to/clone"); // the design from docs/design, the scan, the diff
if (checked.ok) console.log(checked.diff.items.filter((item) => item.state === "drift"));
```

`checkRepo(root, { repos: { billing: "/path/to/billing" } })` reads a design's other repos from the folders given,
never from the design's own `path`s. `draftRepo`/`draftRepos` draft a design, and `systemYaml`, `serviceYaml` and
`writeDesign` write one as `init` does.

`compareDiffs(base, branch)` says what a change moved: new drift, planned items now built, items gone, drift
resolved, and likely renames. It is what a review wants, since the base's own drift isn't the change's. Untrusted code
is fine: asbuilt reads files, never runs them, and doesn't follow links. The extractor programs a design declares run
only with `checkRepo(root, { programs: true })`, for a repository you trust.

## Any language

Extractors report small facts ("this file registers `POST /orders`", "this line writes to `orders`"); the core does the
rest. An extractor can be any program that reads a list of files and writes facts as JSON Lines
([the protocol](spec/facts.md#the-protocol)), so a new framework or language doesn't need changes to asbuilt itself.
The design names the programs its repository brings:

```yaml
# docs/design/system.yaml
extractors:
  django: { run: [python3, tools/asbuilt_django.py] }
```

## Plan

1. The design format, its JSON Schemas and a validator. *(done)*
2. Scanner core, the diff and the `asbuilt` command; extractors for Next.js and Prisma. *(done)*
3. More TypeScript: Fastify, Kysely, imports, packages, outbound HTTP and environment variables (externals and the
   connections between services and components); extractor programs over the protocol. *(done)* Azure Functions
   *(done)*. Express *(done)*. MongoDB and Mongoose *(done)*.
4. Likely renames *(done)*, and `init`: draft a design from the code *(done)*, of one repo or several *(done)*.
   `map`: the design and the code as one interactive page *(done)*, and blind spots reported *(done)*.
5. More languages: ast-grep rules, so most frameworks need no program. The parser is in (`@ast-grep/napi` with its
   Python grammar, in `src/extract/py/`), and Azure Functions in Python is the first extractor to use it *(done)*. Next:
   Django and FastAPI, then rules a repository can bring.
6. Contracts: the shape of what crosses an HTTP connection, compared on both sides *(done)*.

## License

MIT
