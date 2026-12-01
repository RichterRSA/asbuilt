import { ObjectId } from "mongodb";
import { db } from "./client.ts";

type NewOrder = { customerId: string; lines: { sku: string; quantity: number }[]; totalCents: number };

export async function insertOrder(order: NewOrder): Promise<string> {
  const result = await db.collection("orders").insertOne({ ...order, status: "new", createdAt: new Date() });
  return result.insertedId.toHexString();
}

export async function findOrder(id: string) {
  return db.collection("orders").findOne({ _id: new ObjectId(id) });
}

export async function markPaid(id: string): Promise<void> {
  await db.collection("orders").updateOne({ _id: new ObjectId(id) }, { $set: { status: "paid" } });
}

export async function ordersSince(since: Date) {
  return db.collection("orders").find({ createdAt: { $gte: since } }).toArray();
}

export async function customerEmail(customerId: string): Promise<string | undefined> {
  const customer = await db.collection("customers").findOne({ _id: new ObjectId(customerId) });
  return customer?.email;
}

export async function reindexOrders(): Promise<void> {
  await db.collection("orders").createIndex({ customerId: 1, createdAt: -1 });
}
