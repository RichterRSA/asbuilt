import { describe, expect, it } from "vitest";
import type { ExtractInput } from "./extractor.ts";
import { prisma } from "./prisma.ts";
import { prismaModels } from "./prisma-schema.ts";

const SCHEMA = `
model User {
  id Int @id
  // @@map("not_this")
  @@map("users")
}
model EmailMessage {
  id Int @id
  @@map(name: "email_messages")
}
model Tag {
  id Int @id
}
`;

function memory(files: Record<string, string>): ExtractInput {
  return { root: "/repo", files: Object.keys(files).sort(), read: async (file) => files[file] ?? "" };
}

async function facts(code: string) {
  const { facts } = await prisma.extract(memory({ "prisma/schema.prisma": SCHEMA, "src/a.ts": code }));
  return facts.map((fact) => (fact.fact === "data" ? `${fact.collection} ${fact.op} @${fact.at.line}` : fact.fact));
}

describe("prisma", () => {
  it("reads models, their client names and their tables", () => {
    expect(prismaModels(SCHEMA)).toEqual([
      { name: "User", delegate: "user", table: "users" },
      { name: "EmailMessage", delegate: "emailMessage", table: "email_messages" },
      { name: "Tag", delegate: "tag", table: "Tag" },
    ]);
  });

  it("reports client calls by table, whatever the client variable is", async () => {
    const code = [
      "await db.user.findMany();",
      "await tx.emailMessage.create({ data });",
      "async function f(client: PrismaClient) { await client.tag.deleteMany(); }",
      "await this.prisma.user.upsert({});",
    ].join("\n");
    expect(await facts(code)).toEqual(["users read @1", "email_messages write @2", "Tag delete @3", "users write @4"]);
  });

  it("ignores calls that aren't a model's client methods", async () => {
    const code = ["db.user.findMany();", "db.order.findMany();", "db.user.save();", "db['user'].findMany();"].join(
      "\n",
    );
    expect(await facts(code)).toEqual(["users read @1"]);
  });

  it("reads tables named in raw SQL", async () => {
    const code = [
      `await db.$queryRaw\`SELECT * FROM "users" u JOIN email_messages m ON m.user_id = u.id WHERE u.id = \${id}\`;`,
      'await db.$executeRawUnsafe("DELETE FROM tag WHERE id = $1", id);',
      "await db.$executeRaw`UPDATE public.users SET x = 1`;",
      "await db.$queryRaw`SELECT * FROM unknown_table`;",
    ].join("\n");
    expect(await facts(code)).toEqual(["users read @1", "email_messages read @1", "Tag delete @2", "users write @3"]);
  });

  it("does nothing without a schema", async () => {
    expect(await prisma.extract(memory({ "src/a.ts": "db.user.findMany();" }))).toEqual({ facts: [], covers: [] });
  });
});
