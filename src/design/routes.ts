/**
 * Routes and route patterns. A route is a method and a path (`GET /orders/{id}`). A pattern has `*` (one segment) or
 * `**` (any number of segments, including none) in its path, and covers every route it matches, so a design can name
 * a group of routes without listing each one.
 */

/** A route as compared: the method, and the path with every parameter written `{}`. */
export function routeKey(route: string): string {
  const [method = "", path = ""] = route.split(" ", 2);
  const params = /\{[^}]*\}|\[[^\]]*\]|<[^>]*>|:[A-Za-z_][A-Za-z0-9_]*/g;
  return `${method} ${path.replace(params, "{}")}`;
}

/** Whether a route's path has a wildcard. */
export function isPattern(route: string): boolean {
  return route.includes("*");
}

/** Whether `pattern` (a route or a pattern) covers `route`. `ANY` matches every method. */
export function routeMatches(pattern: string, route: string): boolean {
  const [patternMethod = "", patternPath = ""] = routeKey(pattern).split(" ", 2);
  const [method = "", path = ""] = routeKey(route).split(" ", 2);
  if (patternMethod !== "ANY" && patternMethod !== method) return false;
  return segmentsMatch(segments(patternPath), segments(path));
}

/**
 * How specific a pattern is, for choosing between patterns that both match a route: more literal segments first, then
 * fewer wildcards, then a named method over `ANY`.
 */
export function specificity(pattern: string): [number, number, number] {
  const [method = "", path = ""] = pattern.split(" ", 2);
  const parts = segments(path);
  const literal = parts.filter((part) => part !== "*" && part !== "**").length;
  const wild = parts.length - literal;
  return [literal, -wild, method === "ANY" ? 0 : 1];
}

/**
 * Whether a call to a URL path ends in a route: its last segments are the route's, so a base path the route doesn't
 * know of (`/v2.0/{}/{}` before `/api/…`) is allowed. A parameter of the route stands for any text in its segment, the
 * call's `{}` included (an unknown part of the URL); a `{}` of the call matches only a parameter. A call of no stated
 * method matches every method.
 */
export function callEndsInRoute(route: string, method: string | undefined, path: string): boolean {
  const [routeMethod = "", routePath = ""] = routeKey(route).split(" ", 2);
  if (method !== undefined && routeMethod !== "ANY" && routeMethod !== method.toUpperCase()) return false;
  const pattern = segments(routePath);
  const call = segments(path.split(/[?#]/, 1)[0] ?? "");
  for (let skip = 0; skip <= call.length; skip++) {
    if (segmentsMatch(pattern, call.slice(skip), parameterMatch)) return true;
  }
  return false;
}

/** A route's segment against a call's: literal text equal, and each `{}` of the route any text without a `/`. */
function parameterMatch(routeSegment: string, callSegment: string): boolean {
  if (!routeSegment.includes("{}")) return routeSegment === callSegment;
  const parts = routeSegment.split("{}").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${parts.join("[^/]*")}$`).test(callSegment);
}

function segments(path: string): string[] {
  return path.split("/").filter((part) => part !== "");
}

function segmentsMatch(
  pattern: string[],
  path: string[],
  same: (patternSegment: string, segment: string) => boolean = (a, b) => a === b,
): boolean {
  const [head, ...rest] = pattern;
  if (head === undefined) return path.length === 0;
  if (head === "**") {
    for (let skip = 0; skip <= path.length; skip++) if (segmentsMatch(rest, path.slice(skip), same)) return true;
    return false;
  }
  const [first, ...others] = path;
  if (first === undefined) return false;
  return (head === "*" || same(head, first)) && segmentsMatch(rest, others, same);
}
