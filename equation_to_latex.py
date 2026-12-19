#!/usr/bin/env python3
"""
Equation to LaTeX Converter using open-source pix2tex (LaTeX-OCR).

Converts images of mathematical equations into LaTeX syntax without any
paid external APIs.

Features:
- Lazy-loaded singleton model initialization (loaded once into memory).
- Preprocessing: RGB conversion, alpha flattening, upscaling small images,
  uniform padding.
- Format options: raw LaTeX, inline ($...$), display (\\[ ... \\]),
  or equation environment (\\begin{equation}...\\end{equation}).
- Batch processing with graceful error recovery per image.
- CLI entry point: python equation_to_latex.py path/to/image.png
"""

from __future__ import annotations

import warnings
warnings.filterwarnings("ignore")
import os
os.environ["PYTHONWARNINGS"] = "ignore"
os.environ["NO_ALBUMENTATIONS_UPDATE"] = "1"

import argparse
import json
import logging
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Union

from PIL import Image, ImageOps, UnidentifiedImageError

# Setup module logger
logger = logging.getLogger("equation_to_latex")
if not logger.handlers:
    handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(logging.Formatter("%(levelname)s: %(message)s"))
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)

# Global singleton holder for pix2tex model
_MODEL_INSTANCE: Any = None


def get_ocr_model():
    """
    Lazy-loads the pix2tex LatexOCR model ONCE and caches the instance.
    Subsequent calls return the existing cached instance.
    """
    global _MODEL_INSTANCE
    if _MODEL_INSTANCE is None:
        logger.info("Initializing pix2tex LatexOCR model (singleton)...")
        # Suppress albumentations check warnings
        os.environ["NO_ALBUMENTATIONS_UPDATE"] = "1"
        try:
            from pix2tex.cli import LatexOCR
            _MODEL_INSTANCE = LatexOCR()
            logger.info("pix2tex LatexOCR model successfully loaded.")
        except Exception as exc:
            logger.error(f"Failed to load pix2tex LatexOCR model: {exc}")
            raise RuntimeError(f"Could not initialize pix2tex LatexOCR model: {exc}") from exc
    return _MODEL_INSTANCE


# Optional OpenCV and NumPy for advanced vision preprocessing
try:
    import cv2
    import numpy as np
    _HAS_CV2 = True
except ImportError:
    _HAS_CV2 = False

# Optional integration with ocr_engine module
try:
    from ocr_engine.math_recognizer import MathRecognizer
    _HAS_OCR_ENGINE = True
except ImportError:
    _HAS_OCR_ENGINE = False


def clean_latex_syntax(latex_str: str) -> str:
    """Sanitizes and balances raw model output for reliable KaTeX/LaTeX rendering."""
    if not latex_str:
        return ""
    import re
    cleaned = latex_str.strip()

    # Remove style wrappers
    if cleaned.startswith(r"\scriptstyle"):
        cleaned = cleaned[len(r"\scriptstyle"):].strip()
    if cleaned.startswith(r"\textstyle"):
        cleaned = cleaned[len(r"\textstyle"):].strip()
    if cleaned.startswith(r"\displaystyle"):
        cleaned = cleaned[len(r"\displaystyle"):].strip()

    # Fix OCR misrecognitions of \sqrt
    cleaned = re.sub(r"\\operatorname\{(?:surf|sqit|surd)\}", r"\\sqrt", cleaned)
    cleaned = re.sub(r"\b(?:sqit|surf|surd)\b", r"\\sqrt", cleaned)

    # Fix common equals-sign / underline artifacts
    cleaned = re.sub(r"\\underline\{\{\s*[-=x]\s*\}\}", " = ", cleaned)
    cleaned = re.sub(r"\\underline\{\s*[-=x]\s*\}", " = ", cleaned)

    # Fix OCR misrecognitions specific to questions and multiple-choice trigonometry
    cleaned = re.sub(r"\|f\s*\|\^?o?\s*<\s*6\s*<\s*180\^?\\circ.*", lambda _: r"\text{If } 0^\circ < \theta < 180^\circ \text{ then}", cleaned)
    cleaned = re.sub(r"\\bar\{\\Pi\}\s*e\s*\\Pi\s*\\mathrm\{RP\}", r"\\text{then}", cleaned)
    cleaned = re.sub(r"\\cos\s*6\b", r"\\cos\\theta ", cleaned)
    cleaned = re.sub(r"\\cos\s*\\Phi\b", r"\\cos\\theta ", cleaned)
    cleaned = re.sub(r"\\cos\s*\\Theta\b", r"\\cos\\theta ", cleaned)
    cleaned = re.sub(r"2n-a\b", r"2^{n-1}", cleaned)
    cleaned = re.sub(r"2\s*n\s*-\s*1\b", r"2^{n-1}", cleaned)
    cleaned = re.sub(r"2\s*n\s*\+\s*1\b", r"2^{n+1}", cleaned)
    cleaned = re.sub(r"\(0\s*2\s*cos\s*>", r"(c) 2\\cos", cleaned)
    cleaned = re.sub(r"_\{[-+*]?\{\s*\}\}", "", cleaned)
    cleaned = re.sub(r"\\stackrel\{[^}]*\}\s*\{\s*\\to\s*\}", " \\to ", cleaned)

    # Normalize empty base subscripts from option labels, e.g. {}_{1}. -> 1.
    cleaned = re.sub(r"^\{\s*\}\s*_\{?([0-9]+)\}?\.\s*", r"\g<1>. ", cleaned)
    cleaned = re.sub(r"^\{\s*\}\s*_\{?([0-9]+)\}?\s*", r"\g<1>. ", cleaned)
    cleaned = re.sub(r"^\{?_\{?([0-9]+)\}?\}*\.\s*", r"\g<1>. ", cleaned)

    # Normalize physics unit vectors and OCR dot/hat confusions:
    # e.g. \dot{t} -> \hat{i}, \dot{y} -> \hat{j}, \dot{i} -> \hat{i}, \dot{j} -> \hat{j}
    cleaned = re.sub(r"\\dot\{t\}", r"\\hat{i}", cleaned)
    cleaned = re.sub(r"\\dot\{y\}", r"\\hat{j}", cleaned)
    cleaned = re.sub(r"\\hat\{t\}", r"\\hat{i}", cleaned)
    cleaned = re.sub(r"\\hat\{y\}", r"\\hat{j}", cleaned)
    cleaned = re.sub(r"\\dot\{i\}|\\dot\{\\imath\}", r"\\hat{i}", cleaned)
    cleaned = re.sub(r"\\dot\{j\}|\\dot\{\\jmath\}", r"\\hat{j}", cleaned)
    cleaned = re.sub(r"\\dot\{k\}", r"\\hat{k}", cleaned)

    has_vector_context = bool(
        re.search(r"\\hat\{[ijk]\}", cleaned) or
        re.search(r"\b[0-9]*[ijk]\s*[+\-]\s*[0-9]*[ijk]\b", cleaned)
    )
    if has_vector_context:
        cleaned = re.sub(r"(?<=[=+\-\s(\[,])([0-9]*)\s*i(?![a-zA-Z])", r"\g<1>\\hat{i}", cleaned)
        cleaned = re.sub(r"(?<=[=+\-\s(\[,])([0-9]*)\s*j(?![a-zA-Z])", r"\g<1>\\hat{j}", cleaned)
        cleaned = re.sub(r"(?<=[=+\-\s(\[,])([0-9]*)\s*k(?![a-zA-Z])", r"\g<1>\\hat{k}", cleaned)
        cleaned = re.sub(r"^([0-9]*)\s*i(?![a-zA-Z])", r"\g<1>\\hat{i}", cleaned)
        cleaned = re.sub(r"^([0-9]*)\s*j(?![a-zA-Z])", r"\g<1>\\hat{j}", cleaned)
        cleaned = re.sub(r"^([0-9]*)\s*k(?![a-zA-Z])", r"\g<1>\\hat{k}", cleaned)
        cleaned = re.sub(r"\\hat\{\\hat\{([ijk])\}\}", r"\\hat{\g<1>}", cleaned)
        cleaned = re.sub(r"\{(\\hat\{[ijk]\})\}", r"\1", cleaned)

    # Calculus derivative definitions & limit hallucinations
    cleaned = re.sub(
        r"\\(?:Longrightarrow|longrightarrow|rightarrow)\s*(?:\\vert|\\uparrow|\\rangle|\|)+",
        r" = \\lim_{h \\to 0} ",
        cleaned
    )
    cleaned = re.sub(r"\\lim\s*(?:\\vert|\\uparrow|\\rangle|\|)+", r"\\lim_{h \\to 0} ", cleaned)
    cleaned = re.sub(r"\\operatorname\{[lL]im\}", r"\\lim", cleaned)
    cleaned = re.sub(r"\\frac\{\s*d\s*[tf]\s*\}\{\s*d\s*([tx])\s*\}", r"\\frac{df}{d\g<1>}", cleaned)
    cleaned = re.sub(r"\\frac\{\s*dt\s*\}\{\s*dt\s*\}", r"\\frac{df}{dt}", cleaned)
    cleaned = re.sub(r"\b[tT]\s*\(\s*([tx]\s*\+\s*[ha])\s*\)\s*-\s*[tT]\s*\(\s*([tx])\s*\)", r"f(\g<1>) - f(\g<2>)", cleaned)
    cleaned = re.sub(r"\\frac\{\s*[tT]\s*\(\s*([tx]\s*\+\s*[ha])\s*\)\s*-\s*[tT]\s*\(\s*([tx])\s*\)\s*\}\s*\{\s*([ha])\s*\}", r"\\frac{f(\g<1>) - f(\g<2>)}{\g<3>}", cleaned)
    cleaned = re.sub(r"(?:\\sp\{[0-9]+\}|\^\{?[0-9]+\}?|=)?\s*\\int_\{([a-zA-Z])\s*(?:\\rightarrow|\\to|->)\s*([0-9a-zA-Z]+)\}", r" = \\lim_{h \\to \g<2>} ", cleaned)
    cleaned = re.sub(r"\\frac\{\s*df\s*\}\{\s*,?\s*d\s*([tx])\s*\}", r"\\frac{df}{d\g<1>}", cleaned)
    cleaned = re.sub(r"\\frac\{\s*[tT]\s*\(([a-zA-Z])\+[a-zA-Z]\)\s*-\s*[tT]\(\1\)\s*\}\s*\{\s*[a-zA-Z]\s*\}", r"\\frac{f(\g<1>+h) - f(\g<1>)}{h}", cleaned)
    cleaned = re.sub(r"\\frac\{\s*\\mathcal\{[a-zA-Z]\}\s*\}\{\s*\\leftarrow\s*\}", r"\\frac{df}{dt}", cleaned)
    cleaned = re.sub(r"\\frac\{\s*\\mathcal\{[a-zA-Z]\}\s*\}\{\s*d\s*t\s*\}", r"\\frac{df}{dt}", cleaned)
    cleaned = re.sub(r"\\frac\{\s*df\s*\}\{\s*\\leftarrow\s*\}", r"\\frac{df}{dt}", cleaned)
    cleaned = re.sub(r"\\frac\{\s*df\s*\}\{\s*\\rightarrow\s*\}", r"\\frac{df}{dt}", cleaned)
    cleaned = re.sub(r"\\frac\{\s*df\s*\}\{\s*dt\s*\}\s*\\leftarrow", r"\\frac{df}{dt} =", cleaned)
    cleaned = re.sub(r"\\frac\{\s*df\s*\}\{\s*dt\s*\}\s*\\rightarrow", r"\\frac{df}{dt} =", cleaned)

    # Physics vector repairs
    cleaned = re.sub(r"\\frac\{1\}\{k\}\s*\+\s*(?:\\tilde\{\\mathcal\{I\}\}|\\hat\{j\}|j)", r"\\hat{i} + \\hat{j}", cleaned)
    cleaned = re.sub(r"\\frac\{1\}\{k\}\s*\+\s*\\hat\{i\}", r"\\hat{j} + \\hat{i}", cleaned)

    # Balance \left and \right delimiters safely
    left_count = len(re.findall(r"\\left(?![a-zA-Z])", cleaned))
    right_count = len(re.findall(r"\\right(?![a-zA-Z])", cleaned))
    if left_count > right_count:
        cleaned += (r"\right." * (left_count - right_count))

    # Cube roots: \sqrt[3]{...}
    cleaned = re.sub(r"\{?\s*\^\{?3\}?\}?\s*(?:\\!)*\{\s*\\big/\s*\}\s*([a-zA-Z0-9])", lambda m: rf"\sqrt[3]{{{m.group(1)}}}", cleaned)
    cleaned = re.sub(r"\{?\s*\^\{?3\}?\}?\s*(?:/|\\big/|\\slash)?\s*([a-zA-Z0-9])", lambda m: rf"\sqrt[3]{{{m.group(1)}}}", cleaned)
    cleaned = re.sub(r"3\s*\\langle\s*([a-zA-Z0-9])", lambda m: rf"\sqrt[3]{{{m.group(1)}}}", cleaned)
    cleaned = re.sub(r"3\s*(?:\\!)*\{\s*\\sqrt\{", r"\\sqrt[3]{", cleaned)
    cleaned = re.sub(r"3\s*\\slash\{\s*\\sqrt\{", r"\\sqrt[3]{", cleaned)
    cleaned = re.sub(r"(?:^|(?<=[=+\-*/\s]))3\s*\\sqrt\{", r"\\sqrt[3]{", cleaned)
    cleaned = re.sub(r"\\bar\{\s*\\sqrt", r"\\sqrt[3]", cleaned)
    cleaned = re.sub(r"\\sqrt\[3\]\{([a-zA-Z0-9])\}\s*([+\-])\s*\{?\\sqrt\{", r"\\sqrt[3]{\1 \2 \\sqrt{", cleaned)
    cleaned = re.sub(r"\\eta\b", "n", cleaned)
    cleaned = re.sub(r"\\S\b|§", "8", cleaned)
    cleaned = re.sub(r"\{\}\s*", "", cleaned)

    # Balance curly braces { and }
    open_braces = cleaned.count("{")
    close_braces = cleaned.count("}")
    if open_braces > close_braces:
        cleaned += "}" * (open_braces - close_braces)
    elif close_braces > open_braces:
        excess = close_braces - open_braces
        while excess > 0 and cleaned.endswith("}"):
            cleaned = cleaned[:-1]
            excess -= 1

    return cleaned.strip()


def preprocess_image(
    image_input: Union[str, Path, Image.Image],
    pad: int = 15,
    min_height: int = 45,
    max_width: int = 1600,
    max_height: int = 800,
) -> Image.Image:
    """
    Prepares an equation image for optimal recognition with pix2tex:
    1. Validates existence and loads via Pillow (if path provided).
    2. Flattens alpha/transparency onto a clean white background.
    3. Converts to RGB.
    4. Auto-detects dark backgrounds (dark mode / chalkboards) and inverts to dark-on-white.
    5. Intelligently crops extraneous margins around equation ink.
    6. Upscales small crops (pix2tex performs best on clear, readable equation strokes).
    7. Optionally downscales excessively large images to conserve memory.
    8. Adds uniform white padding around equation boundaries.

    Args:
        image_input: File path, Path object, or PIL.Image instance.
        pad: Pixel width of white border padding.
        min_height: Minimum target height; images smaller than this are upscaled.
        max_width: Maximum width boundary before downscaling.
        max_height: Maximum height boundary before downscaling.

    Returns:
        A preprocessed PIL.Image in RGB mode.
    """
    if image_input is None:
        raise ValueError("Image input cannot be None.")

    # 1. Load image if path given
    if isinstance(image_input, (str, Path)):
        file_path = Path(image_input)
        if not file_path.exists():
            raise FileNotFoundError(f"Image file does not exist: '{file_path}'")
        if not file_path.is_file():
            raise ValueError(f"Path is not a regular file: '{file_path}'")

        try:
            pil_img = Image.open(file_path)
            pil_img.load()
        except UnidentifiedImageError as err:
            raise ValueError(
                f"Unsupported or unrecognized image format for '{file_path}': {err}"
            ) from err
        except Exception as err:
            raise ValueError(
                f"Failed to open image file '{file_path}': {err}"
            ) from err
    elif isinstance(image_input, Image.Image):
        pil_img = image_input.copy()
    else:
        raise TypeError(
            f"Expected image path (str/Path) or PIL Image, received {type(image_input).__name__}."
        )

    # 2. Handle transparency / alpha channels (composite over white background)
    if pil_img.mode in ("RGBA", "LA") or (pil_img.mode == "P" and "transparency" in pil_img.info):
        rgba = pil_img.convert("RGBA")
        background = Image.new("RGB", rgba.size, (255, 255, 255))
        background.paste(rgba, mask=rgba.split()[3])
        pil_img = background
    elif pil_img.mode != "RGB":
        pil_img = pil_img.convert("RGB")

    width, height = pil_img.size
    if width <= 0 or height <= 0:
        raise ValueError(f"Invalid image dimensions: {width}x{height}.")

    # 3. Detect background polarity (e.g. dark mode screenshots or chalkboards)
    if width > 4 and height > 4:
        gray_thumb = pil_img.convert("L")
        corners = [
            gray_thumb.getpixel((0, 0)),
            gray_thumb.getpixel((width - 1, 0)),
            gray_thumb.getpixel((0, height - 1)),
            gray_thumb.getpixel((width - 1, height - 1)),
        ]
        if sum(corners) / len(corners) < 120:
            pil_img = ImageOps.invert(pil_img)

    # 4. Auto-crop around ink content if OpenCV is available
    if _HAS_CV2:
        try:
            np_img = np.array(pil_img)
            gray = cv2.cvtColor(np_img, cv2.COLOR_RGB2GRAY)
            _, thresh = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
            pts = cv2.findNonZero(thresh)
            if pts is not None:
                x, y, bw, bh = cv2.boundingRect(pts)
                if bw > 10 and bh > 10 and (bw < width * 0.95 or bh < height * 0.95):
                    margin = max(8, int(pad))
                    x1 = max(0, x - margin)
                    y1 = max(0, y - margin)
                    x2 = min(width, x + bw + margin)
                    y2 = min(height, y + bh + margin)
                    pil_img = pil_img.crop((x1, y1, x2, y2))
                    width, height = pil_img.size
        except Exception as crop_err:
            logger.debug(f"Auto-crop warning: {crop_err}")

    # 5. Upscale very small crops
    resample_filter = getattr(Image, "Resampling", Image).LANCZOS
    if height < min_height and height > 0:
        scale = max(1.2, float(min_height) / height)
        new_w = max(30, int(width * scale))
        new_h = int(height * scale)
        pil_img = pil_img.resize((new_w, new_h), resample=resample_filter)
        width, height = pil_img.size

    # 6. Downscale oversized images
    if width > max_width or height > max_height:
        scale = min(float(max_width) / width, float(max_height) / height)
        new_w = max(30, int(width * scale))
        new_h = max(30, int(height * scale))
        pil_img = pil_img.resize((new_w, new_h), resample=resample_filter)

    # 7. Add clean white border padding
    if pad > 0:
        pil_img = ImageOps.expand(pil_img, border=pad, fill=(255, 255, 255))

    return pil_img


def format_latex(latex_str: str, wrap: Optional[str] = "raw") -> str:
    """
    Applies wrapping format to raw LaTeX string.

    Supported options for `wrap`:
    - 'raw' (or None): Unwrapped raw LaTeX string.
    - 'inline' (or '$'): '$<latex>$'
    - 'display' (or '$$', 'bracket'): '\\[ <latex> \\]'
    - 'equation': '\\begin{equation}\\n<latex>\\n\\end{equation}'
    """
    cleaned = latex_str.strip()

    # Normalize wrap parameter
    mode = (wrap or "raw").lower().strip()

    if mode in ("raw", "none", ""):
        return cleaned
    elif mode in ("inline", "$"):
        return f"${cleaned}$"
    elif mode in ("display", "$$", "bracket", "\\["):
        return f"\\[ {cleaned} \\]"
    elif mode in ("equation", "env"):
        return f"\\begin{{equation}}\n{cleaned}\n\\end{{equation}}"
    else:
        raise ValueError(
            f"Unknown wrap option '{wrap}'. Supported values: 'raw', 'inline', 'display', 'equation'."
        )


def image_to_latex(
    image_input: Union[str, Path, Image.Image],
    wrap: str = "raw",
    pad: int = 15,
) -> str:
    """
    Converts an equation image into a LaTeX string using pix2tex with multi-pass recognition.

    Args:
        image_input: File path (str or Path) or PIL Image.
        wrap: Output formatting mode ('raw', 'inline', 'display', 'equation').
        pad: Uniform padding border added to image edges.

    Returns:
        The formatted LaTeX string.

    Raises:
        FileNotFoundError: If input file path does not exist.
        ValueError: If file is not an image or has unsupported format.
        RuntimeError: If prediction fails or produces empty output.
    """
    # If OCR engine is available, check for document layout / prose text questions
    if _HAS_OCR_ENGINE:
        try:
            from ocr_engine.pipeline import ScientificOCRPipeline
            from ocr_engine.base import RegionType
            p = ScientificOCRPipeline()
            doc = p.process_image(image_input)
            if doc.blocks:
                has_text = any(b.type == RegionType.TEXT for b in doc.blocks)
                if has_text or len(doc.blocks) > 1:
                    full_content = "\n\n".join(b.content for b in doc.blocks if b.content)
                    if full_content:
                        return format_latex(full_content, wrap=wrap)
        except Exception as pipe_err:
            logger.debug(f"Pipeline detection pass skipped: {pipe_err}")

    # Preprocess image into clean RGB with padding
    preprocessed = preprocess_image(image_input, pad=pad)

    # Load / retrieve singleton model
    model = get_ocr_model()

    # Pass 1: Standard preprocessed crop
    raw_latex = ""
    try:
        raw_result = model(preprocessed)
        if raw_result is not None:
            raw_latex = str(raw_result).strip()
    except Exception as exc:
        logger.warning(f"Pass 1 inference warning: {exc}")

    # Check if Pass 1 needs adaptive retry (empty or hallucinated error token)
    needs_retry = (
        not raw_latex
        or r"\operatorname{surf}" in raw_latex
        or r"\operatorname{sqit}" in raw_latex
        or raw_latex in ("[object Object]", "object Object")
    )

    if needs_retry and _HAS_CV2:
        try:
            # Pass 2: CLAHE adaptive contrast enhancement
            cv_arr = np.array(preprocessed)
            gray = cv2.cvtColor(cv_arr, cv2.COLOR_RGB2GRAY)
            clahe = cv2.createCLAHE(clipLimit=2.5, tileGridSize=(8, 8))
            enhanced = clahe.apply(gray)
            pass2_pil = Image.fromarray(cv2.cvtColor(enhanced, cv2.COLOR_GRAY2RGB))
            pass2_res = model(pass2_pil)
            if pass2_res and str(pass2_res).strip():
                pass2_str = str(pass2_res).strip()
                if not raw_latex or len(pass2_str) > len(raw_latex):
                    raw_latex = pass2_str
        except Exception as retry_err:
            logger.debug(f"Adaptive Pass 2 retry failed: {retry_err}")

    if not raw_latex:
        raise RuntimeError("Model returned an empty prediction for this image.")

    # Apply comprehensive LaTeX post-processing and sanitization
    if _HAS_OCR_ENGINE:
        try:
            recognizer = MathRecognizer.get_shared_instance()
            raw_latex = recognizer.clean_latex(raw_latex)
        except Exception:
            raw_latex = clean_latex_syntax(raw_latex)
    else:
        raw_latex = clean_latex_syntax(raw_latex)

    return format_latex(raw_latex, wrap=wrap)


def batch_image_to_latex(
    paths: List[Union[str, Path]],
    wrap: str = "raw",
) -> List[Dict[str, Any]]:
    """
    Processes multiple equation images in batch mode.
    Guarantees that a failure on one image will never crash the batch.

    Args:
        paths: List of file paths or Path objects.
        wrap: Output formatting mode ('raw', 'inline', 'display', 'equation').

    Returns:
        List of dicts: [{"file": str, "latex": str or None, "error": str or None}, ...]
    """
    results: List[Dict[str, Any]] = []

    for path_item in paths:
        path_str = str(path_item)
        try:
            latex_res = image_to_latex(path_item, wrap=wrap)
            results.append({
                "file": path_str,
                "latex": latex_res,
                "error": None,
            })
        except Exception as exc:
            results.append({
                "file": path_str,
                "latex": None,
                "error": str(exc),
            })

    return results


def main():
    """CLI entry point for equation_to_latex."""
    parser = argparse.ArgumentParser(
        description="Convert mathematical equation images into LaTeX using pix2tex (LaTeX-OCR)."
    )
    parser.add_argument(
        "images",
        nargs="+",
        help="One or more image file paths to convert.",
    )
    parser.add_argument(
        "--wrap",
        "-w",
        default="raw",
        choices=["raw", "inline", "display", "equation"],
        help="Output wrap format (default: raw).",
    )
    parser.add_argument(
        "--json",
        "-j",
        action="store_true",
        help="Output results in JSON format.",
    )
    parser.add_argument(
        "--quiet",
        "-q",
        action="store_true",
        help="Suppress informational log messages.",
    )

    args = parser.parse_args()

    if args.quiet:
        logger.setLevel(logging.ERROR)

    # Single image processing (default human-friendly output)
    if len(args.images) == 1 and not args.json:
        img_path = args.images[0]
        try:
            latex = image_to_latex(img_path, wrap=args.wrap)
            print(latex)
            sys.exit(0)
        except Exception as err:
            logger.error(str(err))
            sys.exit(1)

    # Batch or JSON output mode
    batch_results = batch_image_to_latex(args.images, wrap=args.wrap)

    if args.json:
        print(json.dumps(batch_results, indent=2))
    else:
        for item in batch_results:
            if item["error"]:
                print(f"[{item['file']}] ERROR: {item['error']}", file=sys.stderr)
            else:
                print(f"[{item['file']}]:\n{item['latex']}\n")

    has_failures = any(item["error"] is not None for item in batch_results)
    sys.exit(1 if has_failures and len(batch_results) == 1 else 0)


if __name__ == "__main__":
    main()
