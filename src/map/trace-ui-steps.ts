import { routeMatches } from "../design/routes.ts";
import { child, isNode, memberName, type Node, nameOf, type Parsed, stringOf, walk } from "../extract/js/parse.ts";
import type { KnownFlowTarget, MapFlowStep } from "./trace-steps.ts";
import type { FileInfo, SymbolTracer } from "./trace-symbols.ts";

const FETCH_NAMES = new Set(["fetch", "useFetch", "apiFetch", "request"]);

/** Walks a page and its imported UI components to trace `<button>`/`<form>` -> `fetch`/Server Action triggers. */
export function tracePageUiSteps(
  entryFile: string,
  tracer: SymbolTracer,
  knownFlows: readonly KnownFlowTarget[],
): MapFlowStep[] {
  const queue = [entryFile];
  const seen = new Set<string>([entryFile]);
  const uiFiles: FileInfo[] = [];

  for (let i = 0; i < queue.length && uiFiles.length < 20; i++) {
    const f = queue[i];
    if (f === undefined) break;
    const info = tracer.getFileInfo(f);
    if (info === undefined) continue;
    uiFiles.push(info);
    for (const imp of info.imports.values()) {
      if (!seen.has(imp.file)) {
        seen.add(imp.file);
        queue.push(imp.file);
      }
    }
  }

  const routes = knownFlows.filter((k) => k.trigger === "route");
  const actionsByName = new Map(knownFlows.filter((k) => k.trigger === "action").map((k) => [k.name, k]));
  const steps: MapFlowStep[] = [];
  const dedupe = new Set<string>();

  for (const info of uiFiles) {
    const handlerLabels = collectJsxLabels(info.parsed);
    for (const [fnName, fn] of info.functions) {
      const ctxLabel = handlerLabels.get(fnName);
      walk(fn.node, (node) => {
        if (node.type !== "CallExpression") return;
        const callee = child(node, "callee");
        const callName = nameOf(callee) ?? memberName(callee);
        const line = info.parsed.line(node.start);

        if (
          callName !== undefined &&
          FETCH_NAMES.has(callName) &&
          Array.isArray(node.arguments) &&
          isNode(node.arguments[0])
        ) {
          const url = extractApiPath(node.arguments[0]);
          if (url === undefined) return;
          const method = extractFetchMethod(isNode(node.arguments[1]) ? node.arguments[1] : undefined);
          const candidate = `${method} ${url}`;
          const matched = routes.find((r) => routeMatches(r.value, candidate))?.value;
          const key = `ui:${candidate}:${ctxLabel ?? ""}`;
          if (dedupe.has(key)) return;
          dedupe.add(key);
          const step: MapFlowStep = { kind: "ui", label: candidate, file: info.parsed.file, line };
          if (ctxLabel !== undefined) step.detail = ctxLabel;
          if (matched !== undefined) step.target = matched;
          steps.push(step);
          return;
        }

        if (callName !== undefined && info.imports.has(callName)) {
          const imp = info.imports.get(callName);
          const action = actionsByName.get(imp?.exportedName ?? callName);
          if (action !== undefined) {
            const key = `act:${action.value}:${ctxLabel ?? ""}`;
            if (dedupe.has(key)) return;
            dedupe.add(key);
            const step: MapFlowStep = {
              kind: "ui",
              label: action.value,
              target: action.value,
              file: info.parsed.file,
              line,
            };
            if (ctxLabel !== undefined) step.detail = ctxLabel;
            steps.push(step);
          }
        }
      });
    }
  }
  return steps.slice(0, 25);
}

function collectJsxLabels(parsed: Parsed): Map<string, string> {
  const labels = new Map<string, string>();
  walk(parsed.result.program, (node) => {
    if (node.type !== "JSXElement") return;
    const opening = child(node, "openingElement");
    if (opening === undefined) return;
    const tag = nameOf(child(opening, "name"));
    if (tag !== "button" && tag !== "Button" && tag !== "form") return;
    const attrs = opening.attributes;
    if (!Array.isArray(attrs)) return;
    for (const attr of attrs) {
      if (!isNode(attr) || attr.type !== "JSXAttribute") continue;
      const attrName = nameOf(child(attr, "name"));
      if (attrName !== "onClick" && attrName !== "onSubmit" && attrName !== "action") continue;
      const attrVal = child(attr, "value");
      const expr = attrVal === undefined ? undefined : child(attrVal, "expression");
      const handlerName = expr === undefined ? undefined : nameOf(expr);
      if (handlerName === undefined) continue;
      const text = jsxText(node).trim().replace(/\s+/g, " ");
      labels.set(
        handlerName,
        text !== "" && tag !== "form" ? `Button "${text.slice(0, 28)}"` : `Handler ${handlerName}`,
      );
    }
  });
  return labels;
}

function jsxText(node: Node): string {
  if (node.type === "JSXText" && typeof node.value === "string") return node.value;
  const kids = node.children;
  if (!Array.isArray(kids)) return "";
  return kids.filter(isNode).map(jsxText).join(" ");
}

function extractApiPath(node: Node): string | undefined {
  let raw = stringOf(node);
  if (raw === undefined && node.type === "TemplateLiteral" && Array.isArray(node.quasis)) {
    const parts: string[] = [];
    for (let i = 0; i < node.quasis.length; i++) {
      const q = node.quasis[i];
      if (!isNode(q)) continue;
      const val = q.value;
      const cooked =
        typeof val === "object" && val !== null && "cooked" in val && typeof val.cooked === "string" ? val.cooked : "";
      parts.push(cooked);
      if (i < node.quasis.length - 1) parts.push("{id}");
    }
    raw = parts.join("");
  }
  if (raw === undefined || !raw.startsWith("/api/")) return undefined;
  return raw.split("?")[0]?.trim();
}

function extractFetchMethod(opts: Node | undefined): string {
  if (opts?.type !== "ObjectExpression" || !Array.isArray(opts.properties)) return "GET";
  for (const prop of opts.properties) {
    if (!isNode(prop) || prop.type !== "Property") continue;
    if (nameOf(child(prop, "key")) === "method") {
      const m = stringOf(child(prop, "value"));
      if (m !== undefined) return m.toUpperCase();
    }
  }
  return "GET";
}
