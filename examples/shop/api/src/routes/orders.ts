import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sendOrderConfirmation } from "../clients/mail.ts";
import { charge } from "../clients/payments.ts";
import { findOrder, insertOrder } from "../db/orders.ts";

const NewOrder = z.object({
  customerId: z.string(),
  lines: z.array(z.object({ sku: z.string(), quantity: z.number().int().positive() })).min(1),
  totalCents: z.number().int().nonnegative(),
});

export async function orderRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { id: string } }>("/orders/:id", async (request, reply) => {
    const order = await findOrder(request.params.id);
    return order ?? reply.code(404).send({ error: "No such order." });
  });

  app.post("/orders", async (request, reply) => {
    const order = NewOrder.parse(request.body);
    const id = await insertOrder(order);
    await charge(id, order.totalCents);
    await sendOrderConfirmation(order.customerId, id);
    return reply.code(201).send({ id });
  });
}
