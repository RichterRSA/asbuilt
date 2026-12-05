import type { Fact } from "../../facts/fact.ts";
import { type AlObject, attributes } from "./objects.ts";
import { field, identifierOf, lineOf, stringOf } from "./parse.ts";

/** A property that is `true` or `false`, with AL's default when the page doesn't say. */
function flag(object: AlObject, name: string, fallback: boolean): boolean {
  const value = object.props.get(name);
  return value?.type === "boolean" ? value.text.toLowerCase() === "true" : fallback;
}

/**
 * The routes of an API page (`PageType = API`): the standard OData paths
 * `/api/{publisher}/{group}/{version}/companies({companyId})/{entitySet}`, with the page's name as the handler.
 * A collection is read and written as the page's `InsertAllowed`, `ModifyAllowed`, `DeleteAllowed` and `Editable`
 * allow; a `[ServiceEnabled]` procedure is a bound action, `POST …({id})/Microsoft.NAV.{procedure}`.
 */
export function apiRoutes(file: string, object: AlObject, warnings: string[]): Fact[] {
  if (object.kind !== "page" || object.props.get("pagetype")?.text.toLowerCase() !== "api") return [];
  const parts = ["apipublisher", "apigroup", "apiversion", "entitysetname"].map((name) =>
    stringOf(object.props.get(name)),
  );
  const [publisher, group, version, entitySet] = parts;
  const where = object.props.get("entitysetname");
  if (publisher === undefined || group === undefined || version === undefined || entitySet === undefined) {
    warnings.push(
      `${file}:${object.line}: API page "${object.name}" doesn't state APIPublisher, APIGroup, APIVersion and EntitySetName as literals, so its routes aren't reported.`,
    );
    return [];
  }
  const collection = `/api/${publisher}/${group}/${version}/companies({companyId})/${entitySet}`;
  const item = `${collection}({id})`;
  const at = { file, line: where === undefined ? object.line : lineOf(where) };
  const editable = flag(object, "editable", true);
  const route = (method: string, path: string, handler = object.name, line = at.line): Fact => ({
    fact: "route",
    method,
    path,
    handler,
    version,
    at: { file, line },
  });
  const facts = [route("GET", collection), route("GET", item)];
  if (editable && flag(object, "insertallowed", true)) facts.push(route("POST", collection));
  if (editable && flag(object, "modifyallowed", true)) facts.push(route("PATCH", item));
  if (editable && flag(object, "deleteallowed", true)) facts.push(route("DELETE", item));
  for (const attribute of attributes(object.body)) {
    if (attribute.name !== "serviceenabled") continue;
    const name = identifierOf(field(attribute.procedure, "name"));
    if (name === undefined) continue;
    facts.push(route("POST", `${item}/Microsoft.NAV.${name}`, `${object.name}.${name}`, lineOf(attribute.procedure)));
  }
  return facts;
}
