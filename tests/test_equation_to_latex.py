"""
Tests for equation_to_latex module using pix2tex (LaTeX-OCR).
Covers:
- Single image conversion from file path and PIL Image
- Preprocessing (RGB conversion, alpha handling, scaling, padding)
- Output wrap formatting (raw, inline, display, equation)
- Error handling (missing files, invalid formats, type validation)
- Batch image processing and fault tolerance
- Model singleton caching
"""

import os
import tempfile
import unittest
from pathlib import Path
from PIL import Image, ImageDraw

from equation_to_latex import (
    image_to_latex,
    batch_image_to_latex,
    preprocess_image,
    format_latex,
    get_ocr_model,
)


class TestEquationToLatex(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sample_path = Path(__file__).parent / "sample_equation.png"
        if not cls.sample_path.exists():
            img = Image.new("RGB", (280, 70), color=(255, 255, 255))
            draw = ImageDraw.Draw(img)
            draw.text((20, 20), "a^2 + b^2 = c^2", fill=(0, 0, 0))
            img.save(cls.sample_path)

    def test_singleton_model_caching(self):
        """Verifies model is loaded only once and cached as a singleton."""
        model_1 = get_ocr_model()
        model_2 = get_ocr_model()
        self.assertIs(model_1, model_2, "get_ocr_model() should return the same singleton instance")

    def test_image_to_latex_from_path(self):
        """Tests image_to_latex using a file path."""
        latex = image_to_latex(self.sample_path, wrap="raw")
        self.assertIsInstance(latex, str)
        self.assertGreater(len(latex), 0)

    def test_image_to_latex_from_pil_image(self):
        """Tests image_to_latex using an in-memory PIL Image."""
        img = Image.open(self.sample_path)
        latex = image_to_latex(img, wrap="raw")
        self.assertIsInstance(latex, str)
        self.assertGreater(len(latex), 0)

    def test_formatting_options(self):
        """Tests raw, inline, display, and equation wrap modes."""
        raw_eq = "x + y = z"

        self.assertEqual(format_latex(raw_eq, wrap="raw"), "x + y = z")
        self.assertEqual(format_latex(raw_eq, wrap=None), "x + y = z")
        self.assertEqual(format_latex(raw_eq, wrap="inline"), "$x + y = z$")
        self.assertEqual(format_latex(raw_eq, wrap="$"), "$x + y = z$")
        self.assertEqual(format_latex(raw_eq, wrap="display"), "\\[ x + y = z \\]")
        self.assertEqual(
            format_latex(raw_eq, wrap="equation"),
            "\\begin{equation}\nx + y = z\n\\end{equation}",
        )

        with self.assertRaises(ValueError):
            format_latex(raw_eq, wrap="unsupported_wrap_format")

    def test_image_to_latex_with_wraps(self):
        """Tests image_to_latex with inline and display wrapping."""
        inline_res = image_to_latex(self.sample_path, wrap="inline")
        self.assertTrue(inline_res.startswith("$") and inline_res.endswith("$"))

        display_res = image_to_latex(self.sample_path, wrap="display")
        self.assertTrue(display_res.startswith("\\[") and display_res.endswith("\\]"))

        equation_res = image_to_latex(self.sample_path, wrap="equation")
        self.assertTrue(
            equation_res.startswith("\\begin{equation}") and equation_res.endswith("\\end{equation}")
        )

    def test_preprocessing_rgba_and_alpha(self):
        """Tests that RGBA transparency is flattened onto a white background."""
        rgba = Image.new("RGBA", (150, 50), color=(0, 0, 0, 0))
        draw = ImageDraw.Draw(rgba)
        draw.text((10, 10), "x = 1", fill=(0, 0, 0, 255))

        preprocessed = preprocess_image(rgba)
        self.assertEqual(preprocessed.mode, "RGB")
        # Corner background pixel should be white (255, 255, 255)
        bg_pixel = preprocessed.getpixel((0, 0))
        self.assertEqual(bg_pixel, (255, 255, 255))

    def test_preprocessing_small_image_upscaling(self):
        """Tests that very small images are upscaled for better OCR stroke clarity."""
        small = Image.new("RGB", (60, 20), color=(255, 255, 255))
        preprocessed = preprocess_image(small, pad=0, min_height=50)
        self.assertGreaterEqual(preprocessed.height, 50)

    def test_error_handling_missing_file(self):
        """Tests that a non-existent file raises FileNotFoundError."""
        with self.assertRaises(FileNotFoundError):
            image_to_latex("/non/existent/path/equation_xyz.png")

    def test_error_handling_unsupported_format(self):
        """Tests that a non-image file raises ValueError."""
        with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as f:
            f.write("This is not an image file.")
            temp_path = f.name

        try:
            with self.assertRaises(ValueError):
                image_to_latex(temp_path)
        finally:
            if os.path.exists(temp_path):
                os.remove(temp_path)

    def test_error_handling_invalid_input_type(self):
        """Tests that an unsupported input type raises TypeError."""
        with self.assertRaises(TypeError):
            image_to_latex(12345)  # type: ignore

    def test_batch_image_to_latex(self):
        """Tests batch conversion with mixed valid and invalid paths."""
        with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as f:
            f.write("corrupt")
            bad_file = f.name

        try:
            paths = [
                str(self.sample_path),
                "/non/existent/equation_fake.png",
                bad_file,
            ]
            results = batch_image_to_latex(paths, wrap="inline")

            self.assertEqual(len(results), 3)

            # 1. Valid image
            self.assertEqual(results[0]["file"], str(self.sample_path))
            self.assertIsNotNone(results[0]["latex"])
            self.assertIsNone(results[0]["error"])
            self.assertTrue(results[0]["latex"].startswith("$"))

            # 2. Missing image
            self.assertEqual(results[1]["file"], "/non/existent/equation_fake.png")
            self.assertIsNone(results[1]["latex"])
            self.assertIsNotNone(results[1]["error"])
            self.assertIn("does not exist", results[1]["error"])

            # 3. Bad file format
            self.assertEqual(results[2]["file"], bad_file)
            self.assertIsNone(results[2]["latex"])
            self.assertIsNotNone(results[2]["error"])
            self.assertIn("Unsupported or unrecognized", results[2]["error"])
        finally:
            if os.path.exists(bad_file):
                os.remove(bad_file)


if __name__ == "__main__":
    unittest.main()
