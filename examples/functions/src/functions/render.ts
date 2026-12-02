import { app, type InvocationContext } from "@azure/functions";

export async function renderInvoice(message: unknown, context: InvocationContext): Promise<void> {
  context.log("Rendering", message);
}

app.storageQueue("renderInvoice", {
  queueName: "invoice-render",
  connection: "INVOICE_STORAGE",
  handler: renderInvoice,
});
