# asbuilt

**Status: early. The format is a 0.x draft and there is no scanner yet.**

asbuilt keeps an architecture design and the code it describes in step.

- **The design** is a few YAML files in your repo: the services, the outside systems they call, the data they keep,
  their endpoints and how it all connects. You write it and review it like code.
- **The scan** reads the code and finds the same things: routes, scheduled jobs, SDKs and drivers in use, outbound HTTP
  calls, database collections. It is deterministic: no network, no models.
- **The diff** compares them. Every item is in **both**, **planned** (designed, not built) or **drift** (built, not
  designed). Run it in CI and the design can't quietly go stale.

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
- [examples/shop](examples/shop): a small system whose design and code disagree on purpose

## Any language

Extractors report small facts ("this file registers `POST /orders`", "this line writes to `orders`"); the core does the
rest. An extractor is a set of [ast-grep](https://ast-grep.github.io) rules or any program that writes JSON lines, so a
new framework or language doesn't need changes to asbuilt itself.

## Plan

1. The design format, its JSON Schemas and a validator. *(here now)*
2. Scanner core: fact protocol, placing files, resolving targets, the scan.
3. First extractors: TypeScript (Fastify, Express, Next.js, Azure Functions, MongoDB, fetch, known SDKs).
4. Diff and the `asbuilt` command: `check`, `scan`, `diff`, `init` (draft a design from the code).
5. More languages, by rules first.

## License

MIT
