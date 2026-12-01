import type { FastifyInstance } from "fastify";
import { verifySignature } from "../clients/payments.ts";
import { markPaid } from "../db/orders.ts";

export async function webhookRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Body: { orderId: string; status: string } }>("/webhooks/payment", async (request, reply) => {
    if (!verifySignature(request.headers["x-signature"], request.body)) return reply.code(401).send();
    reply.code(202).send();
    if (request.body.status === "paid") await markPaid(request.body.orderId);
  });
}
