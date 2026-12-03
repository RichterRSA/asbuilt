import type { ExtractInput } from "../extract/extractor.ts";
import { pythonIndexes } from "../extract/py/indexes.ts";
import { fieldOf, type Node } from "../extract/py/parse.ts";
import { type Cls, type FileIndex, type Fn, walkScope } from "../extract/py/scope.ts";
import { pythonBoolArgs, pythonEffects, pythonFnMeta } from "./effects-python.ts";
import { addFn, type CodeGraph, emptyGraph, type GraphCall, isTestFile } from "./trace-graph.ts";

type Indexes = ReadonlyMap<string, FileIndex>;
type Found = { file: string; fn: Fn };
type FoundClass = { file: string; cls: Cls };

/** How deep a value's type is looked for: `a.b.c.d()` is a few steps, a cycle of assignments is cut off. */
const MAX_DEPTH = 12;

/**
 * The call graph of a repository's Python code. A call is followed when its target's type is plain from the code:
 * a function of the module or one it imports, a class (to its `__init__`), or a method of a value whose class is known
 * from `self`, a constructor call, a type hint (a parameter's, a class field's, a function's return), or an assignment
 * once to a local, a module-level name or `self.x`. A method of a `Protocol` or an abstract class is followed to
 * that method of each class that implements it. A method inherited from a base class isn't found.
 */
export async function pythonGraph(input: ExtractInput): Promise<CodeGraph> {
  const { indexes } = await pythonIndexes(input);
  const graph = emptyGraph();
  for (const [file, index] of indexes) {
    for (const fn of index.fns) {
      if (fn === index.top) continue;
      const calls: GraphCall[] = [];
      const body = fieldOf(fn.node, "body");
      if (body !== undefined) {
        walkScope(body, (node) => {
          if (node.kind() !== "call") return;
          const callee = fieldOf(node, "function");
          const line = node.range().start.line + 1;
          const boolArgs = callee === undefined ? undefined : pythonBoolArgs(node, callee.kind() === "attribute");
          for (const target of callee === undefined ? [] : callTargets(indexes, file, fn, callee)) {
            calls.push({
              line,
              label: nameOf(target.fn),
              to: keyOf(target.file, target.fn),
              ...(boolArgs !== undefined ? { boolArgs } : {}),
            });
          }
        });
      }
      const effects = body === undefined ? [] : pythonEffects(body);
      const meta = body === undefined ? undefined : pythonFnMeta(fn.node, body);
      const parent = fn.node.parent();
      const spanNode = parent?.kind() === "decorated_definition" ? parent : fn.node;
      const range = spanNode.range();
      addFn(graph, {
        key: keyOf(file, fn),
        file,
        name: nameOf(fn),
        startLine: range.start.line + 1,
        endLine: range.end.line + 1,
        calls,
        ...(effects.length > 0 ? { effects } : {}),
        ...(meta !== undefined && meta.errorRanges.length > 0 ? { errorRanges: meta.errorRanges } : {}),
        ...(meta !== undefined && meta.params.length > 0 ? { params: meta.params } : {}),
        ...(meta !== undefined && meta.boolBranches.length > 0 ? { boolBranches: meta.boolBranches } : {}),
      });
    }
  }
  return graph;
}

const nameOf = (fn: Fn): string => (fn.cls === undefined ? fn.name : `${fn.cls.name}.${fn.name}`);
const keyOf = (file: string, fn: Fn): string => `${file}#${nameOf(fn)}`;

/** The function a call's callee is. */
function resolve(indexes: Indexes, file: string, fn: Fn, callee: Node, depth = 0): Found | undefined {
  if (depth > MAX_DEPTH) return undefined;
  if (callee.kind() === "identifier") return named(indexes, file, callee.text());
  if (callee.kind() !== "attribute") return undefined;
  const object = fieldOf(callee, "object");
  const attribute = fieldOf(callee, "attribute")?.text();
  if (object === undefined || attribute === undefined) return undefined;
  const module = moduleOf(indexes, file, object);
  if (module !== undefined) return named(indexes, module, attribute);
  const owner = typeOf(indexes, file, fn, object, depth + 1);
  const method = owner?.cls.methods.get(attribute);
  return owner === undefined || method === undefined ? undefined : { file: owner.file, fn: method };
}

/**
 * What a call reaches: its target, or for a method of a `Protocol` or an abstract class, that method of each class
 * that implements it (subclasses, and for a protocol the classes with all its methods), since any of them may be the
 * one in use.
 */
function callTargets(indexes: Indexes, file: string, fn: Fn, callee: Node): Found[] {
  const target = resolve(indexes, file, fn, callee);
  if (target === undefined) return [];
  const cls = target.fn.cls;
  if (cls === undefined) return [target];
  const found = implementations(indexes, { file: target.file, cls }).flatMap((impl) => {
    const method = impl.cls.methods.get(target.fn.name);
    return method === undefined ? [] : [{ file: impl.file, fn: method }];
  });
  return found.length > 0 ? found : [target];
}

const TEST_DOUBLE_NAME = /^(InMemory|Fake|Mock|Stub|Dummy|Null|NoOp|Test)[A-Z]|(Fake|Mock|Stub|InMemory)$/;

function implementations(indexes: Indexes, owner: FoundClass): FoundClass[] {
  const cache = cacheOf(indexes);
  const known = cache.implementations.get(owner.cls);
  if (known !== undefined) return known;
  const bases = cache.bases.get(owner.cls) ?? [];
  const protocol = bases.includes("Protocol");
  const found: FoundClass[] = [];
  if (protocol || bases.includes("ABC")) {
    const wanted = [...owner.cls.methods.keys()].filter((name) => !name.startsWith("__"));
    for (const [file, index] of indexes) {
      if (isTestFile(file)) continue;
      for (const cls of index.classes) {
        if (cls === owner.cls) continue;
        const subclass = (cache.bases.get(cls) ?? []).includes(owner.cls.name);
        const conforms = protocol && wanted.length > 0 && wanted.every((name) => cls.methods.has(name));
        if (subclass || conforms) found.push({ file, cls });
      }
    }
    const wired = found.filter((f) => (cache.sites.get(f.cls) ?? []).some((s) => !isTestFile(s.file)));
    const wiredProd = wired.filter((f) => !TEST_DOUBLE_NAME.test(f.cls.name));
    if (wiredProd.length > 0) {
      cache.implementations.set(owner.cls, wiredProd);
      return wiredProd;
    }
    if (wired.length > 0) {
      cache.implementations.set(owner.cls, wired);
      return wired;
    }
    const prod = found.filter((f) => !TEST_DOUBLE_NAME.test(f.cls.name));
    if (prod.length > 0) {
      cache.implementations.set(owner.cls, prod);
      return prod;
    }
  }
  cache.implementations.set(owner.cls, found);
  return found;
}

/** The file a name is, when the file imports it as a module. */
function moduleOf(indexes: Indexes, file: string, node: Node): string | undefined {
  if (node.kind() !== "identifier") return undefined;
  const link = indexes.get(file)?.links.get(node.text());
  return link !== undefined && link.name === undefined ? link.file : undefined;
}

/** What a name in a file calls: its own function or class, or one it imports. */
function named(indexes: Indexes, file: string, name: string): Found | undefined {
  const index = indexes.get(file);
  if (index === undefined) return undefined;
  const fn = index.fns.find((f) => f !== index.top && f.cls === undefined && f.name === name);
  if (fn !== undefined) return { file, fn };
  const cls = index.classes.find((c) => c.name === name);
  const init = cls?.methods.get("__init__");
  if (init !== undefined) return { file, fn: init };
  const link = index.links.get(name);
  if (link?.name !== undefined && link.file !== file) return named(indexes, link.file, link.name);
  return undefined;
}

/** The class a value is an instance of (or, for a class's own name, the class), as far as the code makes plain. */
function typeOf(indexes: Indexes, file: string, fn: Fn, node: Node, depth: number): FoundClass | undefined {
  if (depth > MAX_DEPTH) return undefined;
  const index = indexes.get(file);
  if (index === undefined) return undefined;
  const kind = node.kind();
  if (kind === "await" || kind === "parenthesized_expression") {
    const inner = node.children().find((child) => child.isNamed());
    return inner === undefined ? undefined : typeOf(indexes, file, fn, inner, depth + 1);
  }
  // `given or Default()`, `a if test else b`: the first side whose class is known.
  if (kind === "boolean_operator" || kind === "conditional_expression") {
    for (const side of node.children().filter((child) => child.isNamed())) {
      const found = typeOf(indexes, file, fn, side, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (kind === "identifier") {
    const name = node.text();
    if (name === fn.self && fn.cls !== undefined) return { file, cls: fn.cls };
    const local = fn.locals.get(name);
    if (local !== undefined && local !== null) return typeOf(indexes, file, fn, local, depth + 1);
    const hint = parameterHint(fn, name);
    if (hint !== undefined) return hinted(indexes, file, hint);
    return classNamed(indexes, file, name) ?? moduleValue(indexes, file, name, depth + 1);
  }
  if (kind === "call") {
    const callee = fieldOf(node, "function");
    if (callee === undefined) return undefined;
    const made = classCalled(indexes, file, callee);
    if (made !== undefined) return made;
    const target = resolve(indexes, file, fn, callee, depth + 1);
    if (target?.fn.name === "__init__" && target.fn.cls !== undefined) return { file: target.file, cls: target.fn.cls };
    return target === undefined ? undefined : returnType(indexes, target);
  }
  if (kind === "attribute") {
    const object = fieldOf(node, "object");
    const attribute = fieldOf(node, "attribute")?.text();
    if (object === undefined || attribute === undefined) return undefined;
    const module = moduleOf(indexes, file, object);
    if (module !== undefined)
      return classNamed(indexes, module, attribute) ?? moduleValue(indexes, module, attribute, depth + 1);
    const owner = typeOf(indexes, file, fn, object, depth + 1);
    return owner === undefined ? undefined : memberType(indexes, owner, attribute, depth + 1);
  }
  return undefined;
}

/** A member's class: `self.x` assigned once, a class field's hint, or a property's return hint. */
function memberType(indexes: Indexes, owner: FoundClass, name: string, depth: number): FoundClass | undefined {
  const members = cacheOf(indexes).members;
  const known = members.get(owner.cls)?.get(name);
  if (known !== undefined) return known ?? undefined;
  const found = findMemberType(indexes, owner, name, depth);
  // A lookup cut short by depth isn't the member's answer, so only what was found is kept.
  if (found !== undefined) members.set(owner.cls, (members.get(owner.cls) ?? new Map()).set(name, found));
  return found;
}

function findMemberType(indexes: Indexes, owner: FoundClass, name: string, depth: number): FoundClass | undefined {
  const assigned = owner.cls.attrs.get(name);
  if (assigned !== undefined && assigned !== null) {
    const found = typeOf(indexes, owner.file, assigned.fn, assigned.value, depth + 1);
    if (found !== undefined) return found;
  }
  const field = classFieldHint(indexes, owner, name);
  const fromHint = field === undefined ? undefined : hinted(indexes, owner.file, field);
  if (fromHint !== undefined) return fromHint;
  const property = owner.cls.methods.get(name);
  if (property?.property === true) return returnType(indexes, { file: owner.file, fn: property });
  return field === undefined ? undefined : builtWith(indexes, owner, name, depth + 1);
}

/** The class a callee names, when it is a class: `Client` or `module.Client`. */
function classCalled(indexes: Indexes, file: string, callee: Node): FoundClass | undefined {
  if (callee.kind() === "identifier") return classNamed(indexes, file, callee.text());
  if (callee.kind() !== "attribute") return undefined;
  const object = fieldOf(callee, "object");
  const module = object === undefined ? undefined : moduleOf(indexes, file, object);
  const name = fieldOf(callee, "attribute")?.text();
  return module === undefined || name === undefined ? undefined : classNamed(indexes, module, name);
}

/** Where each class is built (`Owner(…)`), and the member types found, per graph: what lookups ask again and again. */
type Cache = {
  sites: Map<Cls, { file: string; fn: Fn; call: Node }[]>;
  members: Map<Cls, Map<string, FoundClass | null>>;
  /** Each class's bases, by their last name: `typing.Protocol` is `Protocol`. */
  bases: Map<Cls, string[]>;
  implementations: Map<Cls, FoundClass[]>;
};
const caches = new WeakMap<Indexes, Cache>();

function cacheOf(indexes: Indexes): Cache {
  const known = caches.get(indexes);
  if (known !== undefined) return known;
  const cache: Cache = { sites: new Map(), members: new Map(), bases: new Map(), implementations: new Map() };
  for (const [file, index] of indexes) {
    const unmatched = [...index.classes];
    for (const node of index.parsed.root.findAll({ rule: { kind: "class_definition" } })) {
      const at = unmatched.findIndex((cls) => cls.name === fieldOf(node, "name")?.text());
      const [cls] = at < 0 ? [] : unmatched.splice(at, 1);
      const list =
        fieldOf(node, "superclasses")
          ?.children()
          .filter((child) => child.isNamed()) ?? [];
      if (cls !== undefined)
        cache.bases.set(
          cls,
          list.map((base) => base.text().split(".").pop() ?? ""),
        );
    }
    for (const fn of index.fns) {
      const body = fn === index.top ? index.parsed.root : fieldOf(fn.node, "body");
      if (body === undefined) continue;
      walkScope(body, (node) => {
        if (node.kind() !== "call") return;
        const callee = fieldOf(node, "function");
        const direct = callee === undefined ? undefined : classCalled(indexes, file, callee);
        const ownerCls =
          direct ??
          (callee?.kind() === "attribute"
            ? (() => {
                const obj = fieldOf(callee, "object");
                return obj === undefined ? undefined : classCalled(indexes, file, obj);
              })()
            : undefined);
        if (ownerCls === undefined) return;
        cache.sites.set(ownerCls.cls, [...(cache.sites.get(ownerCls.cls) ?? []), { file, fn, call: node }]);
      });
    }
  }
  caches.set(indexes, cache);
  return cache;
}

/**
 * A field's class where its hint doesn't say (`worker: Any`): the class of what the code builds the object with,
 * `Owner(worker=…)`, where every place that builds it agrees.
 */
function builtWith(indexes: Indexes, owner: FoundClass, field: string, depth: number): FoundClass | undefined {
  let found: FoundClass | undefined;
  for (const { file, fn, call } of cacheOf(indexes).sites.get(owner.cls) ?? []) {
    const value = keywordArgument(call, field);
    const type = value === undefined ? undefined : typeOf(indexes, file, fn, value, depth + 1);
    if (type === undefined) continue;
    if (found !== undefined && found.cls !== type.cls) return undefined;
    found = type;
  }
  return found;
}

function keywordArgument(call: Node, name: string): Node | undefined {
  for (const arg of fieldOf(call, "arguments")?.children() ?? []) {
    if (arg.kind() === "keyword_argument" && fieldOf(arg, "name")?.text() === name) return fieldOf(arg, "value");
  }
  return undefined;
}

/** A module-level value's class: `client = Client()`, of the file or imported from another. */
function moduleValue(indexes: Indexes, file: string, name: string, depth: number): FoundClass | undefined {
  const index = indexes.get(file);
  if (index === undefined) return undefined;
  const value = index.top.locals.get(name);
  if (value !== undefined && value !== null) return typeOf(indexes, file, index.top, value, depth + 1);
  const link = index.links.get(name);
  return link?.name !== undefined && link.file !== file
    ? moduleValue(indexes, link.file, link.name, depth + 1)
    : undefined;
}

function classNamed(indexes: Indexes, file: string, name: string): FoundClass | undefined {
  const index = indexes.get(file);
  const cls = index?.classes.find((c) => c.name === name);
  if (cls !== undefined) return { file, cls };
  const link = index?.links.get(name);
  return link?.name !== undefined && link.file !== file ? classNamed(indexes, link.file, link.name) : undefined;
}

function returnType(indexes: Indexes, target: Found): FoundClass | undefined {
  const hint = fieldOf(target.fn.node, "return_type");
  return hint === undefined ? undefined : hinted(indexes, target.file, hint);
}

/** A parameter's type hint. */
function parameterHint(fn: Fn, name: string): Node | undefined {
  for (const param of fieldOf(fn.node, "parameters")?.children() ?? []) {
    const kind = param.kind();
    if (kind !== "typed_parameter" && kind !== "typed_default_parameter") continue;
    const id =
      fieldOf(param, "name")?.text() ??
      param
        .children()
        .find((c) => c.kind() === "identifier")
        ?.text();
    if (id === name) return fieldOf(param, "type");
  }
  return undefined;
}

/** A class field's hint, `name: Type` in the class's body, as a dataclass has it. */
function classFieldHint(indexes: Indexes, owner: FoundClass, name: string): Node | undefined {
  const root = indexes.get(owner.file)?.parsed.root;
  const node = root
    ?.findAll({ rule: { kind: "class_definition" } })
    .find((cls) => fieldOf(cls, "name")?.text() === owner.cls.name);
  const body = node === undefined ? undefined : fieldOf(node, "body");
  for (const statement of body?.children() ?? []) {
    const assignment = statement.children().find((child) => child.kind() === "assignment");
    if (assignment === undefined || fieldOf(assignment, "left")?.text() !== name) continue;
    const type = fieldOf(assignment, "type");
    if (type !== undefined) return type;
  }
  return undefined;
}

/**
 * The class a type hint names: `Client`, `Client | None`, `Optional[Client]`, `"Client"` or `module.Client`. A
 * container (`list[Client]`) names no instance.
 */
function hinted(indexes: Indexes, file: string, hint: Node): FoundClass | undefined {
  for (const part of hint.text().replace(/["']/g, "").split("|")) {
    const name = part.trim().replace(/^Optional\[(.+)\]$/, "$1");
    const dot = name.lastIndexOf(".");
    if (!/^[A-Za-z_][\w.]*$/.test(name)) continue;
    const link = dot < 0 ? undefined : indexes.get(file)?.links.get(name.slice(0, dot));
    const found =
      dot < 0
        ? classNamed(indexes, file, name)
        : link !== undefined && link.name === undefined
          ? classNamed(indexes, link.file, name.slice(dot + 1))
          : undefined;
    if (found !== undefined) return found;
  }
  return undefined;
}
