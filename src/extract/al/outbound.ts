import type { Fact } from "../../facts/fact.ts";
import { assignmentsTo, type Call, callOf, codeunitOf, receiverType, type Site } from "./calls.ts";
import { enclosingCode } from "./objects.ts";
import { field, identifierOf, lineOf, type Node, stringOf, walk } from "./parse.ts";
import { settingUrl } from "./urls.ts";

const HTTP_METHODS = new Set(["get", "post", "put", "delete", "patch"]);

/**
 * An `http` fact for a call of an `HttpClient` (`Client.Get('https://…', Response)`) or of an `HttpRequestMessage`
 * (`Request.SetRequestUri('https://…')`) whose URL is a literal. The method is the client's call, or the one the
 * request names in the same procedure (`Request.Method := 'POST'` or `Request.Method('POST')`), when it names one.
 * A URL read from a field of a `Record` variable, with literal text after it, is a setting (see `settingUrl`). Any
 * other URL built at run time is a warning.
 */
export function httpFact(site: Site, call: Call): Fact | undefined {
  const type = receiverType(call);
  if (type?.kind !== "other") return undefined;
  let method: string | undefined;
  if (type.name === "httpclient") {
    if (!HTTP_METHODS.has(call.member)) return undefined;
    method = call.member.toUpperCase();
  } else if (type.name === "httprequestmessage" && call.member === "setrequesturi") {
    method = requestMethod(call);
  } else {
    return undefined;
  }
  const literal = stringOf(call.args[0]);
  const setting = literal === undefined ? settingUrl(site, call.args[0]) : undefined;
  if (literal === undefined && setting === undefined) {
    site.warnings.push(
      `${site.file}:${call.line}: an HTTP call whose URL isn't a literal or a setup field isn't reported.`,
    );
    return undefined;
  }
  const url =
    setting !== undefined
      ? { env: setting.setting, ...(setting.path === undefined || setting.path === "" ? {} : { path: setting.path }) }
      : { literal: literal ?? "" };
  return { fact: "http", ...(method === undefined ? {} : { method }), url, at: { file: site.file, line: call.line } };
}

/** The one method a request names in its procedure, upper case. */
function requestMethod(call: Call): string | undefined {
  if (call.receiver === undefined) return undefined;
  const names = new Set<string>();
  const assigned = stringOf(assignmentsTo(call.node, call.receiver).get("method"));
  if (assigned !== undefined) names.add(assigned.toUpperCase());
  for (const node of walk(enclosingCode(call.node) ?? call.node)) {
    const other = callOf(node);
    if (other?.member !== "method" || other.receiver?.toLowerCase() !== call.receiver.toLowerCase()) continue;
    const name = stringOf(other.args[0]);
    if (name !== undefined) names.add(name.toUpperCase());
  }
  return names.size === 1 ? [...names][0] : undefined;
}

/**
 * A `schedule` for `TaskScheduler.CreateTask(Codeunit::"Name", …)`: a task that runs once, later (`once: true`).
 * Any other first argument, a codeunit id or a variable, is a warning.
 */
export function taskFact(site: Site, call: Call): Fact | undefined {
  if (call.receiver?.toLowerCase() !== "taskscheduler" || call.member !== "createtask") return undefined;
  if (receiverType(call) !== undefined) return undefined;
  const name = codeunitOf(call.args[0]);
  if (name === undefined) {
    site.warnings.push(
      `${site.file}:${call.line}: a TaskScheduler.CreateTask that doesn't name its codeunit as Codeunit::"Name" isn't reported.`,
    );
    return undefined;
  }
  return { fact: "schedule", name, once: true, handler: name, at: { file: site.file, line: call.line } };
}

/** The `cron` for a run every `minutes` minutes, when one expression says it: under an hour, or whole hours in a day. */
function cronOf(minutes: number): string | undefined {
  if (minutes >= 1 && minutes < 60) return `*/${minutes} * * * *`;
  if (minutes % 60 === 0 && minutes <= 1440) return minutes === 1440 ? "0 0 * * *" : `0 */${minutes / 60} * * *`;
  return undefined;
}

/**
 * A `schedule` for a job queue entry made in code: `Entry."Object ID to Run" := Codeunit::"Name"`. When the same
 * procedure sets `"Recurring Job"` to a literal the job repeats (`once: false`) or doesn't (`once: true`), and a
 * literal `"No. of Minutes between Runs"` gives the `cron`.
 */
export function jobQueueFact(site: Site, node: Node): Fact | undefined {
  if (node.type !== "assignment_statement") return undefined;
  const left = field(node, "left");
  if (left?.type !== "member_expression") return undefined;
  if (identifierOf(field(left, "member"))?.toLowerCase() !== "object id to run") return undefined;
  const name = codeunitOf(field(node, "right"));
  const receiver = identifierOf(field(left, "object"));
  if (name === undefined) return undefined;
  const at = { file: site.file, line: lineOf(node) };
  const set = receiver === undefined ? new Map<string, Node>() : assignmentsTo(node, receiver);
  const recurring = set.get("recurring job");
  const once = recurring?.type === "boolean" ? recurring.text.toLowerCase() !== "true" : undefined;
  const minutes = set.get("no. of minutes between runs");
  const cron = once === false && minutes?.type === "integer" ? cronOf(Number(minutes.text)) : undefined;
  return {
    fact: "schedule",
    name,
    ...(cron === undefined ? {} : { cron }),
    ...(once === undefined ? {} : { once }),
    handler: name,
    at,
  };
}
