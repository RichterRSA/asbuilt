import os

CARRIER_API = os.environ["CARRIER_API_URL"]
PARCEL_TABLE = os.environ.get("PARCEL_TABLE", "parcels")
EVENTS_QUEUE = os.getenv("EVENTS_QUEUE_NAME", "parcel-events")
STORAGE = os.environ.get("TRACKER_STORAGE", "")
