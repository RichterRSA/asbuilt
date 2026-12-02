import { describe, expect, it } from "vitest";
import type { ExtractInput } from "./extractor.ts";
import { mongodb } from "./mongodb.ts";
import { collectionOfModel } from "./mongoose-names.ts";

function memory(files: Record<string, string>): ExtractInput {
  return { root: "/repo", files: Object.keys(files).sort(), read: async (file) => files[file] ?? "" };
}

async function data(files: Record<string, string>): Promise<string[]> {
  const { facts } = await mongodb.extract(memory(files));
  return facts.map((fact) =>
    fact.fact === "data"
      ? `${"package" in fact.store ? fact.store.package.replace("pkg:npm/", "") : "env"} ${fact.collection} ${fact.op} ${fact.at.file}:${fact.at.line}`
      : "",
  );
}

describe("mongodb", () => {
  it("reads the driver's collections, called directly or through a name", async () => {
    const code = [
      'import { MongoClient } from "mongodb";',
      'const db = new MongoClient("mongodb://x").db("shop");',
      'const ARCHIVE = "orders_archive";',
      'await db.collection("orders").insertOne(order);',
      'const orders = db.collection("orders");',
      "await orders.find({}).toArray();",
      "await db?.collection(ARCHIVE).deleteMany({});",
      'await db.collection("orders").createIndex({ at: 1 });',
      "await orders.watch();",
      'db.collection("orders");',
      "[1, 2].find((n) => n > 1);",
    ].join("\n");
    expect(
      await data({ "api/package.json": JSON.stringify({ dependencies: { mongodb: "6" } }), "api/db.ts": code }),
    ).toEqual([
      "mongodb orders write api/db.ts:4",
      "mongodb orders read api/db.ts:6",
      "mongodb orders_archive delete api/db.ts:7",
      "mongodb orders index api/db.ts:8",
      "mongodb orders read api/db.ts:9",
    ]);
  });

  it("finds Mongoose models by name, wherever the repository defines them", async () => {
    const files = {
      "schemas/package.json": JSON.stringify({ dependencies: { mongoose: "8" } }),
      "schemas/user.js": "module.exports = mongoose.model('User', new Schema({ name: String }));",
      "schemas/entry.ts": [
        "const entrySchema = new mongoose.Schema({}, { collection: 'memory' });",
        "export const Entry = mongoose.models.Entry || mongoose.model('Entry', entrySchema);",
        "export function createTokenModel(m: typeof mongoose) {",
        "  return m.models.Token ?? m.model<IToken>('Token', tokenSchema, 'auth_tokens');",
        "}",
        "export const createAclModel = (m) => m.model('AclEntry', aclSchema);",
      ].join("\n"),
      "api/package.json": JSON.stringify({ dependencies: { mongoose: "8", mongodb: "6" } }),
      "api/users.js": [
        "const { User, Entry: Memory } = require('~/db/models');",
        "await User.findOne({ email });",
        "await Memory.updateMany({}, {});",
        "await mongoose.models.Entry.deleteOne({ _id });",
        "await new User({ name }).save();",
        "await User.collection.insertOne({});",
        "await mongoose.model('User').countDocuments();",
      ].join("\n"),
      "api/tokens.ts": [
        "const Token = createTokenModel(mongoose);",
        "await Token.create({ value });",
        "const Acl = createAclModel(mongoose) as Model<IAcl>;",
        "await Acl.find({}).lean();",
        "export async function migrate({ UserModel }: Deps) {",
        "  await UserModel.find({});",
        "}",
        "await mongoose.connection.db!.collection('raw').findOne({});",
      ].join("\n"),
      "api/other.js": "File.find({ x }); Session.create({}); users.find((u) => u.id);",
    };
    expect(await data(files)).toEqual([
      "mongoose auth_tokens write api/tokens.ts:2",
      "mongoose aclentries read api/tokens.ts:4",
      "mongoose users read api/tokens.ts:6",
      "mongodb raw read api/tokens.ts:8",
      "mongoose users read api/users.js:2",
      "mongoose memory write api/users.js:3",
      "mongoose memory delete api/users.js:4",
      "mongoose users write api/users.js:5",
      "mongoose users write api/users.js:6",
      "mongoose users read api/users.js:7",
    ]);
  });

  it("leaves out test files, and covers each package for the libraries it depends on", async () => {
    const result = await mongodb.extract(
      memory({
        "api/package.json": JSON.stringify({ dependencies: { mongoose: "8" }, devDependencies: { mongodb: "6" } }),
        "api/user.spec.ts": "const Doc = mongoose.model('TestDoc', schema);\nawait Doc.create({});",
        "api/__tests__/raw.js": "db.collection('scratch').drop();",
        "web/package.json": "{}",
        "web/a.ts": "db.collection('orders').find();",
      }),
    );
    expect(result).toEqual({
      facts: [],
      covers: [
        { kind: "data", root: "api/", store: { package: "pkg:npm/mongodb" } },
        { kind: "data", root: "api/", store: { package: "pkg:npm/mongoose" } },
      ],
    });
  });
});

describe("collectionOfModel", () => {
  it("lower-cases and pluralizes as Mongoose does", () => {
    const names = ["User", "AclEntry", "Person", "Status", "Index", "Box", "Wolf", "Conversation", "News", "MCPServer"];
    expect(names.map(collectionOfModel)).toEqual([
      "users",
      "aclentries",
      "people",
      "status",
      "indexes",
      "boxes",
      "wolves",
      "conversations",
      "news",
      "mcpservers",
    ]);
  });
});
