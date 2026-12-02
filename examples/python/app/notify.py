import json

from azure.storage.queue import QueueClient

from .config import EVENTS_QUEUE, STORAGE


def announce(code: str, status: str) -> None:
    queue = QueueClient.from_connection_string(STORAGE, EVENTS_QUEUE)
    queue.send_message(json.dumps({"code": code, "status": status}))
