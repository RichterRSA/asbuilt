import type { Fact } from "../../facts/fact.ts";
import type { AlObject } from "./objects.ts";
import { codeChildren, endLineOf, field, identifierOf, lineOf, type Node, walk } from "./parse.ts";

/**
 * An `action` for each page action a user can click that does something: an `action(Name)` in a page's or page
 * extension's `actions`, in an `area`, a `group` or an `addafter`/`addbefore`/`addfirst`/`addlast` block, with an
 * `OnAction` trigger or a `RunObject`. The name is the identifier as written, without the quotes of `"Release Order"`.
 * Promoted `actionref`s, `separator`s, `customaction`s, `fileuploadaction`s and a `modify` of an action are not
 * actions of their own.
 *
 * A trigger of a `usercontrol` (a control add-in's event, which the add-in's JavaScript raises) is an `action` too:
 * the add-in's web UI calls into the AL code. Every such trigger is reported, whether or not the control add-in is in
 * the app, since AL only allows triggers for the add-in's events. The add-in's own procedures (AL calling JavaScript)
 * are not read.
 */
export function pageActions(file: string, object: AlObject): Fact[] {
  if (object.kind !== "page" && object.kind !== "pageextension") return [];
  const facts: Fact[] = [];
  for (const node of walk(object.body)) {
    if (node.type === "usercontrol_section") {
      for (const trigger of codeChildren(
        field(node, "body") ?? node.namedChildren.find((c) => c.type === "declaration_body") ?? node,
      )) {
        const event = trigger.type === "trigger_declaration" ? identifierOf(trigger.namedChildren[1]) : undefined;
        if (event !== undefined)
          facts.push({
            fact: "action",
            name: event,
            file,
            at: { file, line: lineOf(trigger), endLine: endLineOf(trigger) },
          });
      }
      continue;
    }
    if (node.type !== "action_declaration") continue;
    const name = identifierOf(node.namedChildren.find((child) => child.type.endsWith("identifier")));
    if (name !== undefined && acts(node))
      facts.push({
        fact: "action",
        name,
        file,
        at: { file, line: lineOf(node), endLine: endLineOf(node) },
      });
  }
  return facts;
}

/** Whether an action runs something: it has an `OnAction` trigger or a `RunObject`. */
function acts(action: Node): boolean {
  const body = field(action, "body") ?? action.namedChildren.find((child) => child.type === "declaration_body");
  return codeChildren(body ?? action).some(
    (child) =>
      (child.type === "trigger_declaration" && identifierOf(child.namedChildren[1])?.toLowerCase() === "onaction") ||
      (child.type === "property" && field(child, "name")?.text.toLowerCase() === "runobject"),
  );
}
