import type { Fact } from "../../facts/fact.ts";
import { envNameOf, fieldOf, lineOf, type Parsed, stringOf } from "./parse.ts";
import type { FileIndex } from "./scope.ts";

/** An absolute URL with a host, and nothing that isn't part of a URL. */
const ABSOLUTE = /^[a-z][a-z0-9+.-]*:\/\/[^/{\s]+\S*$/i;

/** An `env` fact for each read of `os.environ["X"]`, `os.environ.get("X")` and `os.getenv("X")`, however `os` is imported. */
export function envFacts(parsed: Parsed): Fact[] {
  const facts: Fact[] = [];
  for (const node of parsed.root.findAll({ rule: { any: [{ kind: "call" }, { kind: "subscript" }] } })) {
    const name = envNameOf(parsed, node);
    if (name === undefined) continue;
    // `os.environ["X"] = …` sets the variable.
    const parent = node.parent();
    const left = parent?.kind() === "assignment" ? fieldOf(parent, "left") : undefined;
    if (left !== undefined && left.range().start.index === node.range().start.index) continue;
    facts.push({ fact: "env", name, at: { file: parsed.file, line: lineOf(node) } });
  }
  return facts;
}

/**
 * A module-level name assigned an absolute URL, or a parameter whose default is one, is an `http` fact with no
 * method: a base URL the code states, wherever it sends it.
 */
export function baseUrls(index: FileIndex): Fact[] {
  const facts: Fact[] = [];
  const file = index.parsed.file;
  for (const statement of index.parsed.root.children()) {
    const assignment = statement.kind() === "expression_statement" ? statement.children()[0] : undefined;
    if (assignment?.kind() !== "assignment" || fieldOf(assignment, "left")?.kind() !== "identifier") continue;
    const text = stringOf(fieldOf(assignment, "right"));
    if (text !== undefined && ABSOLUTE.test(text)) {
      facts.push({ fact: "http", url: { literal: text }, at: { file, line: lineOf(assignment) } });
    }
  }
  for (const fn of index.fns) {
    for (const value of fn.params.values()) {
      const text = value === null ? undefined : stringOf(value);
      if (value !== null && text !== undefined && ABSOLUTE.test(text)) {
        facts.push({ fact: "http", url: { literal: text }, at: { file, line: lineOf(value) } });
      }
    }
  }
  return facts;
}
