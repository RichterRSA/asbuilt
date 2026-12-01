import Fastify from "fastify";
import { startJobs } from "./jobs/digest.ts";
import { adminRoutes } from "./routes/admin.ts";
import { orderRoutes } from "./routes/orders.ts";
import { webhookRoutes } from "./routes/webhooks.ts";

const app = Fastify({ logger: true });
await app.register(orderRoutes);
await app.register(webhookRoutes);
await app.register(adminRoutes);
startJobs();
await app.listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
