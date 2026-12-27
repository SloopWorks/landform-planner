"""Private field batches can contribute photos, never a pose or a location."""

import io
import unittest
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

from PIL import Image

from app import create_app
from field_batch import FIELD_MARKER, MARKER_BYTES, archive_frames


def archive(names=None, marker=MARKER_BYTES, mode=ZIP_STORED, codec="JPEG", stride=30):
    data = io.BytesIO()
    with ZipFile(data, "w", compression=mode) as pack:
        pack.writestr(FIELD_MARKER, marker)
        for i, name in enumerate(names or [f"views/{n:03d}.jpg" for n in range(1, 6)]):
            encoded = io.BytesIO()
            photo = Image.new("RGB", (320, 240), (i * stride % 255, 32, 80))
            photo.save(encoded, format=codec)
            pack.writestr(name, encoded.getvalue())
    data.seek(0)
    return data


class FieldBatch(unittest.TestCase):
    def test_original_batch_reaches_the_same_local_editor(self):
        origin = "http://127.0.0.1:8846"
        with create_app().test_client() as client:
            headers = {"Origin": origin, "X-Landform": "capture"}

            def upload(payload):
                return client.post(
                    "/prepare",
                    base_url=origin,
                    headers=headers,
                    data={"media": (payload, "landform-field.zip")},
                )

            self.assertEqual(upload(archive(stride=0)).status_code, 422)
            response = upload(archive())
            self.assertEqual(response.status_code, 200)
            batch = response.get_json()
            self.assertEqual([f["fieldPhoto"] for f in batch["frames"]], list(range(1, 6)))
            for frame in batch["frames"]:
                self.assertEqual(set(frame), {"name", "source", "size", "tag", "fieldPhoto"})
                self.assertFalse(frame["tag"])
            self.assertIsNone(batch["spec"])
            self.assertEqual(
                client.post(
                    "/clear",
                    base_url=origin,
                    headers={**headers, "X-Job": batch["key"]},
                ).status_code,
                204,
            )

    def test_unexpected_file_or_format_is_rejected(self):
        for data in [
            archive(["../001.jpg"]),
            archive(["views/002.jpg"]),
            archive(["views/001.jpg", "metadata.json"]),
            archive([f"views/{i:03d}.jpg" for i in range(1, 50)]),
            archive(marker=b"Unexpected version"),
            archive(mode=ZIP_DEFLATED),
            archive(codec="PNG"),
            io.BytesIO(archive().read()[:-4]),
        ]:
            with self.assertRaisesRegex(ValueError, "Invalid field batch"):
                list(archive_frames(data, 48))
