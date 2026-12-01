import type { FastifyInstance } from "fastify";
import { reindexOrders } from "../db/orders.ts";

// Not in the design: the scan reports this route as drift.
export async function adminRoutes(app: FastifyInstance): Promise<void> {
  app.post("/admin/reindex", async () => {
    await reindexOrders();
    return { ok: true };
  });
}
