import sendgrid from "@sendgrid/mail";
import { customerEmail } from "../db/orders.ts";

sendgrid.setApiKey(process.env.SENDGRID_API_KEY ?? "");

export async function sendOrderConfirmation(customerId: string, orderId: string): Promise<void> {
  const to = await customerEmail(customerId);
  if (to === undefined) return;
  await sendgrid.send({ to, from: "orders@shop.example", subject: "Your order", text: `Order ${orderId} received.` });
}

export async function sendDigest(to: string, count: number): Promise<void> {
  await sendgrid.send({ to, from: "orders@shop.example", subject: "Yesterday", text: `${count} orders.` });
}
