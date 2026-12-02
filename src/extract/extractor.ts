import type { Fact, FactKind } from "../facts/fact.ts";

/** What an extractor is given: the repository's root and its files, relative to the root. */
export type ExtractInput = {
  root: string;
  files: readonly string[];
  /** A file's text. */
  read: (file: string) => Promise<string>;
};

/**
 * Where an extractor looked for a kind of fact. A designed item of that kind in a file under `root` that the extractor
 * didn't report is missing from the code; an item outside every covered root is unchecked, not missing.
 */
/** Where an extractor looked for a kind of fact; `by` is the extractor, which the core fills in as for facts. */
export type Coverage = { kind: FactKind; root: string; store?: Store; by?: string };

/** What identifies a datastore's client in `data` facts. */
export type Store = { package: string } | { env: string };

/** `warnings`: for people, such as a kind of fact this version of asbuilt doesn't know. */
export type Extracted = { facts: Fact[]; covers: Coverage[]; warnings?: string[] };

export type Extractor = {
  id: string;
  extract: (input: ExtractInput) => Promise<Extracted>;
};
