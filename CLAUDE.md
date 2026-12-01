# asbuilt

A design format for software architecture, a deterministic scanner, and the diff between them. Public, MIT.

- `spec/` is the contract. Change the spec and the code together; the spec wins when they disagree.
- `src/design/schema.ts` is the source of the JSON Schemas in `schema/`. Run `pnpm schema` after changing it; a test
  fails when they are out of date.
- `examples/` are realistic systems used as test fixtures. Never real or client code.
- Extractors never use the network, a clock or a model. The same files give the same facts.

Code: TypeScript `strict` with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. No `any`; no `as` except
directly after a parse or in a test. Named exports; `src/index.ts` is the only re-exporting file. Functions and plain
objects. Files at most 400 lines (tests 800). Comments say what the code does or why, never its history.

Checks: `pnpm typecheck`, `pnpm test`, `pnpm lint`.
