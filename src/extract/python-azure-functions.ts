import { posix } from "node:path";
import type { Fact } from "../facts/fact.ts";
import {
  type At,
  authOf,
  cronOf,
  designRoute,
  type Option,
  type Options,
  type OutputKind,
  publishFact,
  routePrefix,
  setting,
  subscribeFact,
  type TriggerKind,
} from "./azure-functions-common.ts";
import { functionJson } from "./azure-functions-v3.ts";
import type { Coverage, Extracted, ExtractInput, Extractor } from "./extractor.ts";
import { withPyShapes } from "./py/handler-shapes.ts";
import {
  type Arguments,
  argumentsOf,
  dotted,
  envNameOf,
  fieldOf,
  isForeign,
  lineOf,
  moduleConsts,
  type Node,
  type Parsed,
  PY_FILE,
  pythonParser,
  statements,
  stringOf,
} from "./py/parse.ts";
import { classesOf } from "./py/shapes.ts";

/**
 * Azure Functions, Python. An app is a folder with a `host.json` whose Python code imports `azure.functions`, or whose
 * `requirements.txt` lists `azure-functions`. It is read in the v2 programming model, from the decorators of a
 * `func.FunctionApp()` or `func.Blueprint()`, and in the v1 model, from the `function.json` files (see
 * azure-functions-v3.ts, whose defaults hold for Python). See spec/facts.md for what each reports.
 *
 * Only what the code states is reported: a value that isn't a string literal, a module-level name assigned once to
 * one, or an `AuthLevel` member leaves that fact (or that field) out.
 */
export const pythonAzureFunctions: Extractor = { id: "python-azure-functions", extract };

const MODULE = "azure.functions";

/** The parameters of each decorator, in order: a value can be given by position or by name. */
const PARAMS: Record<string, readonly string[]> = {
  function_name: ["name"],
  route: ["route", "trigger_arg_name", "binding_arg_name", "methods", "auth_level"],
  timer_trigger: ["arg_name", "schedule"],
  queue_trigger: ["arg_name", "queue_name", "connection"],
  service_bus_queue_trigger: ["arg_name", "connection", "queue_name"],
  service_bus_topic_trigger: ["arg_name", "connection", "topic_name", "subscription_name"],
  event_hub_message_trigger: ["arg_name", "connection", "event_hub_name"],
  blob_trigger: ["arg_name", "path", "connection"],
  cosmos_db_trigger: ["arg_name", "connection", "database_name", "container_name"],
  queue_output: ["arg_name", "queue_name", "connection"],
  service_bus_queue_output: ["arg_name", "connection", "queue_name"],
  service_bus_topic_output: ["arg_name", "connection", "topic_name"],
  event_hub_output: ["arg_name", "connection", "event_hub_name"],
};

const TRIGGERS: Record<string, TriggerKind> = {
  queue_trigger: "storageQueue",
  service_bus_queue_trigger: "serviceBusQueue",
  service_bus_topic_trigger: "serviceBusTopic",
  event_hub_message_trigger: "eventHub",
  blob_trigger: "storageBlob",
  cosmos_db_trigger: "cosmosDB",
};
const OUTPUTS: Record<string, OutputKind> = {
  queue_output: "storageQueue",
  service_bus_queue_output: "serviceBusQueue",
  service_bus_topic_output: "serviceBusTopic",
  event_hub_output: "eventHub",
};

/** The names the shared code reads, as the Python decorators call them. */
const KEYS: Record<string, string> = {
  queueName: "queue_name",
  topicName: "topic_name",
  eventHubName: "event_hub_name",
  containerName: "container_name",
  path: "path",
  connection: "connection",
};

type Level = "anonymous" | "function" | "admin";
const LEVELS: readonly string[] = ["anonymous", "function", "admin"];
const isLevel = (text: string): text is Level => LEVELS.includes(text);

const IMPORT =
  /^[ \t]*(?:import[ \t]+azure\.functions\b|from[ \t]+azure\.functions\b|from[ \t]+azure[ \t]+import\b[^\n]*\bfunctions\b)/m;
const REQUIREMENT = /^[ \t]*azure[-_.]functions[ \t]*(?:$|[=<>~!;#@[ ])/im;

async function extract(input: ExtractInput): Promise<Extracted> {
  const hosts = input.files.filter((file) => posix.basename(file) === "host.json" && !isForeign(file));
  const dirs = hosts.map((file) => (posix.dirname(file) === "." ? "" : `${posix.dirname(file)}/`));
  const facts = new Map<string, Fact>();
  const covers: Coverage[] = [];
  const warnings: string[] = [];
  for (const dir of dirs) {
    const inner = dirs.filter((other) => other !== dir && other.startsWith(dir));
    const files = input.files.filter(
      (file) => file.startsWith(dir) && !isForeign(file) && !inner.some((other) => file.startsWith(other)),
    );
    const sources: Parsed[] = [];
    let imports = false;
    for (const file of files.filter((name) => PY_FILE.test(name))) {
      const text = await input.read(file);
      if (!IMPORT.test(text)) continue;
      imports = true;
      const parse = await pythonParser();
      sources.push(parse(file, text));
    }
    const listed =
      files.some((file) => file === `${dir}requirements.txt`) &&
      REQUIREMENT.test(await input.read(`${dir}requirements.txt`));
    if (!imports && !listed) continue;
    for (const kind of ["route", "schedule", "subscribe", "publish"] as const) covers.push({ kind, root: dir });
    const prefix = await routePrefix(input, dir);
    const found = [...registrations(sources, prefix, warnings)];
    for (const file of files.filter((name) => posix.basename(name) === "function.json")) {
      found.push(...(await functionJson(input, file, prefix)));
    }
    for (const fact of found) facts.set(JSON.stringify(fact), fact);
  }
  return { facts: [...facts.values()], covers, warnings };
}

/** An object with decorators: a `FunctionApp` (with its own level for routes) or a `Blueprint` (whose level is the app's). */
type Receiver = { kind: "app"; level: Level | undefined } | { kind: "blueprint" };

/** The module-level `name = func.FunctionApp(...)` and `name = func.Blueprint()` of a file. */
function receiversOf(parsed: Parsed): Map<string, Receiver> {
  const found = new Map<string, Receiver>();
  const consts = moduleConsts(parsed.root);
  const seen = new Map<string, number>();
  for (const statement of statements(parsed.root)) {
    const assignment = statement.kind() === "expression_statement" ? statement.children()[0] : undefined;
    if (assignment?.kind() !== "assignment") continue;
    const name = fieldOf(assignment, "left");
    const call = fieldOf(assignment, "right");
    if (name?.kind() !== "identifier") continue;
    seen.set(name.text(), (seen.get(name.text()) ?? 0) + 1);
    if (call?.kind() !== "call") continue;
    const made = dotted(parsed, fieldOf(call, "function"));
    if (made === `${MODULE}.Blueprint`) found.set(name.text(), { kind: "blueprint" });
    if (made !== `${MODULE}.FunctionApp`) continue;
    const args = argumentsOf(call);
    const given = args.keyword.get("http_auth_level") ?? args.positional[0];
    // The library's default, `AuthLevel.FUNCTION`.
    const level = given === undefined ? (args.spread ? undefined : "function") : levelOf(parsed, consts, given, true);
    found.set(name.text(), { kind: "app", level });
  }
  // A name assigned twice may hold either.
  for (const [name, count] of seen) if (count > 1) found.delete(name);
  return found;
}

/** A node, or the module-level name it is, resolved through names assigned once. */
function resolve(consts: Map<string, Node>, node: Node | undefined): Node | undefined {
  let current = node;
  for (let hops = 0; current?.kind() === "identifier" && hops < 8; hops++) {
    const next = consts.get(current.text());
    if (next === undefined) return current;
    current = next;
  }
  return current;
}

/**
 * An `AuthLevel` member, or a string naming one. The library reads a route's string in any case, but the app's only
 * by its member name (`"ANONYMOUS"`: `AuthLevel["anonymous"]` raises), so `exact` leaves other spellings out.
 */
function levelOf(parsed: Parsed, consts: Map<string, Node>, node: Node | undefined, exact = false): Level | undefined {
  const value = resolve(consts, node);
  const member = dotted(parsed, value)?.match(/^azure\.functions\.AuthLevel\.([A-Z]+)$/)?.[1];
  const text = member ?? stringOf(value);
  if (text === undefined || (exact && member === undefined && text !== text.toUpperCase())) return undefined;
  const level = text.toLowerCase();
  return isLevel(level) ? level : undefined;
}

/** A decorator's arguments by the library's parameter names, with what each states as text. */
type Decorator = { name: string; at: At; options: Options; node: (key: string) => Node | undefined; args: Arguments };

function decoratorOf(parsed: Parsed, consts: Map<string, Node>, call: Node, name: string, at: At): Decorator {
  const args = argumentsOf(call);
  const params = PARAMS[name] ?? [];
  const node = (key: string): Node | undefined => args.keyword.get(key) ?? args.positional[params.indexOf(key)];
  const options: Options = (key): Option => {
    const given = node(KEYS[key] ?? key);
    if (given === undefined) return args.spread ? null : undefined;
    const value = resolve(consts, given);
    const env = envNameOf(parsed, value);
    return stringOf(value) ?? (env === undefined ? null : setting(env));
  };
  return { name, at, options, node: (key) => node(key), args };
}

function* registrations(sources: readonly Parsed[], prefix: string | undefined, warnings: string[]): Generator<Fact> {
  const receivers = sources.map((parsed) => ({ parsed, receivers: receiversOf(parsed) }));
  // What a blueprint's routes get when they set no level: the app's, when the folder has one app and it is known.
  const levels = receivers.flatMap((one) =>
    [...one.receivers.values()].flatMap((receiver) => (receiver.kind === "app" ? [receiver.level] : [])),
  );
  const appLevel = levels.length > 0 && levels.every((level) => level === levels[0]) ? levels[0] : undefined;
  for (const { parsed, receivers: known } of receivers) {
    const consts = moduleConsts(parsed.root);
    for (const statement of statements(parsed.root)) {
      if (statement.kind() !== "decorated_definition") continue;
      const def = fieldOf(statement, "definition");
      const handler = def?.kind() === "function_definition" ? fieldOf(def, "name")?.text() : undefined;
      const decorators: Decorator[] = [];
      let level: Level | undefined;
      for (const decorator of statement.children().filter((child) => child.kind() === "decorator")) {
        const call = decorator.children().find((child) => child.isNamed() && child.kind() !== "comment");
        const callee = call?.kind() === "call" ? fieldOf(call, "function") : undefined;
        const owner = callee?.kind() === "attribute" ? fieldOf(callee, "object") : undefined;
        const receiver = owner?.kind() === "identifier" ? known.get(owner.text()) : undefined;
        const name = fieldOf(callee ?? decorator, "attribute")?.text();
        if (call === undefined || receiver === undefined || name === undefined) continue;
        level = receiver.kind === "app" ? receiver.level : appLevel;
        // The fact spans the function it decorates, so a viewer can tell its code from the next function's.
        const at = { file: parsed.file, line: lineOf(decorator), endLine: statement.range().end.line + 1 };
        decorators.push(decoratorOf(parsed, consts, call, name, at));
      }
      yield* functionFacts(parsed, consts, decorators, level, prefix, handler, warnings, def);
    }
  }
}

function functionFacts(
  parsed: Parsed,
  consts: Map<string, Node>,
  decorators: readonly Decorator[],
  level: Level | undefined,
  prefix: string | undefined,
  handler: string | undefined,
  warnings: string[],
  def: Node | undefined,
): Fact[] {
  const trigger = decorators.some((one) => one.name === "route" || one.name.endsWith("_trigger"));
  if (!trigger) return [];
  const named = decorators.find((one) => one.name === "function_name");
  // A `function_name` that isn't a literal leaves the name unknown.
  const name = named === undefined ? handler : stringOf(resolve(consts, named.node("name")));
  const facts: Fact[] = [];
  for (const one of decorators) {
    const before = facts.length;
    const handled = handler === undefined ? {} : { handler };
    const kind = TRIGGERS[one.name];
    const output = OUTPUTS[one.name];
    if (one.name === "route") {
      const classes = classesOf(parsed.root);
      for (const fact of httpFacts(parsed, consts, one, name, level, prefix, handler)) {
        facts.push(...(fact.fact === "route" ? withPyShapes(fact, parsed, def, classes) : [fact]));
      }
    } else if (one.name === "timer_trigger" && name !== undefined) {
      const cron = cronOf(one.options);
      facts.push({
        fact: "schedule",
        name,
        ...(cron === undefined ? {} : { cron }),
        once: false,
        ...handled,
        at: one.at,
      });
    } else if (kind !== undefined) {
      const fact = subscribeFact(kind, one.options, one.at, handler);
      if (fact !== undefined) facts.push(fact);
    } else if (output !== undefined) {
      const fact = publishFact(output, one.options, one.at);
      if (fact !== undefined) facts.push(fact);
    }
    // A registration the code doesn't state in full is left out, so a designed endpoint for it may show as planned:
    // say why.
    const known = one.name === "route" || one.name === "timer_trigger" || kind !== undefined || output !== undefined;
    if (known && facts.length === before) {
      warnings.push(
        `${one.at.file}:${one.at.line}: @${one.name} isn't stated in literals the extractor can read, so it isn't reported.`,
      );
    }
  }
  return facts;
}

function httpFacts(
  parsed: Parsed,
  consts: Map<string, Node>,
  one: Decorator,
  name: string | undefined,
  inherited: Level | undefined,
  prefix: string | undefined,
  handler: string | undefined,
): Fact[] {
  const written = one.options("route");
  const route = written === undefined ? name : written;
  // A route read from the environment in code isn't a path the extractor can write.
  if (prefix === undefined || route === undefined || route === null || route === "" || route.startsWith("${"))
    return [];
  const methods = methodsOf(parsed, consts, one);
  if (methods === undefined) return [];
  const given = one.node("auth_level");
  const level = given === undefined ? (one.args.spread ? undefined : inherited) : levelOf(parsed, consts, given);
  const auth = level === undefined ? undefined : authOf(level);
  const path = designRoute(prefix, route);
  return methods.map((method) => ({
    fact: "route",
    method,
    path,
    ...(handler === undefined ? {} : { handler }),
    ...(auth === undefined ? {} : { auth }),
    at: one.at,
  }));
}

/** The methods a `route` lists, or `ANY` when it lists none; `undefined` when they aren't all stated. */
function methodsOf(parsed: Parsed, consts: Map<string, Node>, one: Decorator): string[] | undefined {
  const written = one.node("methods");
  if (written === undefined) return one.args.spread ? undefined : ["ANY"];
  const list = resolve(consts, written);
  if (list?.kind() !== "list" && list?.kind() !== "tuple") return undefined;
  const methods = list
    .children()
    .filter((item) => item.isNamed() && item.kind() !== "comment")
    .map((item) => {
      const value = resolve(consts, item);
      return stringOf(value) ?? dotted(parsed, value)?.match(/^azure\.functions\.HttpMethod\.([A-Z]+)$/)?.[1];
    });
  if (methods.length === 0 || methods.some((method) => method === undefined)) return undefined;
  return methods.map((method) => (method ?? "").toUpperCase());
}
