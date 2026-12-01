# Scans and the diff

Version 0.1, draft.

A **scan** is what the code does, in the same shape as the design. The core builds it from the extractors' facts
([facts.md](facts.md)) and the design's paths and detect hints ([design.md](design.md)).

## From facts to a scan

1. **Place each file.** A file belongs to the service whose `paths` match it, and within that to the first component
   that matches. A file matched by two services is an error. A file matched by none is outside the system and its facts
   are dropped, with a count in the scan's summary.
2. **Endpoints.** `route`, `schedule`, `subscribe` and `action` facts become endpoints of the file's service and
   component. A route covered by a route pattern in the design takes that pattern's id (see
   [design.md](design.md#servicesidyaml)); the pattern is in both as long as it covers at least one route. A route
   matched to an endpoint of a different component than the file it is in is reported as **misplaced**, so a broad
   pattern (`GET /**` for pages) can't quietly swallow routes that belong elsewhere.
3. **Targets.** Each `package`, `http`, `data` and `publish` fact is resolved to what it reaches, using the design's
   detect hints and collection names:
   - a service, external or datastore whose `detect` matches;
   - for `data`, the datastore that matches `store`, then the collection whose name matches;
   - otherwise a provisional item with an id starting with `~` (`~pkg:npm/stripe`, `~env:LEDGER_URL`,
     `~host:api.example.com`), which shows as drift.
4. **Connections.** Each resolved fact gives a connection from the fact's service (and component) to its target. An
   `import` between files of different components or services gives a connection between them.
5. **Evidence.** Every item and connection keeps the facts that produced it, so a viewer can open the exact line.

## The scan's shape

```json
{
  "asbuilt": "0.1",
  "commit": "9f1c2e4",
  "services": {
    "api": {
      "components": { "routes": { "evidence": [ ... ] } },
      "endpoints": {
        "post-orders": { "route": "POST /orders", "component": "routes", "evidence": [ ... ] },
        "post-admin-reindex": { "route": "POST /admin/reindex", "component": "routes", "evidence": [ ... ] }
      }
    }
  },
  "connections": [
    { "from": "service:api", "to": "external:sendgrid", "evidence": [ ... ] }
  ],
  "summary": { "files": 41, "facts": 212, "outside": 3 }
}
```

Endpoints found in the code take the id of the designed endpoint their match key matches, or the id their trigger makes
(see [design.md](design.md#ids-and-references)). Only targets the design doesn't know, which have no name to make an
id from, get a provisional `~` id.

## The diff

Comparing a design with a scan gives every item and connection one state: **both**, **planned** (design only) or
**drift** (code only). Inner connections of a service are compared only when its service file declares some.

**Likely renames.** Given the previous scan, an endpoint that is now planned (in the design, gone from the code) and one
that is now drift (in the code, not in the design) are reported as a likely rename when they share a service, a kind of
trigger and a handler, or, for handlers with no name (inline functions are common), a file where they are the only
such pair. Accepting it changes the design entry's trigger and writes its old id into it, so the endpoint
keeps its history:

```yaml
  - { id: post-webhooks-payment, route: POST /hooks/payfast, component: routes }
```

`asbuilt check` exits non-zero when the diff has drift, or, given a list of planned items for a branch, when any of them
is still missing. Tools decide whether that blocks a merge or only warns.
