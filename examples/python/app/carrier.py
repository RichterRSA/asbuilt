from urllib.parse import urljoin

import requests

from .config import CARRIER_API

TIMEOUT = 10


def track(code: str) -> dict:
    response = requests.get(f"{CARRIER_API}/tracking/{code}", timeout=TIMEOUT)
    response.raise_for_status()
    return response.json()


def register(code: str, webhook: str) -> None:
    session = requests.Session()
    session.post(urljoin(CARRIER_API, "/subscriptions"), json={"code": code, "callback": webhook}, timeout=TIMEOUT)
