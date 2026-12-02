import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadDesign } from "../design/load.ts";
import { type Diff, diff } from "./diff.ts";
import { scanRepo } from "./run.ts";

const AL = fileURLToPath(new URL("../../examples/al", import.meta.url));

function states(result: Diff): Record<string, string> {
  return Object.fromEntries([...result.items, ...result.connections].map((item) => [item.ref, item.state]));
}

describe("the AL example", async () => {
  const loaded = await loadDesign(`${AL}/docs/design`);
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.problems));
  const scan = await scanRepo(AL, loaded.design);
  const result = diff(loaded.design, scan);

  it("finds the API, the subscribers, the jobs, the tables and the dependency, and what the design leaves unbuilt", () => {
    const wanted = Object.entries(states(result)).filter(([ref]) => !ref.startsWith("endpoint:tracker/p"));
    expect(Object.fromEntries(wanted)).toEqual({
      "service:tracker": "both",
      "component:tracker/api": "both",
      "component:tracker/dispatch": "both",
      "component:tracker/notify": "both",
      "component:tracker/carrier": "both",
      "endpoint:tracker/get-api-gullwing-tracking-v1-0-companies-company-id-parcels": "both",
      "endpoint:tracker/get-api-gullwing-tracking-v1-0-companies-company-id-parcels-id": "both",
      "endpoint:tracker/topic-codeunit-sales-post-on-after-post-sales-doc": "both",
      "endpoint:tracker/topic-table-customer-on-after-validate-event-blocked": "both",
      "endpoint:tracker/schedule-parcel-notifier": "both",
      "endpoint:tracker/schedule-parcel-dispatcher": "both",
      "datastore:tracker-tables": "both",
      "collection:tracker-tables/Parcel": "both",
      "collection:tracker-tables/Parcel Event": "both",
      "collection:tracker-tables/Tracker Setup": "both",
      "datastore:base-tables": "both",
      "collection:base-tables/Customer": "both",
      "collection:base-tables/Job Queue Entry": "both",
      "component:tracker/screens": "both",
      "endpoint:tracker/action-release-parcel": "both",
      "endpoint:tracker/action-events": "both",
      "endpoint:tracker/action-map-ready": "both",
      "endpoint:tracker/action-parcel-picked": "both",
      "external:business-central": "both",
      "external:depot-base": "both",
      "external:carrier": "both",
      "external:carrier-api": "both",
      "service:tracker external:depot-base": "both",
      "service:tracker external:carrier": "both",
      "service:tracker external:carrier-api": "both",
      "service:tracker datastore:tracker-tables": "both",
      "service:tracker datastore:base-tables": "both",
    });
    const planned = result.items.filter((item) => item.state === "planned").map((item) => item.ref);
    expect(planned).toHaveLength(1);
    expect(result.items.filter((item) => item.state === "drift")).toEqual([]);
  });

  it("reads the standard OData paths and what the schedules and the topic say", () => {
    const endpoints = scan.services.tracker?.endpoints ?? {};
    const values = Object.values(endpoints).map((endpoint) => endpoint.value);
    expect(values).toContain(
      "POST /api/gullwing/tracking/v1.0/companies({companyId})/parcels({id})/Microsoft.NAV.MarkDelivered",
    );
    expect(values).not.toContain("DELETE /api/gullwing/tracking/v1.0/companies({companyId})/parcels({id})");
    expect(endpoints["topic-codeunit-sales-post-on-after-post-sales-doc"]?.source).toBe("event");
  });

  it("raises no warnings for the example", () => {
    expect(scan.warnings).toBeUndefined();
  });
});
