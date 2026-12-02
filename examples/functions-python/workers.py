import logging

import azure.functions as func

workers = func.Blueprint()


@workers.timer_trigger(arg_name="timer", schedule="0 0 8 * * 1-5")
def send_reminders(timer: func.TimerRequest) -> None:
    logging.info("Sending reminders for overdue invoices")


@workers.queue_trigger(arg_name="message", queue_name="invoice-render", connection="INVOICE_STORAGE")
def render_invoice(message: func.QueueMessage) -> None:
    logging.info("Rendering %s", message.get_body())
