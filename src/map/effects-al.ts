import { callOf } from "../extract/al/calls.ts";
import { codeChildren, endLineOf, field, identifierOf, lineOf, type Node, walk } from "../extract/al/parse.ts";
import type { BoolBranch, GraphEffect } from "./trace-graph.ts";

/**
 * Extracts typed `guard`, `validate`, and `ui` effects from an AL procedure or trigger AST.
 */
export function alEffects(codeNode: Node): GraphEffect[] {
  const effects: GraphEffect[] = [];
  const seen = new Set<string>();
  const add = (effect: GraphEffect) => {
    const key = `${effect.line}\u0000${effect.kind}\u0000${effect.label}`;
    if (seen.has(key)) return;
    seen.add(key);
    effects.push(effect);
  };

  for (const node of walk(codeNode)) {
    if (node.type === "if_statement") {
      const thenBranch = field(node, "then_branch");
      const errMsg = thenBranch === undefined ? undefined : errorMessage(thenBranch);
      if (errMsg !== undefined) {
        const cond = field(node, "condition");
        const { label, detail } = formatGuardCondition(cond, errMsg);
        add({ line: lineOf(node), kind: "guard", label, ...(detail !== undefined ? { detail } : {}) });
      }
      continue;
    }

    if (node.type === "call_expression") {
      const fn = field(node, "function");
      const argList = field(node, "arguments");
      const args = argList === undefined ? [] : codeChildren(argList);

      // Bare TestField(Field[, Expected])
      if (fn?.type === "identifier" || fn?.type === "quoted_identifier") {
        if (identifierOf(fn)?.toLowerCase() === "testfield" && args[0] !== undefined) {
          add(formatTestField(lineOf(node), undefined, args[0], args[1]));
        }
        continue;
      }

      const call = callOf(node);
      if (call === undefined) continue;

      if (call.member === "testfield" && call.args[0] !== undefined) {
        add(formatTestField(call.line, call.receiver, call.args[0], call.args[1]));
      } else if (call.receiver?.toLowerCase() === "page" && (call.member === "run" || call.member === "runmodal")) {
        const pageName = pageTargetName(call.args[0]);
        if (pageName !== undefined) {
          add({
            line: call.line,
            kind: "ui",
            label: `Open ${pageName}`,
            detail: `Page.${call.member === "runmodal" ? "RunModal" : "Run"}`,
          });
        }
      }
    }
  }

  return effects;
}

function errorMessage(branch: Node): string | undefined {
  for (const n of walk(branch)) {
    if (n.type !== "call_expression") continue;
    const fn = field(n, "function");
    if (identifierOf(fn)?.toLowerCase() !== "error") continue;
    const argList = field(n, "arguments");
    const first = argList === undefined ? undefined : codeChildren(argList)[0];
    if (first?.type === "string_literal") {
      return first.text.slice(1, -1).replaceAll("''", "'");
    }
    return "";
  }
  return undefined;
}

function cleanExpr(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replace(/''/g, "empty")
    .replace(/"([^"]+)"/g, "$1")
    .replace(/\b[\w ]+\.[\w ]+::([\w ]+)/g, "$1")
    .replace(/\b\w+::([\w]+)/g, "$1")
    .trim();
}

function truncate(text: string, max = 96): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function formatTestField(
  line: number,
  receiver: string | undefined,
  fieldNode: Node,
  expectedNode?: Node,
): GraphEffect {
  const fieldName = identifierOf(fieldNode) ?? cleanExpr(fieldNode.text);
  const expected = expectedNode === undefined ? undefined : cleanExpr(expectedNode.text);
  const label = expected !== undefined ? `Require ${fieldName} = ${expected}` : `Require ${fieldName}`;
  const prefix = receiver !== undefined ? `${receiver}.${fieldName}` : fieldName;
  const detail = expected !== undefined ? `${prefix} = ${expected}` : prefix;
  return { line, kind: "validate", label: truncate(label), detail: truncate(detail, 120) };
}

function formatGuardCondition(cond: Node | undefined, errMsg: string): { label: string; detail?: string } {
  if (cond === undefined) {
    return { label: "Stop on guard", ...(errMsg !== "" ? { detail: `Error: ${errMsg}` } : {}) };
  }
  const raw = truncate(cleanExpr(cond.text), 110);
  const detail = errMsg !== "" ? `Error: ${truncate(errMsg, 80)}` : undefined;
  if (cond.type === "comparison_expression") {
    const op = field(cond, "operator")?.text.trim();
    const left = field(cond, "left");
    const right = field(cond, "right");
    if (op === "<>" && left !== undefined && right !== undefined) {
      const lText = cleanExpr(left.text);
      const shortL = lText.includes(".") ? lText.slice(lText.lastIndexOf(".") + 1) : lText;
      const rText = cleanExpr(right.text);
      return { label: truncate(`Stop unless ${shortL} = ${rText}`), ...(detail !== undefined ? { detail } : {}) };
    }
  }
  if (/^not\s+/i.test(raw)) {
    return { label: truncate(`Stop unless ${raw.slice(4).trim()}`), ...(detail !== undefined ? { detail } : {}) };
  }
  return { label: truncate(`Stop if ${raw}`), ...(detail !== undefined ? { detail } : {}) };
}

function pageTargetName(arg: Node | undefined): string | undefined {
  if (arg === undefined) return undefined;
  if (arg.type === "database_reference" && field(arg, "keyword")?.text.toLowerCase() === "page") {
    return identifierOf(field(arg, "table_name"));
  }
  const cleaned = cleanExpr(arg.text);
  return cleaned.length > 0 ? cleaned : undefined;
}

export function alFnMeta(codeNode: Node): {
  errorRanges: [number, number][];
  params: string[];
  boolBranches: BoolBranch[];
} {
  const params: string[] = [];
  for (const p of field(codeNode, "parameters")?.namedChildren ?? []) {
    const id = identifierOf(field(p, "name"));
    if (id !== undefined) params.push(id.toLowerCase());
  }

  const errorRanges: [number, number][] = [];
  const boolBranches: BoolBranch[] = [];
  for (const node of walk(codeNode)) {
    if (node.type !== "if_statement") continue;
    const cond = field(node, "condition");
    const thenBranch = field(node, "then_branch");
    const elseBranch = field(node, "else_branch");

    if (cond !== undefined && thenBranch !== undefined) {
      const condId = identifierOf(cond)?.toLowerCase();
      if (condId !== undefined && params.includes(condId)) {
        boolBranches.push({
          param: condId,
          expect: true,
          startLine: lineOf(thenBranch),
          endLine: endLineOf(thenBranch),
        });
      } else if (/^not\s+([A-Za-z_]\w*)$/i.test(cond.text.trim())) {
        const m = /^not\s+([A-Za-z_]\w*)$/i.exec(cond.text.trim());
        const name = m?.[1]?.toLowerCase();
        if (name !== undefined && params.includes(name)) {
          boolBranches.push({
            param: name,
            expect: false,
            startLine: lineOf(thenBranch),
            endLine: endLineOf(thenBranch),
          });
        }
      }
      if (elseBranch !== undefined && /\bcodeunit\.run\b/i.test(cond.text)) {
        errorRanges.push([lineOf(elseBranch), endLineOf(elseBranch)]);
      }
    }
  }
  return { errorRanges, params, boolBranches };
}

export function alBoolArgs(node: Node): Record<number, boolean> | undefined {
  if (node.type !== "call_expression") return undefined;
  const argList = field(node, "arguments");
  if (argList === undefined) return undefined;
  const args = codeChildren(argList);
  let out: Record<number, boolean> | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a?.type === "boolean") {
      out ??= {};
      out[i] = a.text.toLowerCase() === "true";
    }
  }
  return out;
}
