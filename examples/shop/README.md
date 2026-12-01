# Example: shop

A small two-service system used by asbuilt's tests and docs: a Fastify API with a cron job, Mongo, SendGrid and a
payment provider over HTTP, and a Next.js site that calls the API. The code is never run; it only has to be realistic.

Its design (`docs/design/`) and its code disagree on purpose:

| Item | State |
| --- | --- |
| `endpoint:api/post-orders-id-refund` | planned: designed, not built yet |
| `POST /admin/reindex` | drift: built, not in the design |
| `https://api.fx-rates.example` | drift: an outside system the design doesn't know |
| Everything else | both |
