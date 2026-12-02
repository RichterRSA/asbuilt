import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadDesign } from "../design/load.ts";
import { type Diff, diff } from "./diff.ts";
import { scanRepo } from "./run.ts";

const CLINIC = fileURLToPath(new URL("../../examples/clinic", import.meta.url));

function states(result: Diff): Record<string, string> {
  return Object.fromEntries([...result.items, ...result.connections].map((item) => [item.ref, item.state]));
}

describe("the clinic example", async () => {
  const loaded = await loadDesign(`${CLINIC}/docs/design`);
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.problems));
  const scan = await scanRepo(CLINIC, loaded.design);
  const result = diff(loaded.design, scan);

  it("finds the routes of routers mounted across files, at their full paths", () => {
    expect(states(result)).toEqual({
      "service:api": "both",
      "component:api/routes": "both",
      "component:api/main": "both",
      "endpoint:api/get-healthz": "both",
      "endpoint:api/get-api-patients": "both",
      "endpoint:api/post-api-patients": "both",
      "endpoint:api/get-api-patients-id": "both",
      "endpoint:api/get-api-patients-id-notes": "both",
      "endpoint:api/post-api-patients-id-notes": "both",
      "endpoint:api/get-api-appointments": "both",
      "endpoint:api/post-api-appointments": "both",
      "endpoint:api/post-api-appointments-id-reschedule": "planned",
      "endpoint:api/delete-api-appointments-id": "drift",
    });
    expect(result.problems).toEqual([]);
  });

  it("names each route's handler", () => {
    const handlers = (id: string) => scan.services.api?.endpoints[id]?.handlers;
    expect(handlers("post-api-patients-id-notes")).toEqual(["addNote"]);
    expect(handlers("get-api-appointments")).toEqual(["listAppointments"]);
    expect(handlers("get-healthz")).toEqual(["health"]);
  });
});
