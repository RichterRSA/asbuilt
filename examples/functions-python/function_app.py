import azure.functions as func

from workers import workers

app = func.FunctionApp(http_auth_level=func.AuthLevel.FUNCTION)
app.register_functions(workers)


@app.function_name(name="createInvoice")
@app.route(route="invoices", methods=["POST"], auth_level=func.AuthLevel.ANONYMOUS)
@app.queue_output(arg_name="render", queue_name="invoice-render", connection="INVOICE_STORAGE")
def create_invoice(req: func.HttpRequest, render: func.Out[str]) -> func.HttpResponse:
    render.set(req.get_body().decode())
    return func.HttpResponse(status_code=202)


@app.route(route="invoices/{id:guid}", methods=[func.HttpMethod.GET])
def get_invoice(req: func.HttpRequest) -> func.HttpResponse:
    return func.HttpResponse(req.route_params["id"])
