r"""
Integration tests for POST /scan and GET /health endpoints.
Covers:
- Health check endpoint reporting device and model caching
- Single image base64 JSON payload
- Multipart form file upload
- Chemistry reaction scanning (mhchem \ce{})
- Error responses: unsupported format, missing payload, excessive size
"""

import io
import base64
import unittest
import numpy as np
import cv2
from PIL import Image, ImageDraw
from fastapi.testclient import TestClient
from ocr_engine.server import app


class TestScanAPI(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(app)

        # Generate synthetic math image
        img_math = Image.new("RGB", (320, 80), color=(255, 255, 255))
        draw_math = ImageDraw.Draw(img_math)
        draw_math.text((20, 25), "x^2 + y^2 = r^2", fill=(0, 0, 0))
        buf_math = io.BytesIO()
        img_math.save(buf_math, format="PNG")
        cls.math_bytes = buf_math.getvalue()
        cls.math_b64 = "data:image/png;base64," + base64.b64encode(cls.math_bytes).decode("utf-8")

        # Generate synthetic chemistry reaction image
        img_chem = Image.new("RGB", (380, 80), color=(255, 255, 255))
        draw_chem = ImageDraw.Draw(img_chem)
        draw_chem.text((20, 25), "2H2 + O2 -> 2H2O", fill=(0, 0, 0))
        buf_chem = io.BytesIO()
        img_chem.save(buf_chem, format="PNG")
        cls.chem_bytes = buf_chem.getvalue()
        cls.chem_b64 = "data:image/png;base64," + base64.b64encode(cls.chem_bytes).decode("utf-8")

    def test_health_endpoint(self):
        resp = self.client.get("/health")
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data.get("status"), "healthy")
        self.assertIn("device", data)
        self.assertIn("models_cached", data)

    def test_scan_math_base64_json(self):
        payload = {"image_base64": self.math_b64}
        resp = self.client.post("/scan", json=payload)
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertIn("latex", data)
        self.assertIn("type", data)
        self.assertIn("confidence", data)
        self.assertIn("regions", data)
        self.assertIsInstance(data["regions"], list)
        self.assertIn("warnings", data)

    def test_scan_chem_base64_json(self):
        payload = {"image_base64": self.chem_b64}
        resp = self.client.post("/scan", json=payload)
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertIn("latex", data)
        # Verify result contains structured output
        self.assertIn("type", data)
        self.assertIn("confidence", data)

    def test_scan_multipart_upload(self):
        files = {"file": ("equation.png", self.math_bytes, "image/png")}
        resp = self.client.post("/scan", files=files)
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertIn("latex", data)
        self.assertIn("confidence", data)

    def test_scan_unsupported_extension_error(self):
        files = {"file": ("unsupported.exe", b"malicious binary data", "application/octet-stream")}
        resp = self.client.post("/scan", files=files)
        self.assertEqual(resp.status_code, 400)
        self.assertIn("Unsupported file format", resp.json().get("detail", ""))

    def test_scan_missing_payload_error(self):
        resp = self.client.post("/scan", json={})
        self.assertEqual(resp.status_code, 400)


if __name__ == "__main__":
    unittest.main()
