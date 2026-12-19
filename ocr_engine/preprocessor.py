"""
Scientific document and image preprocessing pipeline.
Provides:
- Resizing / Resolution scaling
- Grayscale conversion
- Contrast enhancement (CLAHE)
- Denoising (edge-preserving)
- Deskewing & rotation correction
- Adaptive / Otsu thresholding
- Cropping utilities
"""

from __future__ import annotations
import cv2
import numpy as np
from PIL import Image
from typing import Tuple, Union, Optional
import io
import base64
import os


def ensure_cv2_image(image: Union[Image.Image, np.ndarray, str, bytes]) -> np.ndarray:
    """Converts PIL.Image, bytes, base64, or filepath to a BGR numpy array."""
    if isinstance(image, np.ndarray):
        if len(image.shape) == 2:
            return cv2.cvtColor(image, cv2.COLOR_GRAY2BGR)
        return image
    if isinstance(image, Image.Image):
        # Convert PIL to BGR
        rgb = np.array(image.convert("RGB"))
        return cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
    if isinstance(image, bytes):
        nparr = np.frombuffer(image, np.uint8)
        img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
        if img is None:
            raise ValueError("Failed to decode image from bytes")
        return img
    if isinstance(image, str):
        if "base64," in image:
            base64_data = image.split("base64,")[1]
            image_bytes = base64.b64decode(base64_data)
            return ensure_cv2_image(image_bytes)
        # Check if raw base64 string
        if len(image) > 200 or not os.path.exists(image):
            try:
                image_bytes = base64.b64decode(image)
                nparr = np.frombuffer(image_bytes, np.uint8)
                img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
                if img is not None:
                    return img
            except Exception:
                pass
        img = cv2.imread(image)
        if img is None:
            raise ValueError(f"Failed to read image from path: {image[:100]}...")
        return img
    raise TypeError(f"Unsupported image type: {type(image)}")


def to_pil_image(image: Union[Image.Image, np.ndarray]) -> Image.Image:
    """Converts numpy array (BGR or Gray) to PIL.Image (RGB)."""
    if isinstance(image, Image.Image):
        return image
    if len(image.shape) == 2:
        return Image.fromarray(image).convert("RGB")
    rgb = cv2.cvtColor(image, cv2.COLOR_BGR2RGB)
    return Image.fromarray(rgb)


def image_to_base64(image: Union[Image.Image, np.ndarray], format: str = "PNG") -> str:
    """Converts PIL Image or numpy array to a data URL base64 string."""
    pil_img = to_pil_image(image)
    buf = io.BytesIO()
    pil_img.save(buf, format=format)
    b64_str = base64.b64encode(buf.getvalue()).decode("utf-8")
    return f"data:image/{format.lower()};base64,{b64_str}"


class ImagePreprocessor:
    """
    Image preprocessing with safe non-destructive defaults tailored for
    mathematical formulas and chemical structures.
    """

    @staticmethod
    def to_grayscale(image: np.ndarray) -> np.ndarray:
        if len(image.shape) == 2:
            return image
        return cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)

    @staticmethod
    def resize(image: np.ndarray, target_width: Optional[int] = None, target_height: Optional[int] = None, max_dim: Optional[int] = None) -> np.ndarray:
        h, w = image.shape[:2]
        if max_dim is not None and (w > max_dim or h > max_dim):
            scale = max_dim / max(w, h)
            nw, nh = int(w * scale), int(h * scale)
            return cv2.resize(image, (nw, nh), interpolation=cv2.INTER_AREA)

        if target_width is not None and target_height is not None:
            return cv2.resize(image, (target_width, target_height), interpolation=cv2.INTER_LANCZOS4)
        elif target_width is not None:
            scale = target_width / w
            nh = int(h * scale)
            return cv2.resize(image, (target_width, nh), interpolation=cv2.INTER_LANCZOS4)
        elif target_height is not None:
            scale = target_height / h
            nw = int(w * scale)
            return cv2.resize(image, (nw, target_height), interpolation=cv2.INTER_LANCZOS4)
        return image

    @staticmethod
    def enhance_contrast(gray: np.ndarray, clip_limit: float = 2.0, tile_grid_size: Tuple[int, int] = (8, 8)) -> np.ndarray:
        """Applies Contrast Limited Adaptive Histogram Equalization (CLAHE)."""
        if len(gray.shape) == 3:
            gray = cv2.cvtColor(gray, cv2.COLOR_BGR2GRAY)
        clahe = cv2.createCLAHE(clipLimit=clip_limit, tileGridSize=tile_grid_size)
        return clahe.apply(gray)

    @staticmethod
    def denoise(gray: np.ndarray) -> np.ndarray:
        """
        Bilateral filtering smooths noise while keeping edges (chemical bonds & formula strokes) sharp.
        """
        if len(gray.shape) == 3:
            gray = cv2.cvtColor(gray, cv2.COLOR_BGR2GRAY)
        return cv2.bilateralFilter(gray, d=5, sigmaColor=50, sigmaSpace=50)

    @staticmethod
    def binarize(gray: np.ndarray, method: str = "otsu") -> np.ndarray:
        """Binarizes image into black text/lines on pure white background (255)."""
        if len(gray.shape) == 3:
            gray = cv2.cvtColor(gray, cv2.COLOR_BGR2GRAY)

        if method == "adaptive":
            thresh = cv2.adaptiveThreshold(
                gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, 15, 8
            )
        else:
            _, thresh = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)

        # Check background polarity: if background is dark, invert so background is white
        white_pixels = np.sum(thresh == 255)
        total_pixels = thresh.size
        if white_pixels < (total_pixels / 2):
            thresh = cv2.bitwise_not(thresh)

        return thresh

    @staticmethod
    def deskew(image: np.ndarray) -> Tuple[np.ndarray, float]:
        """
        Detects document skew angle and rotates the image to align horizontally.
        """
        h, w = image.shape[:2]
        # Only deskew full-page documents (never rotate equation crops or formula screenshots)
        if h < 450 or w < 450:
            return image, 0.0

        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if len(image.shape) == 3 else image.copy()
        # Invert so content is white on black
        thresh = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)[1]

        coords = np.column_stack(np.where(thresh > 0))
        if len(coords) < 150:
            return image, 0.0

        angle = cv2.minAreaRect(coords)[-1]
        if angle < -45:
            angle = -(90 + angle)
        elif angle > 45:
            angle = 90 - angle
        else:
            angle = -angle

        # If angle is negligible (< 0.5 degree) or too large (e.g. > 20 degrees, probably not skew)
        if abs(angle) < 0.5 or abs(angle) > 20.0:
            return image, 0.0

        center = (w // 2, h // 2)
        M = cv2.getRotationMatrix2D(center, angle, 1.0)
        rotated = cv2.warpAffine(
            image, M, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_CONSTANT, borderValue=(255, 255, 255)
        )
        return rotated, angle

    @staticmethod
    def strip_letterbox_borders(image: np.ndarray, thresh_val: int = 60) -> np.ndarray:
        """
        Removes solid dark letterbox/pillarbox borders from video screenshots, thumbnails,
        and window capture borders.
        """
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if len(image.shape) == 3 else image
        h, w = gray.shape
        top = 0
        while top < int(h * 0.45) and np.mean(gray[top, :]) < thresh_val:
            top += 1
        bottom = h
        while bottom > int(h * 0.55) and np.mean(gray[bottom - 1, :]) < thresh_val:
            bottom -= 1
        left = 0
        while left < int(w * 0.45) and np.mean(gray[:, left]) < thresh_val:
            left += 1
        right = w
        while right > int(w * 0.55) and np.mean(gray[:, right - 1]) < thresh_val:
            right -= 1
        if top < bottom and left < right and (top > 0 or bottom < h or left > 0 or right < w):
            return image[top:bottom, left:right]
        return image

    @staticmethod
    def get_background_color(image: np.ndarray) -> int:
        """
        Determines true background polarity (light vs dark) robustly:
        - Prioritizes dominant pixel brightness across the image (ink is only 5-30% of total area)
        - Samples inset boundary (5% from edge) to avoid 1-10px border frames
        """
        if len(image.shape) == 3:
            gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        else:
            gray = image
        h, w = gray.shape[:2]
        if h < 2 or w < 2:
            return 255

        # In any mathematical or scientific document, background is >= 60% of pixels
        bright_ratio = float(np.mean(gray > 128))
        if bright_ratio >= 0.35:
            return 255
        elif bright_ratio <= 0.15:
            return 0

        inset_y = max(1, int(h * 0.05))
        inset_x = max(1, int(w * 0.05))
        inset_borders = np.concatenate([
            gray[inset_y, :], gray[h - 1 - inset_y, :], gray[:, inset_x], gray[:, w - 1 - inset_x]
        ])
        return int(np.median(inset_borders))

    @classmethod
    def preprocess_for_math(cls, image: Union[Image.Image, np.ndarray]) -> Image.Image:
        """
        Optimizes image crop specifically for pix2tex LaTeX-OCR:
        - White background, sharp black math characters with preserved antialiasing
        - Bounding-box margin trimming with uniform white padding
        - Height normalization to optimal pix2tex range (~50-60px height)
        """
        cv_img = ensure_cv2_image(image)
        cv_img = cls.strip_letterbox_borders(cv_img)
        # Add safety border around crop so edge characters (e.g. option parentheses) are not clipped
        cv_img = cv2.copyMakeBorder(cv_img, 12, 12, 12, 12, cv2.BORDER_CONSTANT, value=[255, 255, 255])
        gray = cls.to_grayscale(cv_img)

        # Check background polarity: determine from robust background analyzer
        bg_val = cls.get_background_color(gray)
        if bg_val < 128:
            cv_img = 255 - cv_img
            gray = 255 - gray

        # Robust Otsu thresholding to cleanly segment ink even with off-white or camera lighting
        _, bin_inv = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)

        # Ignore outer 3-5 border pixels when finding ink bounding box to prevent border artifacts
        bin_inner = bin_inv.copy()
        b_ignore = min(5, min(gray.shape[:2]) // 10)
        if b_ignore > 0:
            bin_inner[:b_ignore, :] = 0
            bin_inner[-b_ignore:, :] = 0
            bin_inner[:, :b_ignore] = 0
            bin_inner[:, -b_ignore:] = 0
        pts = cv2.findNonZero(bin_inner)

        # Strip isolated leading bullet dot (•) on the far left of single-line equations
        # so pix2tex doesn't hallucinate *, \nabla, or \Gamma prefixes.
        try:
            num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(bin_inner)
            if num_labels > 3:
                ink_x1 = int(np.min(pts[:, 0, 0]))
                ink_h = int(np.max(pts[:, 0, 1]) - np.min(pts[:, 0, 1]))
                for lbl in range(1, num_labels):
                    lx, ly, lw, lh, area = stats[lbl]
                    if lx <= ink_x1 + 6 and lw <= 22 and lh <= 22 and lh < ink_h * 0.45 and area >= 12:
                        aspect = lw / float(max(lh, 1))
                        fill = area / float(max(lw * lh, 1))
                        if 0.6 <= aspect <= 1.5 and fill >= 0.45:
                            # Ensure separated horizontally from main formula
                            other_xs = [stats[o][0] for o in range(1, num_labels) if o != lbl and stats[o][4] >= 10]
                            if other_xs and min(other_xs) > lx + lw + 6:
                                cv_img[labels == lbl] = [255, 255, 255]
                                gray[labels == lbl] = 255
                                bin_inner[labels == lbl] = 0
                pts = cv2.findNonZero(bin_inner)
        except Exception:
            pass

        if pts is not None:
            x, y, w, h = cv2.boundingRect(pts)
            # Crop to ink with comfortable margin
            pad_crop = 6
            img_h, img_w = cv_img.shape[:2]
            x1 = max(0, x - pad_crop)
            y1 = max(0, y - pad_crop)
            x2 = min(img_w, x + w + pad_crop)
            y2 = min(img_h, y + h + pad_crop)
            cropped = cv_img[y1:y2, x1:x2]

            # Scale small ink so character strokes are in the optimal 45-55px range for pix2tex
            target_ink_h = 50
            if h < 35 and h > 0:
                scale = float(target_ink_h) / float(h)
                nw = max(32, int(cropped.shape[1] * scale))
                nh = max(24, int(cropped.shape[0] * scale))
                cropped = cv2.resize(cropped, (nw, nh), interpolation=cv2.INTER_CUBIC)
        else:
            cropped = cv_img

        # Create clean white canvas with uniform padding around the content
        ch, cw = cropped.shape[:2]
        pad_extra = 20

        # Whiten only true near-white background pixels while preserving anti-aliased strokes
        crop_gray = cls.to_grayscale(cropped)
        bg_mask = crop_gray > 235
        cropped_clean = cropped.copy()
        cropped_clean[bg_mask] = [255, 255, 255]

        padded_canvas = np.full((ch + 2 * pad_extra, cw + 2 * pad_extra, 3), 255, dtype=np.uint8)
        padded_canvas[pad_extra:pad_extra + ch, pad_extra:pad_extra + cw] = cropped_clean

        # Ensure optimal scale for math recognition
        # Only scale down if image is excessively large to avoid memory/speed issues
        ph, pw = padded_canvas.shape[:2]
        if ph > 600 or pw > 1400:
            scale = min(500.0 / ph, 1200.0 / pw)
            new_w = max(32, int(pw * scale))
            new_h = max(32, int(ph * scale))
            padded_canvas = cv2.resize(padded_canvas, (new_w, new_h), interpolation=cv2.INTER_AREA)
        elif ph < 40 and ph > 0:
            scale = 65.0 / ph
            new_w = max(32, int(pw * scale))
            new_h = 65
            padded_canvas = cv2.resize(padded_canvas, (new_w, new_h), interpolation=cv2.INTER_CUBIC)

        return to_pil_image(padded_canvas)

    @classmethod
    def preprocess_for_chem(cls, image: Union[Image.Image, np.ndarray]) -> Tuple[np.ndarray, np.ndarray]:
        """
        Prepares high-contrast clean image and binary skeleton for bond/atom analysis.
        Returns (clean_bgr, clean_binary_inv).
        """
        cv_img = ensure_cv2_image(image)
        gray = cls.to_grayscale(cv_img)
        denoised = cls.denoise(gray)
        enhanced = cls.enhance_contrast(denoised)

        # Inverted binary (bonds/atoms are white = 255, background is black = 0)
        _, bin_inv = cv2.threshold(enhanced, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
        return cv_img, bin_inv

    @classmethod
    def remove_shadows_and_lighting(cls, cv_img: np.ndarray) -> np.ndarray:
        """
        Removes uneven lighting, shadows, and camera gradients from photos of textbooks
        and handwritten notes using morphological background division.
        """
        gray = cls.to_grayscale(cv_img)
        # Dilate to capture background illumination map
        dilated = cv2.dilate(gray, np.ones((7, 7), np.uint8))
        bg_blur = cv2.medianBlur(dilated, 21)
        # Division normalization to flatten lighting gradient
        diff = 255 - cv2.absdiff(gray, bg_blur)
        norm = cv2.normalize(diff, None, alpha=0, beta=255, norm_type=cv2.NORM_MINMAX, dtype=cv2.CV_8UC1)
        return cv2.cvtColor(norm, cv2.COLOR_GRAY2BGR)

    @classmethod
    def crop_whitespace(cls, cv_img: np.ndarray, margin: int = 15) -> np.ndarray:
        """
        Crops excess whitespace/background margins around the ink content.
        """
        gray = cls.to_grayscale(cv_img)
        bg = cls.get_background_color(gray)
        if bg < 128:
            gray = 255 - gray

        # Otsu thresholding
        _, thresh = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
        pts = cv2.findNonZero(thresh)
        if pts is None:
            return cv_img

        x, y, w, h = cv2.boundingRect(pts)
        img_h, img_w = cv_img.shape[:2]
        x1 = max(0, x - margin)
        y1 = max(0, y - margin)
        x2 = min(img_w, x + w + margin)
        y2 = min(img_h, y + h + margin)

        if x2 > x1 and y2 > y1:
            return cv_img[y1:y2, x1:x2]
        return cv_img

    @classmethod
    def preprocess_scanner_image(
        cls,
        image: Union[Image.Image, np.ndarray, str, bytes],
        deskew_enabled: bool = True,
        remove_shadows: bool = True,
        upscale_small: bool = True,
    ) -> np.ndarray:
        """
        Full preprocessing pipeline for the scanner:
        1. Decodes and strips letterbox borders
        2. Normalizes dark/light polarity
        3. Removes shadows and uneven lighting (for photos/handwriting)
        4. Deskews document if skewed
        5. Upscales low-resolution images
        6. Crops redundant whitespace
        """
        cv_img = ensure_cv2_image(image)
        cv_img = cls.strip_letterbox_borders(cv_img)

        h, w = cv_img.shape[:2]

        # 1. Upscale if low-resolution
        if upscale_small and (h < 250 or w < 350):
            scale = max(1.5, min(3.0, 600.0 / max(h, w, 1)))
            new_w, new_h = int(w * scale), int(h * scale)
            cv_img = cv2.resize(cv_img, (new_w, new_h), interpolation=cv2.INTER_LANCZOS4)
            h, w = cv_img.shape[:2]

        # 2. Check for real uneven lighting / shadows (camera photos, NOT crisp digital screenshots)
        if remove_shadows and (h > 150 and w > 150):
            gray = cls.to_grayscale(cv_img)
            bright_pixels = gray[gray > 160]
            # Crisp screenshots have uniform bright backgrounds (low variance among background pixels);
            # camera photos with shadows show wide brightness variance across the paper/background.
            has_uneven_lighting = (
                bright_pixels.size > 0
                and float(np.std(bright_pixels)) > 12.0
                and float(np.median(bright_pixels)) < 245.0
            )
            if has_uneven_lighting:
                cv_img = cls.remove_shadows_and_lighting(cv_img)

        # 3. Deskew if enabled and sufficiently large
        if deskew_enabled and h >= 300 and w >= 300:
            cv_img, _ = cls.deskew(cv_img)

        # 4. Crop whitespace
        cv_img = cls.crop_whitespace(cv_img, margin=15)

        return cv_img

