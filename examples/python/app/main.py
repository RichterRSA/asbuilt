from PIL import Image

from app import carrier
from app.notify import announce
from app.store import ParcelStore


def refresh(code: str) -> None:
    store = ParcelStore()
    status = carrier.track(code)["status"]
    store.save(code, status)
    announce(code, status)


def label(path: str) -> Image.Image:
    return Image.open(path)
