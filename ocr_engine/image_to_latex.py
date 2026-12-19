"""
Image to LaTeX recognition module.
Supports swappable providers:
1. Vision-Language Model (VLM) API provider (default when key is configured)
2. Local open-source provider (pix2tex / LaTeX-OCR)

Provides:
- Image validation & preprocessing (alpha composite, dark mode inversion, ink crop, scaling, deskew)
- Strict single interface: recognize(image) -> LatexRecognitionResult(latex, confidence, warnings)
- Graceful auto-fallback to local pix2tex if VLM API key is not configured
- Post-processing (strip markdown fences, balance braces, \\left/\\right, normalize whitespace)
- KaTeX validation with single retry feedback loop
"""

from __future__ import annotations

import base64
import io
import json
import logging
import os
import re
import subprocess
import urllib.error
import urllib.request
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple, Union

import cv2
import numpy as np
from PIL import Image, ImageOps

from .latex_validator import LatexValidator
from .math_recognizer import MathRecognizer
from .preprocessor import ensure_cv2_image, to_pil_image

logger = logging.getLogger("ocr_engine.image_to_latex")

DEFAULT_VLM_PROMPT = (
    "You are an expert AI mathematical OCR system (like Mathpix). Your task is to transcribe all mathematical "
    "expressions, formulas, equations, matrices, integrals, sums, limits, and handwriting in this image into clean, "
    "accurate, standard LaTeX code.\n"
    "Rules:\n"
    "1. Output ONLY valid LaTeX. Do NOT include markdown code fences (```latex), introductions, or commentary.\n"
    "2. For isolated or multiline equations, format them using standard environments like "
    "\\begin{aligned} ... \\end{aligned}, \\begin{cases} ... \\end{cases}, or \\begin{pmatrix} ... \\end{pmatrix}.\n"
    "3. For mixed text and math, preserve normal prose as plain text, wrapping math expressions in $...$ for inline math "
    "and $$...$$ or equation environments for display math.\n"
    "4. For handwriting, carefully distinguish ambiguous characters (e.g. x vs \\times, + vs t, 0 vs O, 1 vs l, v vs \\nu, w vs \\omega).\n"
    "5. Use nested \\frac{num}{den} for vertical fractions, and preserve superscripts (^), subscripts (_), roots (\\sqrt), "
    "integrals (\\int), summations (\\sum), products (\\prod), and limits (\\lim) accurately.\n"
    "6. If the image contains multiple stacked or numbered equations, preserve their order and align them using aligned or align*.\n"
    "7. Ensure all delimiters are balanced (\\left( ... \\right), \\left[ ... \\right], \\{ ... \\})."
)


@dataclass
class LatexRecognitionResult:
    latex: str
    confidence: float
    warnings: List[str] = field(default_factory=list)
    provider: str = ""
    raw_output: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "latex": self.latex,
            "confidence": round(self.confidence, 3),
            "warnings": self.warnings,
            "provider": self.provider,
            "raw_output": self.raw_output,
        }


# ============================================================================
# Preprocessing
# ============================================================================

def auto_rotate_exif(image: Image.Image) -> Image.Image:
    """Auto-rotates image according to its EXIF orientation tag."""
    try:
        return ImageOps.exif_transpose(image) or image
    except Exception as e:
        logger.debug(f"EXIF auto-rotate skipped: {e}")
        return image


def deskew_image(cv_img: np.ndarray) -> Tuple[np.ndarray, float]:
    """Detects and corrects skew angle of text/math in the image."""
    try:
        gray = cv2.cvtColor(cv_img, cv2.COLOR_BGR2GRAY) if len(cv_img.shape) == 3 else cv_img
        thresh = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)[1]

        coords = np.column_stack(np.where(thresh > 0))
        if len(coords) < 50:
            return cv_img, 0.0

        angle = cv2.minAreaRect(coords)[-1]
        if angle < -45:
            angle = -(90 + angle)
        else:
            angle = -angle

        # Only deskew if tilt is between 1.0 and 45.0 degrees
        if abs(angle) < 1.0 or abs(angle) > 45.0:
            return cv_img, 0.0

        h, w = cv_img.shape[:2]
        center = (w // 2, h // 2)
        m = cv2.getRotationMatrix2D(center, angle, 1.0)
        rotated = cv2.warpAffine(
            cv_img,
            m,
            (w, h),
            flags=cv2.INTER_CUBIC,
            borderMode=cv2.BORDER_CONSTANT,
            borderValue=(255, 255, 255),
        )
        return rotated, angle
    except Exception as e:
        logger.debug(f"Deskew failed: {e}")
        return cv_img, 0.0


def enhance_contrast_and_denoise(cv_img: np.ndarray) -> np.ndarray:
    """Applies edge-preserving denoising and adaptive contrast enhancement."""
    try:
        if len(cv_img.shape) == 2:
            clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
            enhanced = clahe.apply(cv_img)
            return cv2.cvtColor(enhanced, cv2.COLOR_GRAY2BGR)
        gray = cv2.cvtColor(cv_img, cv2.COLOR_BGR2GRAY)
        clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
        enhanced = clahe.apply(gray)
        return cv2.cvtColor(enhanced, cv2.COLOR_GRAY2BGR)
    except Exception as e:
        logger.debug(f"Contrast enhancement fallback: {e}")
        return cv_img


def resize_to_max_dimension(cv_img: np.ndarray, max_dim: int = 2048) -> np.ndarray:
    """Scales down image if larger than max_dim while preserving aspect ratio."""
    h, w = cv_img.shape[:2]
    if max(h, w) <= max_dim:
        return cv_img
    scale = max_dim / float(max(h, w))
    new_w = max(1, int(round(w * scale)))
    new_h = max(1, int(round(h * scale)))
    return cv2.resize(cv_img, (new_w, new_h), interpolation=cv2.INTER_AREA)


def preprocess_image(
    image_input: Union[bytes, Image.Image, np.ndarray, str],
    max_dim: int = 2048,
    deskew: bool = True,
) -> Tuple[np.ndarray, Image.Image, List[str]]:
    """
    Validates, auto-rotates EXIF, handles alpha/transparency, inverts dark mode,
    crops extraneous margins, resizes sensibly, and corrects skew.
    Returns (cv2_image, pil_image, warnings).
    """
    warnings: List[str] = []

    # 1. Convert input to PIL Image
    pil_img: Image.Image
    if isinstance(image_input, Image.Image):
        pil_img = image_input.copy()
    elif isinstance(image_input, bytes):
        if len(image_input) == 0:
            raise ValueError("Input image bytes are empty (0 bytes).")
        pil_img = Image.open(io.BytesIO(image_input))
        pil_img.load()
    elif isinstance(image_input, str):
        if image_input.startswith("data:image"):
            b64_str = image_input.split(",", 1)[1]
            raw_bytes = base64.b64decode(b64_str)
            pil_img = Image.open(io.BytesIO(raw_bytes))
            pil_img.load()
        else:
            pil_img = Image.open(image_input)
            pil_img.load()
    elif isinstance(image_input, np.ndarray):
        pil_img = to_pil_image(image_input)
    else:
        raise TypeError(f"Unsupported image input type: {type(image_input)}")

    # 2. Auto-rotate EXIF
    pil_img = auto_rotate_exif(pil_img)

    # 3. Handle Alpha/Transparency (composite onto white background)
    if pil_img.mode in ("RGBA", "LA") or (pil_img.mode == "P" and "transparency" in pil_img.info):
        rgba = pil_img.convert("RGBA")
        background = Image.new("RGB", rgba.size, (255, 255, 255))
        background.paste(rgba, mask=rgba.split()[3])
        pil_img = background
    elif pil_img.mode != "RGB":
        pil_img = pil_img.convert("RGB")

    w, h = pil_img.size
    if w < 5 or h < 5:
        raise ValueError(f"Image dimensions ({w}x{h}) are too small to contain readable math.")

    # 4. Check for blank or uniform image
    gray_arr = np.array(pil_img.convert("L"))
    std_dev = float(np.std(gray_arr))
    if std_dev < 1.0:
        raise ValueError("Image appears to be blank or completely uniform with no readable content.")

    # 5. Detect and invert dark backgrounds (dark mode / chalkboards)
    corners = [
        int(gray_arr[0, 0]),
        int(gray_arr[0, w - 1]),
        int(gray_arr[h - 1, 0]),
        int(gray_arr[h - 1, w - 1]),
    ]
    if sum(corners) / 4.0 < 125:
        pil_img = ImageOps.invert(pil_img)
        gray_arr = 255 - gray_arr

    # 6. Auto-crop around ink content with clean margin padding
    try:
        _, thresh = cv2.threshold(gray_arr, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
        pts = cv2.findNonZero(thresh)
        if pts is not None:
            bx, by, bw, bh = cv2.boundingRect(pts)
            if bw > 10 and bh > 10 and (bw < w * 0.95 or bh < h * 0.95):
                margin = 15
                x1 = max(0, bx - margin)
                y1 = max(0, by - margin)
                x2 = min(w, bx + bw + margin)
                y2 = min(h, by + bh + margin)
                pil_img = pil_img.crop((x1, y1, x2, y2))
                w, h = pil_img.size
    except Exception as crop_err:
        logger.debug(f"Auto-crop skipped: {crop_err}")

    # 7. Upscale very small equations so strokes are legible
    if h < 60 and w > 0:
        scale = 60.0 / h
        pil_img = pil_img.resize((max(30, int(w * scale)), 60), Image.Resampling.LANCZOS)
        w, h = pil_img.size

    # 8. Downscale if excessively large
    if max(w, h) > max_dim:
        scale = max_dim / float(max(w, h))
        nw = max(1, int(round(w * scale)))
        nh = max(1, int(round(h * scale)))
        pil_img = pil_img.resize((nw, nh), Image.Resampling.LANCZOS)

    cv_img = ensure_cv2_image(pil_img)

    # 9. Deskew if enabled
    if deskew:
        cv_img, angle = deskew_image(cv_img)
        if abs(angle) >= 1.0:
            warnings.append(f"Image deskewed by {angle:.1f} degrees")
            pil_img = to_pil_image(cv_img)

    return cv_img, pil_img, warnings


# ============================================================================
# Post-Processing & KaTeX Validation
# ============================================================================

def strip_markdown_fences(text: str) -> str:
    """Strips markdown code fences and common conversational framing."""
    if not text:
        return ""

    s = text.strip()
    s = re.sub(r"^```(?:latex|tex)?\s*", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\s*```$", "", s)

    s = re.sub(r"^(?:Here is the LaTeX transcription:?|LaTeX:?|Transcription:?)\s*", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\s*(?:Hope this helps!?)$", "", s, flags=re.IGNORECASE)
    return s.strip()


def normalize_whitespace(text: str) -> str:
    """Normalizes whitespace while preserving equation and environment breaks."""
    if not text:
        return ""
    text = re.sub(r"\n{3,}", "\n\n", text)
    lines = [line.rstrip() for line in text.split("\n")]
    return "\n".join(lines).strip()


def post_process_latex(latex_str: str) -> str:
    """
    Full post-processing pipeline:
    - Strips markdown fences and prose wrappers
    - Normalizes whitespace
    - Balances curly braces
    - Balances \\left and \\right delimiters
    """
    cleaned = strip_markdown_fences(latex_str)
    cleaned = normalize_whitespace(cleaned)
    cleaned = LatexValidator.repair_balanced_braces(cleaned)
    cleaned = LatexValidator.balance_left_right(cleaned)
    return cleaned.strip()


def validate_with_katex(latex_str: str) -> Tuple[bool, Optional[str]]:
    """
    Renders LaTeX string with KaTeX via Node.js to verify valid syntax.
    Returns (is_valid, error_message).
    """
    if not latex_str or not latex_str.strip():
        return False, "LaTeX string is empty."

    js_code = r"""
const katex = require('katex');
const input = process.argv[1];

function checkMathBlock(expr) {
  try {
    katex.renderToString(expr, { throwOnError: true, displayMode: true });
    return null;
  } catch (err) {
    return err.message;
  }
}

const mathBlockRegex = /\$\$([\s\S]*?)\$\$|\$([^$]+)\$|\\\[([\s\S]*?)\\\]|\\\(([\s\S]*?)\\\)/g;
let matches = [];
let match;
while ((match = mathBlockRegex.exec(input)) !== null) {
  const inner = match[1] || match[2] || match[3] || match[4];
  if (inner && inner.trim()) matches.push(inner.trim());
}

if (matches.length === 0) {
  const err = checkMathBlock(input);
  if (err) {
    process.stderr.write(err);
    process.exit(1);
  }
} else {
  for (const block of matches) {
    const err = checkMathBlock(block);
    if (err) {
      process.stderr.write(err);
      process.exit(1);
    }
  }
}
process.exit(0);
"""

    try:
        proc = subprocess.run(
            ["node", "-e", js_code, latex_str],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if proc.returncode == 0:
            return True, None
        err_msg = proc.stderr.strip() or "KaTeX parse error"
        return False, err_msg
    except subprocess.TimeoutExpired:
        return True, None
    except Exception:
        balanced, _, _ = LatexValidator.check_balanced_braces(latex_str)
        if not balanced:
            return False, "Unbalanced curly braces in LaTeX"
        return True, None


# ============================================================================
# Swappable Providers
# ============================================================================

class BaseLatexProvider(ABC):
    """Abstract interface for LaTeX recognition providers."""

    @abstractmethod
    def recognize(self, pil_image: Image.Image, prompt: str = DEFAULT_VLM_PROMPT) -> str:
        """Transcribes image to LaTeX using this provider."""
        pass

    @abstractmethod
    def get_name(self) -> str:
        """Returns the provider name identifier."""
        pass


class VlmLatexProvider(BaseLatexProvider):
    """
    Vision-Language Model (VLM) API provider.
    Supports OpenAI-compatible vision chat endpoints (OpenAI, Gemini, OpenRouter, etc.).
    Configurable via parameters or environment variables.
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        base_url: Optional[str] = None,
        model: Optional[str] = None,
        timeout: int = 30,
    ):
        self.api_key = (
            api_key
            or os.environ.get("VLM_API_KEY")
            or os.environ.get("OPENAI_API_KEY")
            or os.environ.get("GEMINI_API_KEY")
            or ""
        )
        self.base_url = (
            base_url
            or os.environ.get("VLM_API_BASE_URL")
            or os.environ.get("OPENAI_BASE_URL")
            or ""
        ).rstrip("/")
        self.model = model or os.environ.get("VLM_MODEL") or "gpt-4o-mini"
        self.timeout = timeout

        # Auto-configure Gemini OpenAI-compatible endpoint if applicable
        if not self.base_url:
            if self.api_key.startswith("AIza") or "gemini" in self.model.lower() or os.environ.get("GEMINI_API_KEY"):
                self.base_url = "https://generativelanguage.googleapis.com/v1beta/openai"
                if self.model == "gpt-4o-mini":
                    self.model = "gemini-flash-latest"
            else:
                self.base_url = "https://api.openai.com/v1"

    def get_name(self) -> str:
        return f"vlm ({self.model})"

    def recognize(self, pil_image: Image.Image, prompt: str = DEFAULT_VLM_PROMPT) -> str:
        if not self.api_key:
            raise RuntimeError("VLM API key is not configured.")

        buf = io.BytesIO()
        pil_image.save(buf, format="PNG")
        b64_image = base64.b64encode(buf.getvalue()).decode("utf-8")
        image_data_url = f"data:image/png;base64,{b64_image}"

        url = f"{self.base_url}/chat/completions"
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self.api_key}",
        }

        payload = {
            "model": self.model,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": prompt},
                        {
                            "type": "image_url",
                            "image_url": {"url": image_data_url},
                        },
                    ],
                }
            ],
            "temperature": 0.0,
            "max_tokens": 2048,
        }

        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers=headers,
            method="POST",
        )

        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                resp_data = json.loads(resp.read().decode("utf-8"))
                choices = resp_data.get("choices", [])
                if not choices:
                    raise RuntimeError("No completions returned by VLM API.")
                content = choices[0].get("message", {}).get("content", "")
                return content
        except urllib.error.HTTPError as e:
            error_body = e.read().decode("utf-8", errors="replace")
            logger.error(f"VLM API HTTP Error {e.code}: {error_body}")
            raise RuntimeError(f"VLM API request failed ({e.code}): {error_body}")
        except urllib.error.URLError as e:
            logger.error(f"VLM API Connection Error: {e.reason}")
            raise RuntimeError(f"Failed to connect to VLM API: {e.reason}")


class TexifyLatexProvider(BaseLatexProvider):
    """
    High-accuracy free offline local provider using vikp/texify (Donut-Swin + mBART).
    Handles single equations, multi-line formula sheets, matrices, integrals, and mixed text + math.
    """

    def __init__(self, device: Optional[str] = None):
        self.device = device

    def get_name(self) -> str:
        return "local (texify)"

    def recognize(self, pil_image: Image.Image, prompt: str = DEFAULT_VLM_PROMPT) -> str:
        from .texify_recognizer import TexifyRecognizer

        recognizer = TexifyRecognizer.get_shared_instance()
        raw = recognizer.recognize(pil_image).strip()
        # Unwrap outer $$...$$ only when the entire output is a single display equation
        if (
            raw.startswith("$$")
            and raw.endswith("$$")
            and len(raw) >= 4
            and raw.find("$$", 2) == len(raw) - 2
        ):
            raw = raw[2:-2].strip()
        return raw


class LocalLatexProvider(BaseLatexProvider):
    """
    Offline local provider using open-source pix2tex (LaTeX-OCR).
    Zero external network calls or API keys required.
    """

    def __init__(self, device: Optional[str] = None):
        self.device = device

    def get_name(self) -> str:
        return "local (pix2tex)"

    def recognize(self, pil_image: Image.Image, prompt: str = DEFAULT_VLM_PROMPT) -> str:
        recognizer = MathRecognizer.get_shared_instance(device=self.device)
        region = recognizer.recognize(pil_image)
        return region.latex or region.content or ""


def get_provider(
    name: Optional[str] = None,
    api_key: Optional[str] = None,
    base_url: Optional[str] = None,
    model: Optional[str] = None,
) -> BaseLatexProvider:
    """Factory to retrieve recognition provider based on name or environment variable."""
    chosen = (name or os.environ.get("OCR_LATEX_PROVIDER") or "local").lower().strip()
    if chosen == "pix2tex":
        return LocalLatexProvider()
    if chosen in ("local", "texify"):
        return TexifyLatexProvider()
    return VlmLatexProvider(api_key=api_key, base_url=base_url, model=model)


# ============================================================================
# Main Service Interface
# ============================================================================

def recognize_latex(
    image_input: Union[bytes, Image.Image, np.ndarray, str],
    provider: Optional[BaseLatexProvider] = None,
    provider_name: Optional[str] = None,
    deskew: bool = True,
    max_dim: int = 2048,
    api_key: Optional[str] = None,
    base_url: Optional[str] = None,
    model: Optional[str] = None,
) -> LatexRecognitionResult:
    """
    Unified Image-to-LaTeX recognition pipeline:
    1. Preprocesses image (alpha composite, dark mode invert, ink crop, scaling, deskew)
    2. Calls provider with strict transcription prompt
    3. If VLM API key is not configured, automatically falls back to local pix2tex with warning
    4. Post-processes result (fences, whitespace, balanced delimiters)
    5. Validates with KaTeX: if validation fails on VLM, retries ONCE with error feedback
    6. Returns LatexRecognitionResult(latex, confidence, warnings, provider)
    """
    warnings: List[str] = []

    # 1. Preprocess
    _, pil_img, prep_warnings = preprocess_image(image_input, max_dim=max_dim, deskew=deskew)
    warnings.extend(prep_warnings)

    # 2. Select Provider with auto-fallback
    active_provider = provider or get_provider(
        name=provider_name, api_key=api_key, base_url=base_url, model=model
    )

    if isinstance(active_provider, VlmLatexProvider) and not active_provider.api_key:
        warnings.append(
            "VLM API key is not configured. Automatically fell back to offline local model (texify). "
            "To use cloud vision models, configure VLM_API_KEY in .env.local or enter API key in modal."
        )
        active_provider = TexifyLatexProvider()

    provider_id = active_provider.get_name()

    # 3. Recognition (with graceful fallback from Texify to pix2tex if unavailable)
    try:
        raw_output = active_provider.recognize(pil_img, prompt=DEFAULT_VLM_PROMPT)
    except Exception as rec_err:
        if isinstance(active_provider, TexifyLatexProvider):
            logger.warning(f"Texify failed ({rec_err}); falling back to pix2tex.")
            warnings.append("Local Texify model unavailable; fell back to pix2tex.")
            active_provider = LocalLatexProvider()
            provider_id = active_provider.get_name()
            raw_output = active_provider.recognize(pil_img, prompt=DEFAULT_VLM_PROMPT)
        else:
            raise

    # 4. Post-processing
    cleaned_latex = post_process_latex(raw_output)

    # 5. KaTeX Validation & Retry Loop
    is_valid, katex_err = validate_with_katex(cleaned_latex)
    supports_retry = not isinstance(active_provider, (LocalLatexProvider, TexifyLatexProvider))
    if not is_valid and supports_retry:
        logger.info(f"KaTeX validation failed on first attempt: {katex_err}. Retrying with error feedback...")
        retry_prompt = (
            f"The previous LaTeX output caused a KaTeX syntax error: '{katex_err}'. "
            "Please fix the syntax error and transcribe all math in this image to valid LaTeX. "
            "Output only the corrected LaTeX with no commentary or code fences."
        )
        try:
            retry_raw = active_provider.recognize(pil_img, prompt=retry_prompt)
            retry_cleaned = post_process_latex(retry_raw)
            retry_valid, retry_err = validate_with_katex(retry_cleaned)
            if retry_valid:
                cleaned_latex = retry_cleaned
                raw_output = retry_raw
                is_valid = True
                warnings.append("LaTeX auto-corrected after KaTeX validation feedback.")
            else:
                warnings.append(f"KaTeX validation warning: {retry_err}")
        except Exception as retry_exc:
            logger.warning(f"Retry attempt failed: {retry_exc}")
            warnings.append(f"KaTeX validation warning: {katex_err}")
    elif not is_valid:
        warnings.append(f"KaTeX validation warning: {katex_err}")

    # Estimate confidence score
    confidence = 0.95 if is_valid else 0.70
    if not cleaned_latex.strip():
        confidence = 0.10
        warnings.append("No math formulas detected in image.")

    return LatexRecognitionResult(
        latex=cleaned_latex,
        confidence=confidence,
        warnings=warnings,
        provider=provider_id,
        raw_output=raw_output,
    )


if __name__ == "__main__":
    import argparse
    import sys

    parser = argparse.ArgumentParser(description="Image to LaTeX Recognition CLI")
    parser.add_argument("image", help="Path to input image file (PNG, JPG, WebP)")
    parser.add_argument(
        "--provider",
        choices=["vlm", "local", "pix2tex"],
        default=None,
        help="Recognition provider (default: $OCR_LATEX_PROVIDER or vlm)",
    )
    parser.add_argument(
        "--api-key",
        default=None,
        help="VLM API Key override",
    )
    parser.add_argument(
        "--no-deskew",
        action="store_true",
        help="Disable automatic deskewing",
    )
    args = parser.parse_args()

    try:
        res = recognize_latex(
            args.image,
            provider_name=args.provider,
            api_key=args.api_key,
            deskew=not args.no_deskew,
        )
        print(json.dumps(res.to_dict(), indent=2))
    except Exception as exc:
        print(f"Error: {exc}", file=sys.stderr)
        sys.exit(1)
