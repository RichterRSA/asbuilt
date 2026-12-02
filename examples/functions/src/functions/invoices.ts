import { app, type HttpRequest, type HttpResponseInit, type InvocationContext, output } from "@azure/functions";

const renderQueue = output.storageQueue({
  queueName: "invoice-render",
  connection: "INVOICE_STORAGE",
});

export async function createInvoice(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  const invoice = await request.json();
  context.extraOutputs.set(renderQueue, invoice);
  return { status: 202 };
}

export async function getInvoice(request: HttpRequest): Promise<HttpResponseInit> {
  return { jsonBody: { id: request.params.id } };
}

app.http("createInvoice", {
  methods: ["POST"],
  authLevel: "anonymous",
  route: "invoices",
  extraOutputs: [renderQueue],
  handler: createInvoice,
});

app.get("getInvoice", {
  authLevel: "function",
  route: "invoices/{id:guid}",
  handler: getInvoice,
});
