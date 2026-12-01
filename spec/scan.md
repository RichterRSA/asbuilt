# Scans and the diff

Version 0.1, draft.

A **scan** is what the code does, in the same shape as the design. The core builds it from the extractors' facts
([facts.md](facts.md)) and the design's paths and detect hints ([design.md](design.md)).

## From facts to a scan

1. **Place each file.** A file belongs to the service whose `paths` match it, and within that to the first component
   that matches. A file matched by two services is an error. A file matched by none is outside the system and its facts
   are dropped, with a count in the scan's summary.
2. **Endpoints.** `route`, `schedule` and `subscribe` facts become endpoints of the file's service and component.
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
        "create-order": { "route": "POST /orders", "component": "routes", "evidence": [ ... ] },
        "~POST /admin/reindex": { "route": "POST /admin/reindex", "component": "routes", "evidence": [ ... ] }
      }
    }
  },
  "connections": [
    { "from": "service:api", "to": "external:sendgrid", "evidence": [ ... ] }
  ],
  "summary": { "files": 41, "facts": 212, "outside": 3 }
}
```

Endpoints found in the code take the design's id when their match key matches a designed endpoint, and a provisional
`~` id otherwise.

## The diff

Comparing a design with a scan gives every item and connection one state: **both**, **planned** (design only) or
**drift** (code only). Inner connections of a service are compared only when its service file declares some.

`asbuilt check` exits non-zero when the diff has drift, or, given a list of planned items for a branch, when any of them
is still missing. Tools decide whether that blocks a merge or only warns.
