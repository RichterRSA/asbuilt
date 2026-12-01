import { describe, expect, it } from "vitest";
import type { ExtractInput } from "./extractor.ts";
import { kysely } from "./kysely.ts";

function memory(files: Record<string, string>): ExtractInput {
  return { root: "/repo", files: Object.keys(files).sort(), read: async (file) => files[file] ?? "" };
}

const PKG = JSON.stringify({ dependencies: { kysely: "0.28.0" } });
const SCHEMA = 'export interface DB { "engine.jobs": Jobs; users: Users; }';

async function facts(code: string, schema = true) {
  const files: Record<string, string> = { "package.json": PKG, "src/a.ts": code };
  if (schema) files["src/db/schema.ts"] = SCHEMA;
  const result = await kysely.extract(memory(files));
  return result.facts.map((fact) => (fact.fact === "data" ? `${fact.collection} ${fact.op} @${fact.at.line}` : ""));
}

describe("kysely", () => {
  it("reads builder calls by table, without the alias, whatever the receiver", async () => {
    const code = [
      'await db.selectFrom("engine.jobs as j").innerJoin("users as u", "u.id", "j.by").selectAll().execute();',
      'await (await c.db()).insertInto("users").values(v).execute();',
      'await trx.updateTable("engine.jobs").set(s).execute();',
      'await db.deleteFrom("users").execute();',
      'await db.selectFrom(["users", "engine.jobs"]).execute();',
    ].join("\n");
    expect(await facts(code)).toEqual([
      "users read @1",
      "engine.jobs read @1",
      "users write @2",
      "engine.jobs write @3",
      "users delete @4",
      "users read @5",
      "engine.jobs read @5",
    ]);
  });

  it("reads sql templates for the tables the schema knows", async () => {
    const code = [
      "await sql`SELECT 1 FROM engine.jobs WHERE x IN (SELECT id FROM recent)`.execute(db);",
      "await sql`UPDATE users SET seen = now()`.execute(db);",
      'db.selectFrom("recent").selectAll();',
    ].join("\n");
    expect(await facts(code)).toEqual(["engine.jobs read @1", "users write @2"]);
  });

  it("takes every builder table, and no sql, without a schema", async () => {
    const code = ['db.selectFrom("anything as a");', "sql`DELETE FROM users`;"].join("\n");
    expect(await facts(code, false)).toEqual(["anything read @1"]);
  });
});
