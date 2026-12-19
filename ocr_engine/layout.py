"""
Document Layout Detector and Content Region Segmenter.
Segments a scientific document image into typed regions:
- Text paragraphs
- Mathematical formulas & equations
- Chemical formulas
- Chemical structures (molecular diagrams)
- Tables
- Diagrams / unknown
Preserves top-to-bottom, left-to-right document reading order.
"""

from __future__ import annotations
import cv2
import numpy as np
import re
from typing import List, Tuple, Dict, Any, Union
from PIL import Image
import pytesseract

import logging
logger = logging.getLogger(__name__)

from .base import BoundingBox, RegionType
from .preprocessor import ensure_cv2_image, ImagePreprocessor

MATH_SYMBOLS = set("=+-×÷±≠≤≥≈∑∫∏√αβγδεθλμπστω()[]{}|^_")


class LayoutDetector:
    def __init__(self, min_region_area: int = 80):
        self.min_region_area = min_region_area

    def detect_regions(self, image: Union[Image.Image, np.ndarray, str]) -> List[Tuple[BoundingBox, RegionType, float]]:
        """
        Detects, classifies, and orders regions in the document image.
        Returns List of (BoundingBox, RegionType, confidence).
        """
        cv_img = ensure_cv2_image(image)
        cv_img = ImagePreprocessor.strip_letterbox_borders(cv_img)
        h, w = cv_img.shape[:2]

        # 1. Preprocess & Binarize
        gray = ImagePreprocessor.to_grayscale(cv_img)
        # Check polarity: ensure ink is black on white using border perimeter
        if ImagePreprocessor.get_background_color(cv_img) < 128:
            gray = 255 - gray
            cv_img = 255 - cv_img

        # Binary inverted: foreground ink = 255, background = 0
        _, bin_inv = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)

        # 2. Extract OCR data to identify text lines, word positions, and symbol properties
        ocr_data = {"text": [], "conf": [], "top": [], "left": [], "width": [], "height": []}
        try:
            pil_img = Image.fromarray(cv2.cvtColor(cv_img, cv2.COLOR_BGR2RGB))
            # Upscale small images (e.g. mobile crops / exam snippets) for accurate layout OCR
            scale = 1.0
            if h < 450 or w < 600:
                scale = max(2.0, min(3.0, 700.0 / max(h, w, 1)))
                scaled_w, scaled_h = int(w * scale), int(h * scale)
                pil_img = pil_img.resize((scaled_w, scaled_h), Image.Resampling.LANCZOS)

            ocr_data = pytesseract.image_to_data(pil_img, config="--psm 6", output_type=pytesseract.Output.DICT)
            if sum(1 for w_t in ocr_data.get("text", []) if w_t.strip()) <= 2:
                ocr_data = pytesseract.image_to_data(pil_img, output_type=pytesseract.Output.DICT)

            if scale != 1.0:
                for k in ["top", "left", "width", "height"]:
                    ocr_data[k] = [int(v / scale) for v in ocr_data.get(k, [])]
        except Exception as ocr_err:
            logger.debug(f"Pytesseract unavailable or failed in layout detector: {ocr_err}")

        # Remove border noise before finding ink bbox
        bin_inner = bin_inv.copy()
        b_ignore = min(6, min(h, w) // 10)
        if b_ignore > 0:
            bin_inner[:b_ignore, :] = 0
            bin_inner[-b_ignore:, :] = 0
            bin_inner[:, :b_ignore] = 0
            bin_inner[:, -b_ignore:] = 0
        pts = cv2.findNonZero(bin_inner)
        if pts is None:
            return []

        ix, iy, iw, ih = cv2.boundingRect(pts)
        all_words = [w.strip() for w in ocr_data.get("text", []) if w.strip()]
        all_text = " ".join(all_words)
        clean_prose = [w.strip(":,.;!?()\"'") for w in all_words]
        COMMON_PROSE_WORDS = {
            "if", "then", "there", "being", "number", "is", "are", "equal", "to", "find", "solve",
            "evaluate", "let", "given", "none", "these", "which", "following", "value", "values", "where",
            "when", "that", "with", "from", "for", "the", "and", "or", "show", "prove", "calculate",
            "determine", "what", "how", "many", "such", "satisfying", "suppose", "assume",
            "maximum", "minimum", "real", "opt", "option", "choice", "question",
            "component", "perpendicular", "plane", "parallel", "scalar", "vector", "products",
            "magnitudes", "respectively", "magnitude", "direction", "have", "whose", "between",
            "simplify", "simplified", "expression", "evaluating", "reduce", "factor", "expand"
        }
        clean_lower = [re.sub(r"[^a-zA-Z]", "", w).lower() for w in clean_prose]
        MATH_KEYWORDS_SET = {
            "sin", "cos", "tan", "cot", "sec", "csc", "cosec", "log", "ln", "lim",
            "dx", "dy", "dt", "sqrt", "frac", "sum", "int", "phi", "theta",
            "pi", "alpha", "beta", "gamma", "lambda", "omega"
        }
        prose_words = [w for w in clean_lower if w in COMMON_PROSE_WORDS]

        valid_tops = [ocr_data["top"][i] for i, w in enumerate(ocr_data.get("text", [])) if w.strip()]
        distinct_lines = len(set(round(t / 25) for t in valid_tops)) if valid_tops else 1

        # Check if the entire image is a focused single equation crop
        # (e.g. calculus formulas, fractions, limits, or single equations without prose words or choices)
        has_numbered_options = any(re.match(r"^[1-4][\.\)]", w) for w in all_words)
        has_letter_options = any(re.match(r"^\(?[a-dA-D@©][\.\)]?", w) for w in all_words)
        has_options = has_numbered_options or has_letter_options
        if len(prose_words) == 0 and not has_options and distinct_lines <= 1:
            crop_box = BoundingBox(max(0, ix - 10), max(0, iy - 10), min(w, ix + iw + 10), min(h, iy + ih + 10))
            test_crop = cv_img[crop_box.y1:crop_box.y2, crop_box.x1:crop_box.x2]
            rtype, conf = self._classify_crop(test_crop, crop_box, ocr_data, w, h, total_boxes=1)
            target_rtype = rtype if rtype in (RegionType.MATH, RegionType.CHEM_STRUCTURE, RegionType.CHEM_FORMULA) else RegionType.MATH
            return [(crop_box, target_rtype, max(0.95, conf))]

        # Check and remove outer enclosing border frame if present
        clean_bin = bin_inv.copy()
        outer_cnts, _ = cv2.findContours(bin_inv.copy(), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        for c in outer_cnts:
            bx, by, bw, bh = cv2.boundingRect(c)
            if bw >= w * 0.80 and bh >= h * 0.80:
                cv2.drawContours(clean_bin, [c], -1, 0, thickness=6)

        # 3. Detect candidate visual blocks using horizontal morphological dilation
        # Controlled horizontal kernel to link words, math operators and variables without blurring lines together
        kernel_h = cv2.getStructuringElement(cv2.MORPH_RECT, (40, 1))
        dilated_lines = cv2.dilate(clean_bin, kernel_h, iterations=1)
        dilated_blocks = dilated_lines

        contours, _ = cv2.findContours(dilated_blocks, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

        raw_boxes: List[BoundingBox] = []
        for cnt in contours:
            x, y, bw, bh = cv2.boundingRect(cnt)
            area = bw * bh
            if area >= self.min_region_area and bw > 8 and bh > 6:
                pad_x = 4
                pad_y = 2
                x1 = max(0, x - pad_x)
                y1 = max(0, y - pad_y)
                x2 = min(w, x + bw + pad_x)
                y2 = min(h, y + bh + pad_y)
                raw_boxes.append(BoundingBox(x1, y1, x2, y2))

        if not raw_boxes:
            raw_boxes = [BoundingBox(max(0, ix - 10), max(0, iy - 10), min(w, ix + iw + 10), min(h, iy + ih + 10))]

        # Merge heavily overlapping or horizontally adjacent boxes
        merged_boxes = self._merge_overlapping_boxes(raw_boxes)

        # If after merging we have a small number of horizontally aligned or vertically stacked boxes and no prose,
        # merge into a unified formula block only if there are no options and at most 1 distinct line
        if 1 < len(merged_boxes) <= 4 and len(prose_words) == 0 and not has_options and distinct_lines <= 1:
            min_y = min(b.y1 for b in merged_boxes)
            max_y = max(b.y2 for b in merged_boxes)
            merged_boxes = [BoundingBox(
                min(b.x1 for b in merged_boxes),
                min_y,
                max(b.x2 for b in merged_boxes),
                max_y
            )]

        # If after merging we have a single box covering content in a small image, fit to ink
        if len(merged_boxes) == 1 and (w < 900 and h < 600):
            merged_boxes = [BoundingBox(max(0, ix - 10), max(0, iy - 10), min(w, ix + iw + 10), min(h, iy + ih + 10))]

        # Split tall multi-line derivation equation boxes into individual single-line boxes
        split_boxes: List[BoundingBox] = []
        for b in merged_boxes:
            if b.height >= 50:
                sub_boxes = self._split_multiline_box(b, clean_bin)
                split_boxes.extend(sub_boxes)
            else:
                split_boxes.append(b)
        merged_boxes = split_boxes

        # Sort top-to-bottom reading order
        merged_boxes.sort(key=lambda b: (b.y1 // 25, b.x1))

        # 4. Classify each region
        classified_regions: List[Tuple[BoundingBox, RegionType, float]] = []

        for box in merged_boxes:
            crop = cv_img[box.y1:box.y2, box.x1:box.x2]
            rtype, conf = self._classify_crop(crop, box, ocr_data, w, h, total_boxes=len(merged_boxes))
            classified_regions.append((box, rtype, conf))

        return classified_regions

    def _merge_overlapping_boxes(self, boxes: List[BoundingBox]) -> List[BoundingBox]:
        """Merges boxes with significant overlap, horizontal adjacency, or tightly stacked fraction parts."""
        if not boxes:
            return []

        merged = list(boxes)
        changed = True
        while changed:
            changed = False
            i = 0
            while i < len(merged):
                j = i + 1
                while j < len(merged):
                    b1 = merged[i]
                    b2 = merged[j]
                    # Check if b1 and b2 intersect or have high IoU
                    ix1 = max(b1.x1, b2.x1)
                    iy1 = max(b1.y1, b2.y1)
                    ix2 = min(b1.x2, b2.x2)
                    iy2 = min(b1.y2, b2.y2)

                    if ix1 < ix2 and iy1 < iy2:
                        inter_area = (ix2 - ix1) * (iy2 - iy1)
                        min_area = min(b1.area, b2.area)
                        if min_area > 0 and (inter_area / min_area > 0.60 or b1.iou(b2) > 0.35):
                            new_box = BoundingBox(
                                min(b1.x1, b2.x1),
                                min(b1.y1, b2.y1),
                                max(b1.x2, b2.x2),
                                max(b1.y2, b2.y2)
                            )
                            merged[i] = new_box
                            merged.pop(j)
                            changed = True
                            continue

                    # Merge horizontally adjacent boxes on the same line or baseline
                    y_overlap = min(b1.y2, b2.y2) - max(b1.y1, b2.y1)
                    min_h = min(b1.height, b2.height)
                    y_center_diff = abs((b1.y1 + b1.y2) / 2 - (b2.y1 + b2.y2) / 2)
                    same_line = (min_h > 0 and y_overlap / min_h > 0.45) or (y_center_diff < max(6, min_h * 0.35))
                    if same_line:
                        h_gap = max(0, max(b1.x1, b2.x1) - min(b1.x2, b2.x2))
                        max_h_gap = max(10, int(min_h * 0.75))
                        if h_gap <= max_h_gap:  # Same line words, steps, or tight math operators
                            new_box = BoundingBox(
                                min(b1.x1, b2.x1),
                                min(b1.y1, b2.y1),
                                max(b1.x2, b2.x2),
                                max(b1.y2, b2.y2)
                            )
                            merged[i] = new_box
                            merged.pop(j)
                            changed = True
                            continue

                    # Vertically stacked boxes:
                    # Merge fraction numerators & denominators, subscripts, limits, exponents
                    x_overlap = min(b1.x2, b2.x2) - max(b1.x1, b2.x1)
                    min_w = min(b1.width, b2.width)
                    if min_w > 0 and x_overlap / min_w > 0.30:
                        v_gap = max(0, max(b1.y1, b2.y1) - min(b1.y2, b2.y2))
                        is_frac = (b1.height <= 14 and b1.width >= 16) or (b2.height <= 14 and b2.width >= 16)
                        is_tight_subscript = (v_gap <= 4 and (b1.height <= 18 or b2.height <= 18))
                        # Never vertically merge two full-height equation lines together!
                        both_full_lines = b1.height >= 22 and b2.height >= 22
                        if not both_full_lines:
                            if (is_frac and v_gap <= 16) or is_tight_subscript or (v_gap <= 3 and min(b1.height, b2.height) <= 18):
                                new_box = BoundingBox(
                                    min(b1.x1, b2.x1),
                                    min(b1.y1, b2.y1),
                                    max(b1.x2, b2.x2),
                                    max(b1.y2, b2.y2)
                                )
                                merged[i] = new_box
                                merged.pop(j)
                                changed = True
                                continue

                    j += 1
                i += 1
        return merged

    def _split_multiline_box(self, box: BoundingBox, bin_img: np.ndarray, min_line_h: int = 20) -> List[BoundingBox]:
        """
        Splits a tall bounding box containing multiple equation / derivation lines
        into individual single-line boxes using horizontal projection valleys.
        """
        if box.height < min_line_h * 2 + 8:
            return [box]

        crop_bin = bin_img[box.y1:box.y2, box.x1:box.x2]
        h, w = crop_bin.shape[:2]

        proj = np.sum(crop_bin > 0, axis=1).astype(float)
        if len(proj) == 0:
            return [box]

        # 1D smoothing
        k_size = 5
        kernel = np.ones(k_size) / k_size
        smoothed = np.convolve(proj, kernel, mode="same")
        max_ink = np.max(smoothed)
        if max_ink <= 0:
            return [box]

        valley_thresh = max(1.0, max_ink * 0.08)
        cut_candidates = np.where(smoothed <= valley_thresh)[0]
        if len(cut_candidates) == 0:
            return [box]

        # Find valley center points of at least 3 rows
        valleys = []
        curr = [cut_candidates[0]]
        for idx in cut_candidates[1:]:
            if idx == curr[-1] + 1:
                curr.append(idx)
            else:
                if len(curr) >= 3:
                    valleys.append(curr[len(curr) // 2])
                curr = [idx]
        if len(curr) >= 3:
            valleys.append(curr[len(curr) // 2])

        # Filter valleys that produce valid line heights >= min_line_h
        split_points = [0]
        for v in valleys:
            if v - split_points[-1] >= min_line_h and h - v >= min_line_h:
                split_points.append(int(v))
        split_points.append(h)

        if len(split_points) <= 2:
            return [box]

        sub_boxes: List[BoundingBox] = []
        for i in range(len(split_points) - 1):
            y_start = split_points[i]
            y_end = split_points[i + 1]
            band_bin = crop_bin[y_start:y_end, :]
            pts = cv2.findNonZero(band_bin)
            if pts is not None and len(pts) >= 10:
                bx, by, bw, bh = cv2.boundingRect(pts)
                pad_x = 4
                pad_y = 2
                abs_x1 = max(0, box.x1 + bx - pad_x)
                abs_y1 = max(0, box.y1 + y_start + by - pad_y)
                abs_x2 = min(bin_img.shape[1], box.x1 + bx + bw + pad_x)
                abs_y2 = min(bin_img.shape[0], box.y1 + y_start + by + bh + pad_y)
                sub_boxes.append(BoundingBox(abs_x1, abs_y1, abs_x2, abs_y2))
            else:
                sub_boxes.append(BoundingBox(box.x1, box.y1 + y_start, box.x2, box.y1 + y_end))

        return sub_boxes if sub_boxes else [box]

    def _classify_crop(
        self, crop: np.ndarray, box: BoundingBox, ocr_data: Dict[str, Any], doc_w: int, doc_h: int, total_boxes: int = 1
    ) -> Tuple[RegionType, float]:
        """
        Determines whether crop is math, chemistry structure, chemical formula, table, or normal text.
        """
        ch, cw = crop.shape[:2]
        if ch == 0 or cw == 0:
            return RegionType.UNKNOWN, 0.50

        gray = ImagePreprocessor.to_grayscale(crop)
        if np.mean(gray) < 128:
            gray = 255 - gray
        _, bin_inv = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)

        # Collect OCR words that fall inside this bounding box (using word center)
        box_words: List[str] = []
        for idx, text in enumerate(ocr_data.get("text", [])):
            t = text.strip()
            if not t:
                continue
            wx = ocr_data["left"][idx]
            wy = ocr_data["top"][idx]
            ww = ocr_data["width"][idx]
            wh = ocr_data["height"][idx]
            wc_x = wx + ww / 2
            wc_y = wy + wh / 2
            if box.x1 <= wc_x <= box.x2 and box.y1 <= wc_y <= box.y2:
                box_words.append(t)

        if not box_words:
            # Fallback: run quick local OCR on this crop directly
            try:
                crop_pil = Image.fromarray(cv2.cvtColor(crop, cv2.COLOR_BGR2RGB))
                direct_text = pytesseract.image_to_string(crop_pil, config="--psm 6").strip()
                if direct_text:
                    box_words = [w for w in direct_text.split() if w.strip()]
            except Exception:
                pass

        crop_text = " ".join(box_words).strip()

        # 1. Math features extraction
        MATH_CHARS = set("=+-*/×÷±≠≤≥≈∑∫∏√αβγδεθλμπστω()[]{}|^_\\><~^°")
        MATH_KEYWORDS = {
            "sin", "cos", "tan", "cot", "sec", "csc", "cosec", "log", "ln", "lim",
            "dx", "dy", "dt", "sqrt", "frac", "sum", "int", "f(", "phi", "theta",
            "pi", "alpha", "beta", "gamma", "lambda", "omega", "eos", "coos"
        }
        MATH_VARS = set("xyztabcnkmijefghrXYZTABCNKMIJEFGHR")

        TITLE_WORDS = {
            "algebra", "algebxa", "geometry", "calculus", "trigonometry", "arithmetic",
            "mathematics", "math", "formulas", "formulae", "notes", "chapter", "section",
            "exercise", "practice", "solution", "solutions", "theorem", "definition",
            "proof", "example", "examples", "question", "questions", "problem", "problems",
            "worksheet", "test", "quiz", "assignment", "homework"
        }

        COMMON_PROSE_WORDS = {
            "if", "then", "there", "being", "number", "is", "are", "equal", "to", "find", "solve",
            "evaluate", "let", "given", "none", "these", "which", "following", "value", "values", "where",
            "when", "that", "with", "from", "for", "the", "and", "or", "show", "prove", "calculate",
            "determine", "what", "how", "many", "such", "satisfying", "suppose", "assume",
            "maximum", "minimum", "real", "opt", "option", "choice", "question",
            "component", "perpendicular", "plane", "parallel", "scalar", "vector", "products",
            "magnitudes", "respectively", "magnitude", "direction", "have", "whose", "between"
        }
        clean_words = [re.sub(r"[^a-zA-Z]", "", w).lower() for w in box_words]
        prose_word_count = sum(1 for w in clean_words if w in COMMON_PROSE_WORDS)

        math_symbol_hits = sum(1 for char in crop_text if char in MATH_CHARS)
        has_math_equality = any(c in crop_text for c in ["=", "≠", "≤", "≥", "<", ">", "≈", "≡"])
        has_math_functions = any(fn in crop_text.lower() for fn in MATH_KEYWORDS)
        letters = [c for c in crop_text if c.isalpha()]
        var_hits = sum(1 for c in letters if c in MATH_VARS)
        digits = sum(1 for c in crop_text if c.isdigit())

        # Title check: standalone subject or chapter headings without math operators
        is_title = any(w in TITLE_WORDS for w in clean_words)
        if is_title and not has_math_equality and not has_math_functions and math_symbol_hits == 0:
            return RegionType.TEXT, 0.98

        # Fraction bar check:
        # A true fraction bar must have reasonable width AND cannot just be cursive letters connecting.
        # Only check fraction bar if there are digits or math symbols/variables in the crop!
        has_math_elements = (digits > 0 or math_symbol_hits > 0 or var_hits > 0 or any(c in crop_text for c in "()[]{}"))
        has_fraction_bar = False
        if has_math_elements:
            frac_kernel_w = 14
            frac_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (frac_kernel_w, 1))
            frac_lines = cv2.morphologyEx(bin_inv, cv2.MORPH_OPEN, frac_kernel)
            frac_pts = cv2.findNonZero(frac_lines)
            if frac_pts is not None and len(frac_pts) >= 6:
                ys = frac_pts.reshape(-1, 2)[:, 1]
                bar_y = int(np.mean(ys))
                top_rows = np.where(np.sum(bin_inv[:max(1, bar_y - 2), :] > 0, axis=1) > 0)[0]
                bot_rows = np.where(np.sum(bin_inv[min(ch - 1, bar_y + 2):, :] > 0, axis=1) > 0)[0]
                if len(top_rows) >= 2 and len(bot_rows) >= 2:
                    has_fraction_bar = True

        # High-confidence classification:
        # A region with multiple prose words is a prose sentence with inline formulas,
        # NEVER a standalone display math equation!
        if prose_word_count >= 2:
            return RegionType.TEXT, 0.98

        # 1. Check chemical reaction (e.g. 2H2 + O2 -> 2H2O, CH4 + 2O2 -> CO2 + 2H2O)
        # Never classify obvious math equations (fraction bars, trig/calculus keywords, |x|) as chemistry.
        has_calculus_or_trig = any(
            k in crop_text.lower()
            for k in ("sin", "cos", "tan", "cot", "sec", "csc", "cosec", "dx", "dy", "dt", "sqrt", "lim", "log", "ln")
        )
        from .chem_recognizer import ChemistryRecognizer
        if not has_fraction_bar and not has_calculus_or_trig and ChemistryRecognizer.is_chemical_reaction(crop_text):
            return RegionType.CHEM_FORMULA, 0.96

        # Check chemical formula pattern (e.g. H2O, C6H12O6, H2SO4)
        if not has_fraction_bar and not has_calculus_or_trig and not has_math_equality:
            crop_compact = "".join(box_words).strip()
            chem_candidates = list(box_words) + ([crop_compact] if crop_compact else [])
            for c in chem_candidates:
                if ChemistryRecognizer.is_chemical_formula(c):
                    return RegionType.CHEM_FORMULA, 0.95
                normalized_c = re.sub(r"([A-Z][a-z]?)0(\d+)", r"\g<1>O\2", c)
                if normalized_c != c and ChemistryRecognizer.is_chemical_formula(normalized_c):
                    return RegionType.CHEM_FORMULA, 0.95

        # 2. Any crop with a detected fraction bar without prose words is guaranteed to be math!
        if has_fraction_bar and prose_word_count == 0:
            return RegionType.MATH, 0.98

        # 3. Any crop with radical/square root lines, integral, or summation:
        if (any(c in crop_text for c in ["√", "∫", "∑", "∏"]) or "sqrt" in crop_text.lower()) and prose_word_count <= 1:
            return RegionType.MATH, 0.98

        # 4. Check prose text: sentences containing English prose words without math formulas/functions
        if prose_word_count >= 1 and not has_fraction_bar and not has_math_functions and "√" not in crop_text:
            return RegionType.TEXT, 0.96

        # Check for option label with prose: e.g. standalone '(d) none of these' without math functions
        if any(w in clean_words for w in ["none", "these", "neither", "all", "true", "false"]) and not has_math_functions and not has_fraction_bar and not has_math_equality:
            return RegionType.TEXT, 0.98

        # 5. Any crop with mathematical equality/relations or functions is MATH (when not a prose sentence)
        if has_math_equality or has_math_functions or has_fraction_bar:
            return RegionType.MATH, 0.98

        if math_symbol_hits >= 1 and prose_word_count == 0:
            return RegionType.MATH, 0.95

        if prose_word_count >= 1:
            return RegionType.TEXT, 0.95

        # 6. Check for Table: requires a true 2D grid with multiple horizontal AND vertical lines
        h_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (30, 1))
        v_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (1, 30))
        h_lines = cv2.morphologyEx(bin_inv, cv2.MORPH_OPEN, h_kernel)
        v_lines = cv2.morphologyEx(bin_inv, cv2.MORPH_OPEN, v_kernel)
        table_grid = cv2.bitwise_and(h_lines, v_lines)
        h_proj = np.sum(h_lines > 0, axis=1)
        v_proj = np.sum(v_lines > 0, axis=0)
        num_h_lines = len([y for y in range(1, len(h_proj)) if h_proj[y] > 40 and h_proj[y - 1] <= 40])
        num_v_lines = len([x for x in range(1, len(v_proj)) if v_proj[x] > 40 and v_proj[x - 1] <= 40])
        if num_h_lines >= 2 and num_v_lines >= 2 and np.sum(table_grid > 0) > 300 and not has_math_equality:
            return RegionType.TABLE, 0.90


        # 4. Check for Chemical Structure (Molecular Diagram):
        # Must have skeletal bond lines AND 2D aspect ratio, without math operators
        lines = cv2.HoughLinesP(bin_inv, 1, np.pi / 180, threshold=20, minLineLength=18, maxLineGap=5)
        diagonal_lines = 0
        bond_lines = 0
        if lines is not None:
            for l in lines:
                pts = np.squeeze(l)
                x1, y1, x2, y2 = int(pts[0]), int(pts[1]), int(pts[2]), int(pts[3])
                dx, dy = abs(x2 - x1), abs(y2 - y1)
                length = (dx**2 + dy**2)**0.5
                if length >= 18:
                    bond_lines += 1
                if dx > 8 and dy > 8:
                    diagonal_lines += 1

        aspect_ratio = cw / ch if ch > 0 else 1.0
        is_chemical_diagram_shape = 0.30 <= aspect_ratio <= 6.0 and ch > 30 and cw > 30
        has_no_math_symbols = (
            math_symbol_hits == 0
            and not has_math_equality
            and not has_fraction_bar
            and not any(c in crop_text for c in "=+-*/×÷±≠≤≥≈∑∫∏√^")
        )

        chem_atom_hits = sum(1 for w in box_words if w.upper() in {"C", "O", "N", "H", "S", "P", "CL", "BR", "OH", "CH3", "NH2"})
        is_chem_structure = (
            is_chemical_diagram_shape
            and has_no_math_symbols
            and (
                (diagonal_lines >= 3 and len(box_words) <= 3 and cw > 35 and ch > 35)
                or (chem_atom_hits >= 1 and bond_lines >= 1 and len(box_words) <= 4)
            )
        )

        if is_chem_structure:
            return RegionType.CHEM_STRUCTURE, 0.93

        # 5. Check for normal prose text vs short math expressions:
        prose_word_count = sum(1 for w in box_words if len(w) >= 3 and not any(c in MATH_CHARS for c in w))
        if prose_word_count >= 3 and not has_math_equality and not has_fraction_bar:
            return RegionType.TEXT, 0.95

        if len(box_words) <= 5 and (math_symbol_hits > 0 or var_hits >= 1 or digits > 0):
            return RegionType.MATH, 0.88

        if len(crop_text) > 0:
            return RegionType.TEXT, 0.85

        # 7. Fallback for unrecognized ink (Tesseract found 0 words):
        white_pixel_ratio = np.sum(bin_inv > 0) / (cw * ch) if (cw * ch) > 0 else 0
        if white_pixel_ratio > 0.005:
            # If only 1 box in document or horizontal formula strip (aspect ratio >= 1.0),
            # it is almost always a math equation that Tesseract couldn't parse
            if total_boxes == 1 or aspect_ratio >= 1.0:
                return RegionType.MATH, 0.90
            return RegionType.DIAGRAM, 0.70

        return RegionType.UNKNOWN, 0.50
