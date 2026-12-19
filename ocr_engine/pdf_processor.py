"""
PDF Processing Pipeline for multi-page scientific documents.
Renders individual pages into high-resolution images, executes
scientific OCR on each page in sequence, and preserves document structure.
"""

from __future__ import annotations
import os
import subprocess
import tempfile
import logging
from typing import List, Tuple, Optional
from PIL import Image

logger = logging.getLogger(__name__)


class PDFProcessor:
    @staticmethod
    def is_pdf(file_path_or_bytes: bytes | str) -> bool:
        """Determines whether input is a PDF by header check or extension."""
        if isinstance(file_path_or_bytes, bytes):
            return file_path_or_bytes.startswith(b"%PDF-")
        if isinstance(file_path_or_bytes, str):
            if file_path_or_bytes.lower().endswith(".pdf"):
                return True
            if os.path.exists(file_path_or_bytes):
                with open(file_path_or_bytes, "rb") as f:
                    return f.read(5) == b"%PDF-"
        return False

    @staticmethod
    def render_pdf_to_images(pdf_source: bytes | str, dpi: int = 200, max_pages: Optional[int] = 10) -> List[Image.Image]:
        """
        Renders pages of a PDF into PIL Images in sequence using pdftoppm.
        """
        temp_dir = tempfile.mkdtemp(prefix="pdf_render_")
        pdf_path = os.path.join(temp_dir, "input.pdf")

        try:
            if isinstance(pdf_source, bytes):
                with open(pdf_path, "wb") as f:
                    f.write(pdf_source)
            else:
                pdf_path = pdf_source

            out_prefix = os.path.join(temp_dir, "page")
            cmd = ["pdftoppm", "-png", "-r", str(dpi)]
            if max_pages and max_pages > 0:
                cmd.extend(["-f", "1", "-l", str(max_pages)])
            cmd.extend([pdf_path, out_prefix])
            subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)

            # Find generated PNG images sorted by page number
            rendered_files = sorted(
                [
                    os.path.join(temp_dir, f)
                    for f in os.listdir(temp_dir)
                    if f.startswith("page-") and f.endswith(".png")
                ],
                key=lambda p: int(p.split("-")[-1].split(".")[0])
            )

            images: List[Image.Image] = []
            for img_file in rendered_files:
                img = Image.open(img_file).copy()
                images.append(img)

            return images
        except Exception as e:
            logger.error(f"Error rendering PDF with pdftoppm: {e}")
            raise RuntimeError(f"Failed to render PDF: {e}")
        finally:
            # Clean up temp files if created
            if isinstance(pdf_source, bytes) and os.path.exists(pdf_path):
                try:
                    import shutil
                    shutil.rmtree(temp_dir, ignore_errors=True)
                except Exception:
                    pass
