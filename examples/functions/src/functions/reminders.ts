import { app, type InvocationContext, type Timer } from "@azure/functions";

export async function sendReminders(_timer: Timer, context: InvocationContext): Promise<void> {
  context.log("Sending reminders for overdue invoices");
}

app.timer("sendReminders", {
  schedule: "0 0 8 * * 1-5",
  handler: sendReminders,
});
