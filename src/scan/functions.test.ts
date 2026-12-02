import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadDesign } from "../design/load.ts";
import { type Diff, diff } from "./diff.ts";
import { scanRepo } from "./run.ts";

const FUNCTIONS = fileURLToPath(new URL("../../examples/functions", import.meta.url));

function states(result: Diff): Record<string, string> {
  return Object.fromEntries([...result.items, ...result.connections].map((item) => [item.ref, item.state]));
}

describe("the functions example", async () => {
  const loaded = await loadDesign(`${FUNCTIONS}/docs/design`);
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.problems));
  const scan = await scanRepo(FUNCTIONS, loaded.design);
  const result = diff(loaded.design, scan);

  it("finds the functions, the queue between them, and what the design leaves unbuilt", () => {
    expect(states(result)).toEqual({
      "service:api": "both",
      "component:api/http": "both",
      "component:api/workers": "both",
      "endpoint:api/post-api-invoices": "both",
      "endpoint:api/get-api-invoices-id": "both",
      "endpoint:api/schedule-send-reminders": "both",
      "endpoint:api/topic-invoice-render": "both",
      "endpoint:api/post-api-invoices-id-void": "planned",
      "datastore:jobs": "both",
      "collection:jobs/invoice-render": "both",
      "service:api datastore:jobs": "both",
    });
  });

  it("reports an anonymous function the design says needs a key", () => {
    expect(result.problems).toEqual([
      {
        message: "endpoint:api/post-api-invoices: the design says auth: key, the code auth: none.",
        file: "src/functions/invoices.ts",
        line: 18,
      },
    ]);
  });

  it("reads the route prefix, the constraint and the trigger's source", () => {
    expect(scan.services.api?.endpoints["get-api-invoices-id"]?.value).toBe("GET /api/invoices/{id}");
    expect(scan.services.api?.endpoints["topic-invoice-render"]?.source).toBe("queue");
  });
});
