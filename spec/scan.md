# Scans and the diff

Version 0.1, draft.

A **scan** is what the code does, in the same shape as the design. The core builds it from the extractors' facts
([facts.md](facts.md)) and the design's paths and detect hints ([design.md](design.md)).

## From facts to a scan

1. **Place each file.** A file belongs to the service whose `paths` match it, and within that to the first component
   that matches. A file matched by two services is an error. A file matched by none is outside the system and its facts
   are dropped, with a count in the scan's summary.
2. **Endpoints.** `route`, `schedule`, `subscribe` and `action` facts become endpoints of the file's service. A fact
   takes the id of the designed endpoint it matches (see [design.md](design.md#servicesidyaml)): a route the endpoint
   that names it exactly, else the most specific pattern of the file's component that covers it. Several routes under
   one pattern make one endpoint, which lists the routes it covers. A route written out in the design for one component
   but found in a file of another is reported as **misplaced**. A fact that matches nothing gets the id its trigger
   makes, with `-2`, `-3` added if a designed endpoint or another trigger has it already.
3. **Targets.** Each `package`, `http`, `data` and `publish` fact is resolved to what it reaches, using the design's
   detect hints and collection names:
   - a service, external or datastore whose `detect` matches;
   - for `data`, the datastore that matches `store`, then the collection whose name matches;
   - otherwise a provisional item with an id starting with `~` (`~pkg:npm/stripe`, `~env:LEDGER_URL`,
     `~host:api.example.com`), which shows as drift.
4. **Connections.** Each resolved fact gives a connection from the fact's service (and component) to its target. An
   `import` between files of different components or services gives a connection between them.
5. **Evidence.** Every item and connection keeps the facts that produced it, so a viewer can open the exact line.
6. **Coverage.** Each extractor says what it looked for and where: a kind of fact under a folder (`route` under `web/`,
   for a Next.js app there), and for `data`, which client (`pkg:npm/@prisma/client`). A designed item is only missing
   from the code if something looked for it; otherwise it is **unchecked**. Without this, a design whose externals no
   extractor can see yet would be all "planned", and the real gaps would drown.

## The scan's shape

```json
{
  "asbuilt": "0.1",
  "commit": "9f1c2e4",
  "services": {
    "api": {
      "files": 41,
      "components": { "routes": { "files": 12 } },
      "endpoints": {
        "post-orders": { "trigger": "route", "value": "POST /orders", "component": "routes", "evidence": [ ... ] },
        "any-admin": { "trigger": "route", "value": "ANY /admin/**", "component": "routes",
                       "covers": ["GET /admin/stats", "POST /admin/reindex"], "evidence": [ ... ] }
      },
      "checked": ["route", "action"]
    }
  },
  "datastores": {
    "main": { "collections": { "orders": { "ops": ["read", "write"], "evidence": [ ... ] } }, "evidence": [ ... ] }
  },
  "connections": [{ "from": "service:api", "to": "datastore:main", "evidence": [ ... ] }],
  "inner": [{ "from": "component:api/data", "to": "collection:main/orders", "evidence": [ ... ] }],
  "covers": [{ "kind": "route", "root": "" }, { "kind": "data", "root": "", "store": { "package": "pkg:npm/mongodb" } }],
  "conflicts": [],
  "summary": { "files": 212, "facts": 640, "outside": 3 }
}
```

`evidence` entries are `{ file, line, by }`. `checked` lists the kinds of fact some extractor looked for in the
service's files.

Endpoints found in the code take the id of the designed endpoint their match key matches, or the id their trigger makes
(see [design.md](design.md#ids-and-references)). Only targets the design doesn't know, which have no name to make an
id from, get a provisional `~` id.

## The diff

Comparing a design with a scan gives every item and connection one state: **both**, **planned** (design only),
**drift** (code only) or **unchecked** (design only, where nothing looked). Collections are compared only for
datastores that list them, and inner connections only when the service file declares some. Misplaced routes and files
claimed by two services are reported as problems.

**Likely renames.** Given the previous scan, an endpoint that is now planned (in the design, gone from the code) and one
that is now drift (in the code, not in the design) are reported as a likely rename when they share a service, a kind of
trigger and a handler, or, for handlers with no name (inline functions are common), a file where they are the only
such pair. Accepting it changes the design entry's trigger and writes its old id into it, so the endpoint
keeps its history:

```yaml
  - { id: post-webhooks-payment, route: POST /hooks/payfast, component: routes }
```

## The command

```
asbuilt facts [repo]                      the facts, as JSON Lines
asbuilt scan  [repo] [--design <dir>]     the scan, as JSON
asbuilt diff  [repo] [--design <dir>]     the diff: drift, planned and problems in full; --all lists the rest
asbuilt check [repo] [--design <dir>]     the diff; exits 1 on drift or a problem
```

The files scanned are those git tracks or would track (so `.gitignore` applies), or every file outside `.git` and
`node_modules` when the folder isn't a repository. Tools decide whether a failed check blocks a merge or only warns.
