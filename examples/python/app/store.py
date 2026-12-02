from azure.data.tables import TableServiceClient

from app.config import PARCEL_TABLE, STORAGE


class ParcelStore:
    def __init__(self, connection_string: str | None = None):
        self.connection_string = connection_string or STORAGE
        self._client = None

    @property
    def client(self):
        if self._client is None:
            service = TableServiceClient.from_connection_string(self.connection_string)
            self._client = service.create_table_if_not_exists(PARCEL_TABLE)
        return self._client

    def save(self, code: str, status: str) -> None:
        self.client.upsert_entity({"PartitionKey": "parcel", "RowKey": code, "status": status})

    def find(self, code: str) -> dict:
        return self.client.get_entity(partition_key="parcel", row_key=code)

    def forget(self, code: str) -> None:
        self.client.delete_entity(partition_key="parcel", row_key=code)
