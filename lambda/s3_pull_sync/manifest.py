import json
import os
import tempfile


class JsonlManifest:
    """Buffers JSONL records in /tmp and uploads them with managed multipart upload."""

    def __init__(self, s3, bucket: str, key: str):
        self._s3 = s3
        self._bucket = bucket
        self._key = key
        self._file = tempfile.NamedTemporaryFile("w", suffix=".jsonl", delete=False, encoding="utf-8")
        self.count = 0

    def write(self, record: dict) -> None:
        self._file.write(json.dumps(record, ensure_ascii=False) + "\n")
        self.count += 1

    def upload(self) -> None:
        self._file.close()
        try:
            self._s3.upload_file(self._file.name, self._bucket, self._key)
        finally:
            os.unlink(self._file.name)
