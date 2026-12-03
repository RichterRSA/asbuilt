import { describe, expect, it } from "vitest";
import type { MapFlow } from "./flows.ts";
import { foldFlows } from "./fold.ts";
import type { MapFlowStep } from "./trace-steps.ts";

function makeFlow(id: string, service: string, steps: MapFlowStep[]): MapFlow {
  return {
    id,
    service,
    domain: "d",
    trigger: "action",
    value: id,
    file: "src/a.al",
    line: 1,
    modules: [],
    tables: [],
    externals: [],
    steps,
  };
}

describe("foldFlows", () => {
  it("folds read-only shared sub-processes by fan-in count while preserving children", () => {
    const flows = [0, 1, 2, 3].map((i) =>
      makeFlow(`f${i}`, "svc", [
        {
          kind: "call",
          label: "LoadMailbox",
          children: [{ kind: "db", label: "Read Mailbox", op: "read", target: "Mailbox" }],
        },
        { kind: "db", label: "Update Order", op: "write", target: "Order" },
      ]),
    );
    foldFlows(flows);
    const first = flows[0]?.steps?.[0];
    expect(first).toMatchObject({
      kind: "call",
      label: "LoadMailbox",
      folded: true,
      foldReason: "shared",
      sharedFlowCount: 4,
    });
    expect(first?.children).toHaveLength(1);
    expect(flows[0]?.steps?.[1]?.folded).toBeUndefined();
  });

  it("never folds a high fan-in sub-process whose subtree contains writes or deletes", () => {
    const flows = [0, 1, 2, 3].map((i) =>
      makeFlow(`f${i}`, "svc", [
        {
          kind: "call",
          label: "WriteSyncLog",
          children: [{ kind: "db", label: "Insert Sync Log", op: "write", target: "Sync Log" }],
        },
      ]),
    );
    foldFlows(flows);
    const first = flows[0]?.steps?.[0];
    expect(first?.folded).toBeUndefined();
    expect(first?.foldReason).toBeUndefined();
  });

  it("folds shared sub-processes by configurable service fraction", () => {
    const flows = [0, 1, 2, 3].map((i) =>
      makeFlow(`f${i}`, "svc", [
        i < 2
          ? {
              kind: "call",
              label: "AcquireToken",
              children: [{ kind: "external", label: "POST /token", target: "external:oauth" }],
            }
          : { kind: "db", label: "Read Config", op: "read", target: "Config" },
      ]),
    );
    foldFlows(flows, undefined, { sharedMinFlows: 10, sharedFraction: 0.5 });
    expect(flows[0]?.steps?.[0]).toMatchObject({
      label: "AcquireToken",
      folded: true,
      foldReason: "shared",
      sharedFlowCount: 2,
    });
  });

  it("folds read-only prep subtrees and merges adjacent prep/read steps", () => {
    const flows = [
      makeFlow("f0", "svc", [
        {
          kind: "call",
          label: "LoadSetup",
          children: [{ kind: "db", label: "Read Setup", op: "read", target: "Setup" }],
        },
        { kind: "db", label: "Read Customer", op: "read", target: "Customer" },
        { kind: "db", label: "Update Invoice", op: "write", target: "Invoice" },
        {
          kind: "call",
          label: "CheckAndWrite",
          children: [
            { kind: "guard", label: "Stop unless Open" },
            { kind: "db", label: "Create Entry", op: "write", target: "Entry" },
          ],
        },
      ]),
    ];
    foldFlows(flows);
    const steps = flows[0]?.steps ?? [];
    expect(steps).toHaveLength(3);
    expect(steps[0]).toMatchObject({
      kind: "call",
      label: "2 prep/read steps",
      folded: true,
      foldReason: "prep",
    });
    expect(steps[0]?.children).toHaveLength(2);
    expect(steps[0]?.children?.[0]).toMatchObject({ label: "LoadSetup", folded: true, foldReason: "prep" });
    expect(steps[1]?.label).toBe("Update Invoice");
    expect(steps[2]?.folded).toBeUndefined();
  });

  it("absorbs auth/prep wrapper steps under a single primary external call", () => {
    const flows = [
      makeFlow("f0", "svc", [
        {
          kind: "call",
          label: "SyncClient.SendMetadata",
          file: "src/client.al",
          line: 10,
          children: [
            {
              kind: "call",
              label: "AcquireOAuthToken",
              children: [{ kind: "db", label: "Read OAuth Setup", op: "read", target: "OAuth Setup" }],
            },
            {
              kind: "external",
              label: "POST /api/SetSharePointMetadata",
              target: "POST /api/SetSharePointMetadata",
            },
          ],
        },
      ]),
    ];
    foldFlows(flows);
    const top = flows[0]?.steps?.[0];
    expect(top).toMatchObject({
      kind: "external",
      label: "POST /api/SetSharePointMetadata",
      target: "POST /api/SetSharePointMetadata",
    });
    expect(top?.children).toHaveLength(1);
    expect(top?.children?.[0]).toMatchObject({
      kind: "call",
      label: "AcquireOAuthToken",
      folded: true,
      foldReason: "absorbed",
    });
  });

  it("absorbs HTTP status and etag guards into their external or db step", () => {
    const flows = [
      makeFlow("f0", "svc", [
        { kind: "external", label: "POST /api/sync", target: "external:api" },
        { kind: "guard", label: "Stop if response.status_code == 400" },
        { kind: "guard", label: "Stop unless response.ok" },
        { kind: "db", label: "Write State", op: "write", target: "State" },
        { kind: "guard", label: "Stop if current is not None and record.etag != current.etag" },
      ]),
    ];
    foldFlows(flows);
    const steps = flows[0]?.steps ?? [];
    expect(steps).toHaveLength(2);
    expect(steps[0]).toMatchObject({ kind: "external", handlesErrors: true });
    expect(steps[0]?.children).toHaveLength(2);
    expect(steps[1]).toMatchObject({ kind: "db", handlesErrors: true });
    expect(steps[1]?.children).toHaveLength(1);
  });

  it("is deterministic across repeated runs", () => {
    const build = () => [
      makeFlow("a", "svc", [
        { kind: "db", label: "Read A", op: "read", target: "A" },
        { kind: "db", label: "Read B", op: "read", target: "B" },
        { kind: "db", label: "Update C", op: "write", target: "C" },
      ]),
    ];
    const run1 = build();
    const run2 = build();
    foldFlows(run1);
    foldFlows(run2);
    expect(run1).toEqual(run2);
  });
});
