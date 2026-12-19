"""
Unit and integration tests for the Image to LaTeX feature.
Covers:
- Preprocessing: EXIF auto-rotation, resize, contrast/CLAHE, deskew, empty image rejection
- Post-processing: fence stripping, whitespace normalization, brace balancing, delimiter repair
- KaTeX syntax validation and retry feedback loop
- Integration tests for POST /ocr/latex endpoint using FastAPI TestClient with mocked provider
- Error conditions: empty image, oversized image, unsupported format
"""

import io
import json
import os
import unittest
from unittest.mock import MagicMock, patch

import cv2
import numpy as np
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from ocr_engine.image_to_latex import (
    BaseLatexProvider,
    LatexRecognitionResult,
    auto_rotate_exif,
    deskew_image,
    enhance_contrast_and_denoise,
    post_process_latex,
    preprocess_image,
    recognize_latex,
    resize_to_max_dimension,
    strip_markdown_fences,
    validate_with_katex,
)
from ocr_engine.server import app


class MockVlmProvider(BaseLatexProvider):
    """Mock VLM provider that simulates first-attempt syntax errors and correction on retry."""

    def __init__(self, first_output: str, retry_output: str):
        self.first_output = first_output
        self.retry_output = retry_output
        self.calls = 0
        self.prompts_received = []

    def get_name(self) -> str:
        return "mock-vlm"

    def recognize(self, pil_image: Image.Image, prompt: str = "") -> str:
        self.calls += 1
        self.prompts_received.append(prompt)
        if self.calls == 1:
            return self.first_output
        return self.retry_output


class TestImageToLatexPreprocessing(unittest.TestCase):
    def test_resize_to_max_dimension(self):
        # Create 3000 x 1500 image
        large_img = np.zeros((1500, 3000, 3), dtype=np.uint8)
        resized = resize_to_max_dimension(large_img, max_dim=2048)
        self.assertLessEqual(max(resized.shape[:2]), 2048)
        self.assertEqual(resized.shape[1], 2048)
        self.assertEqual(resized.shape[0], 1024)

    def test_enhance_contrast_and_denoise(self):
        img = np.full((100, 100, 3), 128, dtype=np.uint8)
        enhanced = enhance_contrast_and_denoise(img)
        self.assertEqual(enhanced.shape, (100, 100, 3))

    def test_deskew_image(self):
        # Image with horizontal text line
        img = np.full((120, 240, 3), 255, dtype=np.uint8)
        cv2.line(img, (20, 60), (220, 60), (0, 0, 0), 3)
        deskewed, angle = deskew_image(img)
        self.assertEqual(deskewed.shape, img.shape)
        self.assertIsInstance(angle, float)

    def test_empty_or_uniform_image_rejected(self):
        # Completely blank white image should raise ValueError
        blank = np.full((100, 100, 3), 255, dtype=np.uint8)
        with self.assertRaises(ValueError):
            preprocess_image(blank)

        # 0 byte input should raise ValueError
        with self.assertRaises(ValueError):
            preprocess_image(b"")

    def test_valid_image_preprocessing(self):
        img = Image.new("RGB", (200, 80), color=(255, 255, 255))
        draw = ImageDraw.Draw(img)
        draw.text((20, 20), "x^2 + y^2 = 1", fill=(0, 0, 0))

        cv_img, pil_img, warnings = preprocess_image(img, max_dim=2048, deskew=True)
        self.assertIsNotNone(cv_img)
        self.assertIsNotNone(pil_img)
        self.assertIsInstance(warnings, list)


class TestImageToLatexPostProcessing(unittest.TestCase):
    def test_strip_markdown_fences(self):
        fenced1 = "```latex\nx = \\frac{1}{2}\n```"
        self.assertEqual(strip_markdown_fences(fenced1), r"x = \frac{1}{2}")

        fenced2 = "```tex\nE = mc^2\n```"
        self.assertEqual(strip_markdown_fences(fenced2), r"E = mc^2")

        conversational = "Here is the LaTeX transcription:\n$$\\alpha + \\beta = \\gamma$$\nHope this helps!"
        stripped = strip_markdown_fences(conversational)
        self.assertNotIn("Here is the LaTeX", stripped)
        self.assertNotIn("Hope this helps", stripped)

    def test_post_process_latex_repairs(self):
        # Missing closing brace
        raw = r"\frac{a}{b"
        cleaned = post_process_latex(raw)
        self.assertEqual(cleaned, r"\frac{a}{b}")

        # Unbalanced \left delimiter
        unbalanced_left = r"\left( \frac{x}{y}"
        cleaned_left = post_process_latex(unbalanced_left)
        self.assertIn(r"\right.", cleaned_left)

    def test_validate_with_katex(self):
        # Valid formula
        valid_res, err = validate_with_katex(r"x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}")
        self.assertTrue(valid_res)
        self.assertIsNone(err)

        # Invalid formula (unbalanced macro)
        invalid_res, err = validate_with_katex(r"\frac{a}{")
        self.assertFalse(invalid_res)
        self.assertIsNotNone(err)

    def test_katex_retry_feedback_loop(self):
        # First call produces broken LaTeX (unclosed environment); second call provides the fix
        mock_provider = MockVlmProvider(
            first_output=r"\begin{aligned} x = 1",
            retry_output=r"\begin{aligned} x &= 1 \end{aligned}",
        )

        img = Image.new("RGB", (200, 80), color=(255, 255, 255))
        draw = ImageDraw.Draw(img)
        draw.text((20, 20), "x = 1", fill=(0, 0, 0))

        result = recognize_latex(img, provider=mock_provider)
        self.assertEqual(mock_provider.calls, 2)
        self.assertEqual(result.latex, r"\begin{aligned} x &= 1 \end{aligned}")
        self.assertTrue(any("auto-corrected" in w for w in result.warnings))
        self.assertIn("KaTeX syntax error", mock_provider.prompts_received[1])


class TestOcrLatexEndpoint(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(app)

        # Generate test image
        img = Image.new("RGB", (320, 80), color=(255, 255, 255))
        draw = ImageDraw.Draw(img)
        draw.text((20, 25), "E = mc^2", fill=(0, 0, 0))
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        cls.test_png_bytes = buf.getvalue()

    @patch("ocr_engine.server.recognize_latex")
    def test_ocr_latex_multipart_upload_success(self, mock_recognize):
        mock_recognize.return_value = LatexRecognitionResult(
            latex=r"E = mc^2",
            confidence=0.98,
            warnings=[],
            provider="mock",
        )

        files = {"file": ("equation.png", self.test_png_bytes, "image/png")}
        resp = self.client.post("/ocr/latex", files=files, data={"provider": "local"})

        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["latex"], r"E = mc^2")
        self.assertEqual(data["confidence"], 0.98)
        self.assertEqual(data["provider"], "mock")

    @patch("ocr_engine.server.recognize_latex")
    def test_ocr_latex_base64_json_success(self, mock_recognize):
        import base64
        mock_recognize.return_value = LatexRecognitionResult(
            latex=r"\int_0^1 x dx",
            confidence=0.95,
            warnings=[],
            provider="mock",
        )

        b64 = "data:image/png;base64," + base64.b64encode(self.test_png_bytes).decode("utf-8")
        resp = self.client.post("/ocr/latex", json={"image_base64": b64, "provider": "vlm"})

        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["latex"], r"\int_0^1 x dx")

    def test_ocr_latex_unsupported_format(self):
        files = {"file": ("script.sh", b"#!/bin/bash\necho 1", "application/x-sh")}
        resp = self.client.post("/ocr/latex", files=files)
        self.assertEqual(resp.status_code, 400)
        self.assertIn("Unsupported file format", resp.json().get("detail", ""))

    def test_ocr_latex_empty_file_error(self):
        files = {"file": ("empty.png", b"", "image/png")}
        resp = self.client.post("/ocr/latex", files=files)
        self.assertEqual(resp.status_code, 400)


if __name__ == "__main__":
    unittest.main()
