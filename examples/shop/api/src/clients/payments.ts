import { createHmac, timingSafeEqual } from "node:crypto";

const BASE = process.env.PAYMENTS_BASE_URL;

export async function charge(orderId: string, amountCents: number): Promise<void> {
  const response = await fetch(`${BASE}/charges`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ reference: orderId, amount: amountCents }),
  });
  if (!response.ok) throw new Error(`Charge failed: ${response.status}`);
}

export function verifySignature(signature: unknown, body: unknown): boolean {
  if (typeof signature !== "string") return false;
  const expected = createHmac("sha256", process.env.PAYMENTS_WEBHOOK_SECRET ?? "")
    .update(JSON.stringify(body))
    .digest("hex");
  return signature.length === expected.length && timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

// Not in the design: an outside system the design doesn't know, so the scan reports it as drift.
export async function lookupFx(currency: string): Promise<number> {
  const response = await fetch(`https://api.fx-rates.example/latest?base=${currency}`);
  const body = (await response.json()) as { rate: number };
  return body.rate;
}
