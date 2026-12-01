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

function segments(path: string): string[] {
  return path.split("/").filter((part) => part !== "");
}

function segmentsMatch(pattern: string[], path: string[]): boolean {
  const [head, ...rest] = pattern;
  if (head === undefined) return path.length === 0;
  if (head === "**") {
    for (let skip = 0; skip <= path.length; skip++) if (segmentsMatch(rest, path.slice(skip))) return true;
    return false;
  }
  const [first, ...others] = path;
  if (first === undefined) return false;
  return (head === "*" || head === first) && segmentsMatch(rest, others);
}
