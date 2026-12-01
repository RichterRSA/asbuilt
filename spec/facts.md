# Extractors and facts

Version 0.1, draft.

An **extractor** reads code in one language or framework and reports **facts**: small, local observations such as
"this file registers `POST /orders`" or "this line calls `collection('orders')`". Extractors know nothing about the
design. The core turns facts into a scan and compares it with the design (see [scan.md](scan.md)).

Keeping extractors this small is what makes new languages cheap: an extractor only has to find things, never decide
what they mean.

## Kinds of extractor

1. **Built-in.** Shipped with asbuilt for common stacks.
2. **Rules.** ast-grep rules in YAML, each mapping a pattern's captures to a fact. ast-grep parses many languages via
   tree-sitter, so most framework support needs rules only. Rules can ship with asbuilt or live in the scanned repo.
3. **Programs.** Any executable that speaks the protocol below, written in whatever suits the language: Python's `ast`,
   Roslyn for C#, ts-morph for TypeScript. For anything that needs types or real resolution.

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

`files` lists the files to read, relative to `root` (an extractor may ignore files it doesn't understand). `options` is
the extractor's configuration from the design's settings, passed through untouched.

The program writes facts to standard output as JSON Lines, one fact per line, and exits 0. Standard error is a log for
people. A non-zero exit fails the scan, naming the extractor. The core ignores fact kinds it doesn't know, with a
warning, so newer extractors work with older cores.

## Facts

Every fact has:

| Field | Meaning |
| --- | --- |
| `fact` | Its kind (below) |
| `at` | `{ file, line, endLine? }`: where it is, `file` relative to the root, lines from 1 |
| `by` | The extractor's id; the core fills it in for programs |

| Kind | Fields | Example |
| --- | --- | --- |
| `route` | `method`, `path`, `handler?`, `request?`, `response?` | A handler for `POST /orders`. `request` and `response` are JSON Schemas when the extractor can read them from validation code |
| `schedule` | `name`, `cron?`, `handler?` | A timer or cron registration |
| `subscribe` | `topic`, `handler?` | A handler for a queue or topic |
| `action` | `name`, `file` | A function the client calls directly, such as an export of a `"use server"` file |
| `publish` | `topic` | Code that sends to a queue or topic |
| `package` | `package` (a purl) | Use of a package that matters: an SDK, a driver. Not every import |
| `http` | `method?`, `url` | An outbound HTTP call. `url` is `{ literal }` or `{ env, path? }` when built from an environment variable |
| `env` | `name` | A read of an environment variable |
| `data` | `store`, `collection`, `op` | Access to a collection or table. `store` is `{ package }` or `{ env }`, whatever identifies the client; `op` is `read`, `write`, `delete` or `index` |
| `import` | `to` | This file imports `to`, another file in the repo |

`handler` is the name of the function that handles the trigger, when it has one (`orderRoutes.createOrder`, or the
function's own name). It is what lets the diff recognise a renamed route: same handler, new path.

Examples, one per line on the wire:

```json
{"fact":"route","method":"POST","path":"/orders","at":{"file":"api/src/routes/orders.ts","line":14},"by":"fastify"}
{"fact":"schedule","name":"sendDailyDigest","cron":"0 7 * * *","at":{"file":"api/src/jobs/digest.ts","line":9},"by":"node-cron"}
{"fact":"package","package":"pkg:npm/@sendgrid/mail","at":{"file":"api/src/clients/mail.ts","line":1},"by":"packages"}
{"fact":"http","method":"POST","url":{"env":"PAYMENTS_BASE_URL","path":"/charges"},"at":{"file":"api/src/clients/payments.ts","line":8},"by":"fetch"}
{"fact":"data","store":{"package":"pkg:npm/mongodb"},"collection":"orders","op":"write","at":{"file":"api/src/db/orders.ts","line":21},"by":"mongodb"}
```

## Extractors are deterministic

The same files give the same facts, in any order. No network, no models, no clock. That is what lets a scan run on
every branch and be trusted when it disagrees with the design.
