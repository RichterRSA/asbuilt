import azure.functions as func
import requests

app = func.FunctionApp(http_auth_level=func.AuthLevel.FUNCTION)


@app.route(route="ClassifyScan", methods=["POST"])
def classify_scan(req: func.HttpRequest) -> func.HttpResponse:
    tenant = req.params.get("tenant")
    company = req.params.get("company")
    base = f"https://api.businesscentral.dynamics.com/v2.0/{tenant}/production"
    known = requests.get(f"{base}/api/harbourline/yard/v1.0/companies({company})/containers", timeout=10)
    requests.get(f"https://api.businesscentral.dynamics.com/v2.0/{tenant}/production/api/v2.0/companies", timeout=10)
    return func.HttpResponse(known.text, status_code=200)


@app.route(route="health", methods=["GET"], auth_level=func.AuthLevel.ANONYMOUS)
def health(req: func.HttpRequest) -> func.HttpResponse:
    return func.HttpResponse("ok")
