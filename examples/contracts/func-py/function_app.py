import azure.functions as func
import requests

app = func.FunctionApp(http_auth_level=func.AuthLevel.FUNCTION)

BASE = "https://api.businesscentral.dynamics.com/v2.0/production/api/harbourline/yard/v1.0"


@app.route(route="Slots", methods=["GET"])
def slots(req: func.HttpRequest) -> func.HttpResponse:
    company = req.params.get("company")
    answer = requests.get(f"{BASE}/companies({company})/containers", timeout=10)
    containers = answer.json()["value"]
    numbers = [row["containerNumber"] for row in containers]
    return func.HttpResponse(",".join(numbers))
