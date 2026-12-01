import cron from "node-cron";
import { sendDigest } from "../clients/mail.ts";
import { ordersSince } from "../db/orders.ts";

export async function sendDailyDigest(): Promise<void> {
  const orders = await ordersSince(new Date(Date.now() - 24 * 60 * 60 * 1000));
  await sendDigest(process.env.DIGEST_TO ?? "owner@shop.example", orders.length);
}

export function startJobs(): void {
  cron.schedule("0 7 * * *", sendDailyDigest);
}
