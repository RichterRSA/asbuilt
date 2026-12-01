/** A Prisma model: its name in the schema, its client property, and the table it lives in. */
export type PrismaModel = { name: string; delegate: string; table: string };

/**
 * Reads the models of a Prisma schema: `model User { … @@map("users") }`. Only what the extractor needs, not a full
 * parser: blocks, `@@map`, and comments.
 */
export function prismaModels(text: string): PrismaModel[] {
  const models: PrismaModel[] = [];
  const source = text.replace(/\/\/.*$/gm, "");
  const block = /^\s*model\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{([^}]*)\}/gm;
  for (let match = block.exec(source); match !== null; match = block.exec(source)) {
    const name = match[1] ?? "";
    const map = /@@map\(\s*(?:name\s*:\s*)?"([^"]+)"\s*\)/.exec(match[2] ?? "");
    models.push({ name, delegate: name.charAt(0).toLowerCase() + name.slice(1), table: map?.[1] ?? name });
  }
  return models;
}
