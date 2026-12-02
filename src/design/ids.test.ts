import { describe, expect, it } from "vitest";
import { endpointId, slug } from "./ids.ts";

describe("endpointId", () => {
  it("is the written id when there is one", () => {
    expect(endpointId({ id: "payment-hook", route: "POST /hooks/payfast", component: "routes" })).toBe("payment-hook");
  });

  it("is made from the trigger otherwise", () => {
    const made = [
      [{ route: "GET /orders/{id}/refund", component: "c" }, "get-orders-id-refund"],
      [{ route: "GET /orders/:id", component: "c" }, "get-orders-id"],
      [{ route: "GET /", component: "c" }, "get"],
      [{ route: "ANY /api/v2/[...slug]", component: "c" }, "any-api-v2-slug"],
      [{ schedule: "sendDailyDigest", component: "c" }, "schedule-send-daily-digest"],
      [{ schedule: "HTTPRetryJob", component: "c" }, "schedule-http-retry-job"],
      [{ topic: "order.placed", component: "c" }, "topic-order-placed"],
    ] as const;
    for (const [endpoint, id] of made) expect(endpointId(endpoint)).toBe(id);
  });
});

describe("slug", () => {
  it("always gives a valid id", () => {
    expect(slug("2fa")).toBe("e-2fa");
    expect(slug("a".repeat(80))).toHaveLength(63);
    expect(slug(`${"ab-".repeat(21)}c`)).toMatch(/^[a-z][a-z0-9-]*[a-z0-9]$/);
  });

  it("ends a long id in a hash, after whole words, so long triggers that start alike differ", () => {
    const base = "POST /api/acme/docs/v1.0/companies({companyId})/salesOrders({id})/Microsoft.NAV.";
    const release = slug(`${base}release`);
    const reopen = slug(`${base}reopen`);
    expect(release).not.toBe(reopen);
    for (const id of [release, reopen]) {
      expect(id.length).toBeLessThanOrEqual(63);
      expect(id).toMatch(/^post-api-acme-docs-v1-0-companies-company-id-sales-[0-9a-f]{8}$/);
    }
    expect(slug(`${base}release`)).toBe(release);
  });
});
