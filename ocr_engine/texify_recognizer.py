"""
Local open-source Texify (vikp/texify) Math OCR Recognizer.
Uses HuggingFace VisionEncoderDecoderModel (Donut-Swin + mBART) with ZERO paid APIs
and ZERO extra dependencies beyond torch + transformers.

Handles:
- Single equations (fractions, roots, integrals, sums, limits, matrices, Greek letters)
- Multi-line formula sheets & bullet lists
- Mixed text + math (e.g. "for |x| < 1")
- Screenshots and printed mathematical content
"""

from __future__ import annotations

import logging
import re
import threading
from typing import Optional, Tuple, Union

import numpy as np
import torch
from PIL import Image, ImageOps
from transformers import AutoTokenizer, VisionEncoderDecoderModel

logger = logging.getLogger(__name__)

TEXIFY_MODEL_ID = "vikp/texify"
TEXIFY_MAX_SIZE: Tuple[int, int] = (420, 420)
_IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
_IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)


def normalize_texify_latex(text: str) -> str:
    """Normalizes Texify output for clean KaTeX compatibility."""
    if not text:
        return ""
    out = text.strip()
    # KaTeX does not natively define \mbox, \hbox, \cosec, \bm, etc.
    out = re.sub(r"\\(?:mbox|hbox)(?=\s*\{)", r"\\text", out)
    out = re.sub(r"\\bm(?=\s*\{)", r"\\boldsymbol", out)
    out = re.sub(r"\\cosec(?![a-zA-Z])", r"\\operatorname{cosec}", out)
    out = re.sub(r"\\cotan(?![a-zA-Z])", r"\\cot", out)
    out = re.sub(r"\\tg(?![a-zA-Z])", r"\\tan", out)
    out = re.sub(r"\\ctg(?![a-zA-Z])", r"\\cot", out)
    out = re.sub(r"\\arctg(?![a-zA-Z])", r"\\arctan", out)
    out = re.sub(r"\\arcctg(?![a-zA-Z])", r"\\operatorname{arccot}", out)
    # Remove redundant \! spacing glitches from Texify output
    out = re.sub(r"(\\!){2,}", "", out)
    # Collapse excessive blank lines while preserving line breaks
    out = re.sub(r"\n{3,}", "\n\n", out)
    return out.strip()


def prepare_image_for_texify(image: Image.Image, max_size: Tuple[int, int] = TEXIFY_MAX_SIZE) -> torch.Tensor:
    """
    Prepares a PIL image for vikp/texify:
    1. Auto-rotates EXIF
    2. Flattens alpha channel onto white background
    3. Auto-inverts dark mode / chalkboard screenshots to dark-on-white
    4. Tightly crops whitespace around ink with comfortable padding
    5. Proportionally resizes into max_size and centers on white canvas
    6. Normalizes with ImageNet mean/std
    """
    img = image.copy()
    try:
        img = ImageOps.exif_transpose(img)
    except Exception:
        pass

    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        bg = Image.new("RGB", rgba.size, (255, 255, 255))
        bg.paste(rgba, mask=rgba.split()[3])
        img = bg
    elif img.mode != "RGB":
        img = img.convert("RGB")

    # Auto-detect dark mode background and invert to dark ink on white background
    gray = np.asarray(img.convert("L"))
    if gray.size > 0 and float(np.median(gray)) < 128.0:
        img = ImageOps.invert(img)
        gray = 255 - gray

    # Crop outer uniform background with padding
    ink_mask = gray < 245
    ys, xs = np.where(ink_mask)
    if ys.size > 0 and xs.size > 0:
        pad = 12
        y1 = max(0, int(ys.min()) - pad)
        y2 = min(img.height, int(ys.max()) + pad + 1)
        x1 = max(0, int(xs.min()) - pad)
        x2 = min(img.width, int(xs.max()) + pad + 1)
        if x2 > x1 + 4 and y2 > y1 + 4:
            img = img.crop((x1, y1, x2, y2))

    # Resize to fit max_size preserving aspect ratio (with slight inner margin)
    inner_max = (max_size[0] - 16, max_size[1] - 16)
    img.thumbnail(inner_max, Image.Resampling.LANCZOS)

    canvas = Image.new("RGB", max_size, (255, 255, 255))
    offset_x = (max_size[0] - img.width) // 2
    offset_y = (max_size[1] - img.height) // 2
    canvas.paste(img, (offset_x, offset_y))

    arr = np.asarray(canvas, dtype=np.float32) / 255.0
    arr = (arr - _IMAGENET_MEAN) / _IMAGENET_STD
    return torch.from_numpy(arr).permute(2, 0, 1).unsqueeze(0)


class TexifyRecognizer:
    """Thread-safe lazy singleton wrapper for vikp/texify."""

    _instance: Optional["TexifyRecognizer"] = None
    _init_lock = threading.Lock()

    def __init__(self, model_id: str = TEXIFY_MODEL_ID, device: Optional[str] = None):
        self.model_id = model_id
        if device and device != "auto":
            self.device = device
        else:
            self.device = "cuda" if torch.cuda.is_available() else "cpu"
        self._model: Optional[VisionEncoderDecoderModel] = None
        self._tokenizer = None
        self._load_lock = threading.Lock()
        self._infer_lock = threading.Lock()

    @classmethod
    def get_shared_instance(cls, model_id: str = TEXIFY_MODEL_ID) -> "TexifyRecognizer":
        if cls._instance is None:
            with cls._init_lock:
                if cls._instance is None:
                    cls._instance = cls(model_id=model_id)
        return cls._instance

    def _ensure_loaded(self) -> None:
        if self._model is not None and self._tokenizer is not None:
            return
        with self._load_lock:
            if self._model is not None and self._tokenizer is not None:
                return
            logger.info(f"Loading local Texify model ({self.model_id}) on {self.device}...")
            try:
                tokenizer = AutoTokenizer.from_pretrained(self.model_id, local_files_only=True)
                model = VisionEncoderDecoderModel.from_pretrained(self.model_id, local_files_only=True)
            except Exception:
                tokenizer = AutoTokenizer.from_pretrained(self.model_id)
                model = VisionEncoderDecoderModel.from_pretrained(self.model_id)

            model = model.float().to(self.device)
            model.eval()
            self._tokenizer = tokenizer
            self._model = model
            logger.info(f"Texify model ({self.model_id}) loaded successfully.")

    def is_loaded(self) -> bool:
        return self._model is not None

    def recognize(self, image: Union[Image.Image, np.ndarray], max_new_tokens: int = 256) -> str:
        """Transcribes an equation or multi-line formula image to KaTeX-ready LaTeX/Markdown."""
        self._ensure_loaded()
        assert self._model is not None and self._tokenizer is not None

        if isinstance(image, np.ndarray):
            if image.ndim == 2:
                pil_img = Image.fromarray(image).convert("RGB")
            else:
                # Assume BGR from OpenCV
                pil_img = Image.fromarray(image[:, :, ::-1]).convert("RGB")
        else:
            pil_img = image

        pixel_values = prepare_image_for_texify(pil_img).to(self.device)
        with self._infer_lock, torch.no_grad():
            output_ids = self._model.generate(
                pixel_values=pixel_values,
                max_new_tokens=max_new_tokens,
                max_time=18.0,
                repetition_penalty=1.15,
            )
        decoded = self._tokenizer.batch_decode(output_ids, skip_special_tokens=True)[0]
        return normalize_texify_latex(decoded)
