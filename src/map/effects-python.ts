import { fieldOf, type Node } from "../extract/py/parse.ts";
import { walkScope } from "../extract/py/scope.ts";
import type { BoolBranch, GraphEffect } from "./trace-graph.ts";

const AUTH_CALL = /^(require_auth|check_auth|verify_token|authenticate|require_role|verify_signature)$/i;
const VALIDATE_METHOD = /^(model_validate|parse_obj|validate)$/i;
const VALIDATE_PREFIX = /^validate_/i;

/**
 * Extracts typed `guard` and `validate` effects from a Python function body AST.
 */
export function pythonEffects(body: Node): GraphEffect[] {
  const effects: GraphEffect[] = [];
  const seen = new Set<string>();
  const add = (effect: GraphEffect) => {
    const key = `${effect.line}\u0000${effect.kind}\u0000${effect.label}`;
    if (seen.has(key)) return;
    seen.add(key);
    effects.push(effect);
  };

  walkScope(body, (node) => {
    const kind = node.kind();
    const line = node.range().start.line + 1;

    if (kind === "if_statement") {
      const consequence = fieldOf(node, "consequence");
      if (consequence === undefined) return;
      const outcome = guardOutcome(consequence);
      if (outcome === undefined) return;
      const condNode = fieldOf(node, "condition");
      const cond = condNode === undefined ? "condition" : collapse(condNode.text());
      const label = formatStopLabel(cond);
      const effKind = outcome.status === 400 || outcome.status === 422 ? "validate" : "guard";
      const detail =
        outcome.status !== undefined
          ? `HTTP ${outcome.status}`
          : outcome.raised !== undefined
            ? `raise ${outcome.raised}`
            : undefined;
      add({ line, kind: effKind, label, ...(detail !== undefined ? { detail: truncate(detail, 120) } : {}) });
      return;
    }

    if (kind === "assert_statement") {
      const first = node.children().find((c) => c.isNamed());
      const cond = first === undefined ? "assertion" : collapse(first.text());
      add({ line, kind: "validate", label: truncate(`Assert ${cond}`), detail: truncate(cond, 80) });
      return;
    }

    if (kind === "call") {
      const callee = fieldOf(node, "function");
      if (callee === undefined) return;
      if (callee.kind() === "identifier") {
        const name = callee.text();
        if (AUTH_CALL.test(name)) {
          add({ line, kind: "guard", label: name });
        } else if (VALIDATE_PREFIX.test(name)) {
          add({ line, kind: "validate", label: `Validate (${name})` });
        }
      } else if (callee.kind() === "attribute") {
        const attr = fieldOf(callee, "attribute")?.text();
        const obj = fieldOf(callee, "object")?.text();
        if (attr !== undefined && VALIDATE_METHOD.test(attr) && obj !== undefined) {
          add({ line, kind: "validate", label: truncate(`Validate ${obj}`), detail: `${obj}.${attr}` });
        } else if (attr !== undefined && AUTH_CALL.test(attr)) {
          add({ line, kind: "guard", label: obj !== undefined ? `${obj}.${attr}` : attr });
        }
      }
    }
  });

  return effects;
}

function guardOutcome(consequence: Node): { status?: number; raised?: string } | undefined {
  let found: { status?: number; raised?: string } | undefined;
  walkScope(consequence, (n) => {
    if (found !== undefined) return;
    const k = n.kind();
    if (k === "raise_statement") {
      const expr = n.children().find((c) => c.isNamed());
      const raised = expr === undefined ? undefined : collapse(expr.text());
      found = raised !== undefined ? { raised: truncate(raised, 50) } : {};
      return;
    }
    if (k === "return_statement") {
      const m = /\bstatus_code\s*=\s*(4\d\d)\b/.exec(n.text());
      if (m?.[1] !== undefined) {
        found = { status: Number(m[1]) };
      }
    }
  });
  return found;
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function truncate(text: string, max = 96): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function formatStopLabel(cond: string): string {
  if (cond.startsWith("not ")) return truncate(`Stop unless ${cond.slice(4).trim()}`);
  return truncate(`Stop if ${cond}`);
}

export function pythonFnMeta(
  fnNode: Node,
  body: Node,
): { errorRanges: [number, number][]; params: string[]; boolBranches: BoolBranch[] } {
  const params: string[] = [];
  for (const p of fieldOf(fnNode, "parameters")?.children() ?? []) {
    const k = p.kind();
    if (k === "identifier") {
      params.push(p.text());
    } else if (k === "typed_parameter" || k === "default_parameter" || k === "typed_default_parameter") {
      const id =
        fieldOf(p, "name")?.text() ??
        p
          .children()
          .find((c) => c.kind() === "identifier")
          ?.text();
      if (id !== undefined) params.push(id);
    }
  }

  const bodyStmts = body.children().filter((c) => c.isNamed());
  const lastBodyStmt = bodyStmts[bodyStmts.length - 1];
  const errorRanges: [number, number][] = [];
  const boolBranches: BoolBranch[] = [];
  walkScope(body, (n) => {
    const k = n.kind();
    if (k === "except_clause") {
      const r = n.range();
      errorRanges.push([r.start.line + 1, r.end.line + 1]);
    } else if (k === "if_statement") {
      const cond = fieldOf(n, "condition");
      const cons = fieldOf(n, "consequence");
      if (cond === undefined || cons === undefined) return;
      const r = cons.range();
      if (
        (n !== lastBodyStmt || /\b(attempts|failed|error|expired|invalid)\b/i.test(cond.text())) &&
        isAbortBlock(cons)
      ) {
        errorRanges.push([r.start.line + 1, r.end.line + 1]);
      }
      if (cond.kind() === "identifier" && params.includes(cond.text())) {
        boolBranches.push({ param: cond.text(), expect: true, startLine: r.start.line + 1, endLine: r.end.line + 1 });
      } else if (cond.kind() === "not_operator") {
        const arg = fieldOf(cond, "argument");
        if (arg?.kind() === "identifier" && params.includes(arg.text())) {
          boolBranches.push({ param: arg.text(), expect: false, startLine: r.start.line + 1, endLine: r.end.line + 1 });
        }
      }
    }
  });
  return { errorRanges, params, boolBranches };
}

function isAbortBlock(cons: Node): boolean {
  const stmts = cons.children().filter((c) => c.isNamed());
  const last = stmts[stmts.length - 1];
  if (last === undefined) return false;
  if (last.kind() === "raise_statement") return true;
  if (last.kind() !== "return_statement") return false;
  const val = last.children().find((c) => c.isNamed());
  if (val === undefined) return true;
  const txt = val.text().trim();
  if (txt === "None" || txt === "False") return true;
  return /\bstatus_code\s*=\s*[45]\d\d\b/.test(txt);
}

export function pythonBoolArgs(callNode: Node, isMethod: boolean): Record<number, boolean> | undefined {
  const args =
    fieldOf(callNode, "arguments")
      ?.children()
      .filter((c) => c.isNamed()) ?? [];
  const offset = isMethod ? 1 : 0;
  let out: Record<number, boolean> | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a?.kind() === "true" || a?.kind() === "false") {
      out ??= {};
      out[i + offset] = a.kind() === "true";
    }
  }
  return out;
}
