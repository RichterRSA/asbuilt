import type { Fact } from "../../facts/fact.ts";
import { type AlObject, attributes } from "./objects.ts";
import { endLineOf, field, identifierOf, stringOf } from "./parse.ts";

/** The object types an event's publisher can be, as AL spells them. */
const PUBLISHERS = ["Table", "Codeunit", "Page", "Report", "Query", "XmlPort"];

const publisherKind = (text: string | undefined): string | undefined =>
  PUBLISHERS.find((kind) => kind.toLowerCase() === text?.toLowerCase());

/**
 * A `subscribe` for each `[EventSubscriber(ObjectType::Codeunit, Codeunit::"Sales-Post", 'OnAfterPostSalesDoc', '',
 * false, false)]`, with `source: "event"`. The topic is the publisher and the event, `Codeunit::Sales-Post#OnAfterPostSalesDoc`,
 * and for a field's event `Table::Sales Header#OnAfterValidateEvent#Sell-to Customer No.`. The handler is the procedure
 * the attribute is on.
 */
export function eventSubscribers(file: string, object: AlObject, warnings: string[]): Fact[] {
  const facts: Fact[] = [];
  for (const attribute of attributes(object.body)) {
    if (attribute.name !== "eventsubscriber") continue;
    const [type, publisher, event, element] = attribute.arguments;
    const kind = publisherKind(type === undefined ? undefined : field(type, "value")?.text);
    const name = identifierOf(publisher === undefined ? undefined : field(publisher, "table_name"));
    const eventName = stringOf(event);
    const elementName = element === undefined ? "" : stringOf(element);
    if (kind === undefined || name === undefined || eventName === undefined || elementName === undefined) {
      warnings.push(
        `${file}:${attribute.line}: an [EventSubscriber] that doesn't name its publisher and event as AL objects and literals isn't reported.`,
      );
      continue;
    }
    const handler = identifierOf(field(attribute.procedure, "name"));
    const topic = `${kind}::${name}#${eventName}${elementName === "" ? "" : `#${elementName}`}`;
    facts.push({
      fact: "subscribe",
      topic,
      source: "event",
      ...(handler === undefined ? {} : { handler }),
      at: { file, line: attribute.line, endLine: endLineOf(attribute.procedure) },
    });
  }
  return facts;
}
