import { describe, expect, it } from "vitest";
import { callEndsInRoute, isPattern, routeKey, routeMatches, specificity } from "./routes.ts";

describe("routeKey", () => {
  it("writes every parameter style the same way", () => {
    const key = "GET /orders/{}/lines/{}";
    for (const route of ["GET /orders/{id}/lines/{n}", "GET /orders/:id/lines/:n", "GET /orders/[id]/lines/<n>"]) {
      expect(routeKey(route)).toBe(key);
    }
  });
});

describe("routeMatches", () => {
  const cases: [string, string, boolean][] = [
    ["GET /orders/{id}", "GET /orders/:orderId", true],
    ["GET /orders/{id}", "POST /orders/:orderId", false],
    ["ANY /orders/{id}", "DELETE /orders/7", false],
    ["ANY /api/admin/**", "POST /api/admin/tutors/promote", true],
    ["ANY /api/admin/**", "GET /api/admin", true],
    ["ANY /api/admin/**", "GET /api/administrators", false],
    ["GET /api/*/download", "GET /api/documents/download", true],
    ["GET /api/*/download", "GET /api/documents/7/download", false],
    ["GET /api/**/download", "GET /api/documents/{id}/download", true],
    ["POST /**", "POST /", true],
  ];
  it.each(cases)("%s covers %s: %s", (pattern, route, covers) => {
    expect(routeMatches(pattern, route)).toBe(covers);
  });
});

describe("specificity", () => {
  it("prefers literal segments, then fewer wildcards, then a named method", () => {
    const ranked = ["ANY /**", "ANY /api/**", "GET /api/**", "ANY /api/admin/**", "ANY /api/admin/*"].sort((a, b) => {
      const [x, y] = [specificity(a), specificity(b)];
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
    });
    expect(ranked).toEqual(["ANY /**", "ANY /api/**", "GET /api/**", "ANY /api/admin/**", "ANY /api/admin/*"]);
  });

  it("tells patterns from routes", () => {
    expect(isPattern("ANY /api/**")).toBe(true);
    expect(isPattern("GET /api/{id}")).toBe(false);
  });
});

describe("callEndsInRoute", () => {
  const route = "GET /api/acme/yard/v1.0/companies({companyId})/containers";
  const cases: [string, string | undefined, string, boolean][] = [
    [route, "GET", "/v2.0/{}/production/api/acme/yard/v1.0/companies({})/containers", true],
    [route, "GET", "/api/acme/yard/v1.0/companies(7)/containers?$top=5", true],
    [route, undefined, "/api/acme/yard/v1.0/companies({})/containers", true],
    [route, "post", "/api/acme/yard/v1.0/companies({})/containers", false],
    [route, "GET", "/api/v2.0/companies", false],
    [route, "GET", "/api/acme/yard/v1.0/companies({})/containers/extra", false],
    ["ANY /api/ClassifyScan", "POST", "/api/ClassifyScan", true],
    ["POST /orders/{id}", "POST", "/v1/orders/{}", true],
    // An unknown part of the URL may be anything, so it doesn't make a literal segment.
    ["POST /orders/refund", "POST", "/orders/{}", false],
  ];
  it.each(cases)("%s, %s %s: %s", (pattern, method, path, ends) => {
    expect(callEndsInRoute(pattern, method, path)).toBe(ends);
  });
});
