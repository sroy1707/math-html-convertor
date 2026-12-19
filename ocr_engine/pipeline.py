"""
Unified Scientific Document Recognition Pipeline.
Coordinates layout detection, mathematics recognition, chemistry recognition,
and text OCR into a structured document representation with export formats.
"""

from __future__ import annotations
import os
import logging
import re
from typing import List, Dict, Any, Optional, Union
import cv2
import numpy as np
from PIL import Image

from .base import (
    BoundingBox,
    RegionType,
    RecognizedRegion,
    DocumentBlock,
    StructuredDocument,
    ScanRegion,
    ScanResult,
)
from .preprocessor import (
    ensure_cv2_image,
    to_pil_image,
    image_to_base64,
    ImagePreprocessor,
)
from .layout import LayoutDetector
from .text_recognizer import TextRecognizer
from .math_recognizer import MathRecognizer
from .chem_recognizer import ChemistryRecognizer
from .pdf_processor import PDFProcessor
from .latex_validator import LatexValidator
from .fallback_provider import get_fallback_provider

logger = logging.getLogger(__name__)



class ScientificOCRPipeline:
    def __init__(self, device: Optional[str] = None):
        self.device = device or os.environ.get("DEVICE", "auto")
        self.layout_detector = LayoutDetector()
        self.text_recognizer = TextRecognizer()
        # Recognizers are lazy-loaded on first use
        self._math_recognizer: Optional[MathRecognizer] = None
        self._chem_recognizer: Optional[ChemistryRecognizer] = None

    @property
    def math_recognizer(self) -> MathRecognizer:
        if self._math_recognizer is None:
            self._math_recognizer = MathRecognizer.get_shared_instance(device=self.device)
        return self._math_recognizer

    @property
    def chem_recognizer(self) -> ChemistryRecognizer:
        if self._chem_recognizer is None:
            self._chem_recognizer = ChemistryRecognizer()
        return self._chem_recognizer

    @property
    def fallback_provider(self):
        if not hasattr(self, "_fallback_provider") or self._fallback_provider is None:
            self._fallback_provider = get_fallback_provider()
        return self._fallback_provider

    def scan(
        self,
        image_or_pdf: Union[Image.Image, np.ndarray, str, bytes],
        deskew: bool = True,
        remove_shadows: bool = True,
        page_index: int = 0,
    ) -> ScanResult:
        """
        High-performance modular scanning pipeline:
        1. Preprocess: grayscale, denoise, deskew, adaptive threshold, upscale, crop whitespace
        2. Classify/segment: detect regions (math / text / chemistry / structure)
        3. Recognize: run dedicated model per region
        4. Post-process: normalize LaTeX (\ce{}, balanced braces, \left/\right, aligned)
        5. Validate: KaTeX compatibility check and auto-repair
        6. Return: ScanResult({ latex, type, confidence, regions, warnings })
        """
        warnings: List[str] = []

        # 1. Handle PDF vs Image
        if PDFProcessor.is_pdf(image_or_pdf):
            pages = PDFProcessor.render_pdf_to_images(image_or_pdf, max_pages=page_index + 1)
            if not pages:
                raise ValueError("Could not extract any pages from PDF")
            selected_page = pages[min(page_index, len(pages) - 1)]
            raw_cv = ensure_cv2_image(selected_page)
        else:
            raw_cv = ensure_cv2_image(image_or_pdf)

        # 2. Preprocessing
        prep_img = ImagePreprocessor.preprocess_scanner_image(
            raw_cv,
            deskew_enabled=deskew,
            remove_shadows=remove_shadows,
            upscale_small=True,
        )
        h, w = prep_img.shape[:2]

        # 3. Classify and Segment
        detected = self.layout_detector.detect_regions(prep_img)
        if not detected:
            # Fallback: Treat whole preprocessed image as a single region
            detected = [(BoundingBox(0, 0, w, h), RegionType.MATH, 0.90)]

        # 3b. Use local vikp/texify on the clean original image for math-only / formula-sheet scans
        texify_regions = self._try_texify_math_document(raw_cv, detected)
        if texify_regions is not None:
            raw_h, raw_w = raw_cv.shape[:2]
            scan_regions = [
                ScanRegion(
                    bbox=[0, 0, raw_w, raw_h],
                    type=r.type.value if isinstance(r.type, RegionType) else str(r.type),
                    latex=r.latex or r.content or "",
                    confidence=float(r.confidence),
                )
                for r in texify_regions
            ]
            combined = "\n".join(r.latex or r.content or "" for r in texify_regions if (r.latex or r.content))
            return ScanResult(
                latex=combined,
                type="math",
                confidence=0.95,
                regions=scan_regions,
                warnings=warnings,
                plain_text=combined,
            )

        # 4. Recognize per region
        scan_regions: List[ScanRegion] = []
        region_types: List[str] = []
        confidences: List[float] = []
        collected_latex: List[str] = []
        collected_plain: List[str] = []
        extracted_smiles: Optional[str] = None

        for box, rtype, det_conf in detected:
            region = self._recognize_single_region(prep_img, box, rtype)
            latex_val = region.latex or region.content or ""

            # Post-process per region
            norm_latex = LatexValidator.normalize_latex(latex_val, wrap_multiline=False)

            # Confidence check
            conf = float(region.confidence) if region.confidence is not None else det_conf
            if conf < 0.60:
                warnings.append(f"Low confidence ({round(conf, 2)}) in region at {box.to_list()}")

            confidences.append(conf)
            type_str = rtype.value if isinstance(rtype, RegionType) else str(rtype)
            region_types.append(type_str)

            if region.smiles and not extracted_smiles:
                extracted_smiles = region.smiles

            scan_regions.append(
                ScanRegion(
                    bbox=box.to_list(),
                    type=type_str,
                    latex=norm_latex,
                    confidence=conf,
                )
            )

            if norm_latex:
                collected_latex.append(norm_latex)
            if region.content:
                collected_plain.append(region.content)

        # 5. Composite LaTeX assembly & validation
        if not collected_latex:
            composite_latex = ""
        elif len(collected_latex) == 1:
            composite_latex = collected_latex[0]
        else:
            # Multi-line / multi-equation: wrap in aligned if equations
            if all(t in (RegionType.MATH.value, RegionType.CHEM_FORMULA.value) for t in region_types):
                composite_latex = LatexValidator.wrap_multiline_aligned("\n".join(collected_latex))
            else:
                composite_latex = "\n\n".join(collected_latex)

        # 6. Syntax validation & auto-repair
        validation = LatexValidator.validate_latex(composite_latex)
        repaired_latex = validation["repaired_latex"]
        for w_msg in validation["warnings"]:
            warnings.append(w_msg)

        # Overall type classification
        if any(t in (RegionType.CHEM_STRUCTURE.value, RegionType.CHEM_FORMULA.value) for t in region_types):
            overall_type = "chemistry"
        elif all(t == RegionType.TEXT.value for t in region_types):
            overall_type = "text"
        else:
            overall_type = "math"

        overall_conf = sum(confidences) / max(len(confidences), 1)

        # Pluggable fallback check (if configured and enabled)
        if self.fallback_provider.is_enabled() and overall_conf < 0.50:
            try:
                _, buf = cv2.imencode(".png", prep_img)
                fallback_res = self.fallback_provider.recognize_image(buf.tobytes(), target_hint=overall_type)
                if fallback_res:
                    repaired_latex = fallback_res
                    warnings.append("Applied fallback provider recognition")
                    overall_conf = 0.85
            except Exception as fb_err:
                logger.debug(f"Fallback provider attempt failed: {fb_err}")

        return ScanResult(
            latex=repaired_latex,
            type=overall_type,
            confidence=round(overall_conf, 3),
            regions=scan_regions,
            warnings=warnings,
            smiles=extracted_smiles,
            plain_text="\n\n".join(collected_plain),
        )


    def process_crop(
        self,
        crop_image: Union[Image.Image, np.ndarray, str, bytes],
        target_type: str = "auto",
        bbox: Optional[List[int]] = None
    ) -> RecognizedRegion:
        """Processes a single user-specified crop directly."""
        cv_img = ensure_cv2_image(crop_image)
        h, w = cv_img.shape[:2]
        b = BoundingBox.from_list(bbox) if bbox else BoundingBox(0, 0, w, h)

        if target_type == "math":
            # Guard against crops containing prose words (e.g. question sentences)
            regions = self.layout_detector.detect_regions(cv_img)
            if regions and any(r[1] == RegionType.TEXT for r in regions):
                return self.text_recognizer.recognize(cv_img, bbox=b)
            return self.math_recognizer.recognize(cv_img, bbox=b)
        elif target_type in ("chemistry", "chem_structure", "chem_formula"):
            return self.chem_recognizer.recognize(cv_img, bbox=b)
        elif target_type == "text":
            return self.text_recognizer.recognize(cv_img, bbox=b)
        else:
            # Auto-detect using layout detector
            regions = self.layout_detector.detect_regions(cv_img)
            if regions:
                detected_box, rtype, _ = regions[0]
                return self._recognize_single_region(cv_img, detected_box, rtype)
            return self.text_recognizer.recognize(cv_img, bbox=b)

    def _recognize_single_region(
        self, doc_img: np.ndarray, box: BoundingBox, rtype: RegionType
    ) -> RecognizedRegion:
        """Dispatches crop to the appropriate dedicated recognizer."""
        crop = doc_img[box.y1:box.y2, box.x1:box.x2]
        # Include base64 preview of the crop for frontend inspector
        crop_b64 = image_to_base64(crop)

        try:
            if rtype == RegionType.MATH:
                # Use raw pytesseract plain text ONLY as a lightweight chemistry check
                # (do NOT invoke text_recognizer.recognize(), which recursively calls math_recognizer
                #  and can insert fake arrows/\ce{} wrappers that confuse chemistry detection).
                txt_cand = ""
                try:
                    import pytesseract
                    txt_cand = pytesseract.image_to_string(
                        to_pil_image(crop), config="--psm 6"
                    ).strip()
                except Exception:
                    txt_cand = ""

                from .chem_recognizer import ChemistryRecognizer
                has_math_hint = any(
                    k in txt_cand.lower()
                    for k in ("sin", "cos", "tan", "cot", "sec", "csc", "cosec", "dx", "dy", "dt", "sqrt", "lim", "log", "ln", "|x|")
                )
                if not has_math_hint and ChemistryRecognizer.is_chemical_reaction(txt_cand):
                    region = self.chem_recognizer.recognize_reaction(txt_cand, bbox=box)
                elif not has_math_hint and ChemistryRecognizer.is_chemical_formula(txt_cand) and not any(v in txt_cand for v in "xyzf"):
                    region = self.chem_recognizer.recognize_formula(txt_cand, bbox=box)
                else:
                    region = self.math_recognizer.recognize(crop, bbox=box)
                    # If math recognition produced nothing or has very low confidence, fall back to text-to-math
                    if (not region.latex or region.status == "failed" or region.confidence < 0.35) and txt_cand:
                        converted = self.math_recognizer.convert_text_to_math_latex(txt_cand)
                        if converted:
                            region = RecognizedRegion(
                                bbox=box,
                                type=RegionType.MATH,
                                confidence=0.75,
                                content=txt_cand,
                                latex=self.math_recognizer.clean_latex(converted),
                                status="success"
                            )
            elif rtype in (RegionType.CHEM_STRUCTURE, RegionType.CHEM_FORMULA):
                region = self.chem_recognizer.recognize(crop, bbox=box)
            elif rtype == RegionType.TABLE:
                # Tables can be processed with text OCR preserving cells
                region = self.text_recognizer.recognize(crop, bbox=box)
                region.type = RegionType.TABLE
            else:
                region = self.text_recognizer.recognize(crop, bbox=box)
                # If text recognizer produced nothing, fall back to math recognizer
                if not region.content or region.status == "failed":
                    math_reg = self.math_recognizer.recognize(crop, bbox=box)
                    if math_reg.latex:
                        region = math_reg

            # Safeguard: if pure math region has no latex, convert it
            if not region.latex and region.content and region.type == RegionType.MATH:
                has_math = any(c in region.content for c in ["=", "≠", "≤", "≥", "±", "×", "÷"]) or "/" in region.content or "^" in region.content
                if has_math:
                    converted = self.math_recognizer.convert_text_to_math_latex(region.content)
                    if converted:
                        region.latex = self.math_recognizer.clean_latex(converted)
        except Exception as e:
            logger.error(f"Region recognition failed for {rtype}: {e}")
            region = RecognizedRegion(
                bbox=box,
                type=rtype,
                confidence=0.0,
                content="",
                status="failed",
                message=str(e),
            )

        region.raw_crop_base64 = crop_b64
        return region

    def _try_texify_math_document(self, cv_img: np.ndarray, detected_regions: list) -> Optional[List[RecognizedRegion]]:
        """
        When a page/screenshot contains only math (single equation or multi-line formula sheet),
        uses the free local vikp/texify model once on the full image for much higher accuracy
        than slicing lines into pix2tex.
        """
        if os.environ.get("DISABLE_TEXIFY", "").lower() in ("1", "true", "yes"):
            return None
        if not detected_regions:
            return None
        if any(rtype in (RegionType.CHEM_STRUCTURE, RegionType.CHEM_FORMULA, RegionType.TABLE) for _, rtype, _ in detected_regions):
            return None

        has_math_region = any(rtype == RegionType.MATH for _, rtype, _ in detected_regions)
        if not has_math_region:
            # Also use Texify for mixed prose+math images (e.g. MCQ math questions) that layout
            # classified as TEXT, while keeping pure-text images fast via Tesseract.
            try:
                import pytesseract
                raw_txt = pytesseract.image_to_string(to_pil_image(cv_img), config="--psm 6")
                has_math_hints = bool(
                    re.search(r"(?:sin|cos|tan|cot|sec|csc|cosec|log|ln|lim|sqrt|frac|theta|alpha|beta|gamma|pi)", raw_txt, re.I)
                    or any(ch in raw_txt for ch in ("=", "^", "_", "√", "∫", "∑", "≤", "≥", "≠", "±", "∈", "θ", "π", "α", "β"))
                )
                if not has_math_hints:
                    return None
            except Exception:
                return None

        try:
            from .texify_recognizer import TexifyRecognizer

            texify = TexifyRecognizer.get_shared_instance()
            raw_out = texify.recognize(cv_img).strip()
            if not raw_out:
                return None

            h, w = cv_img.shape[:2]
            full_box = BoundingBox(0, 0, w, h)
            lines = [ln.strip() for ln in raw_out.splitlines() if ln.strip()]
            results: List[RecognizedRegion] = []

            for line in lines:
                # Strip Markdown heading prefixes (#, ##, ###) emitted by Texify on large text
                line = re.sub(r"^#{1,6}\s+", "", line).strip()
                if not line:
                    continue

                # Replace leading markdown bullet "* " with a clean bullet dot for visual display
                is_bullet = bool(re.match(r"^[-*•]\s+", line))
                clean_line = re.sub(r"^[-*•]\s+", "• ", line) if is_bullet else line

                # Single display/inline-only equation line: $$...$$, \[...\], or standalone $...$
                m_dd = re.match(r"^\$\$([\s\S]+?)\$\$$", line)
                m_br = re.match(r"^\\\[([\s\S]+?)\\\]$", line)
                m_sd = re.match(r"^\$([^$]+)\$$", line)
                if m_dd or m_br or m_sd:
                    inner = (m_dd or m_br or m_sd).group(1).strip()
                    results.append(
                        RecognizedRegion(
                            bbox=full_box,
                            type=RegionType.MATH,
                            confidence=0.95,
                            content=f"$${inner}$$",
                            latex=inner,
                            status="success",
                            metadata={"engine": "texify"},
                        )
                    )
                elif "$" in clean_line or is_bullet:
                    # Mixed prose/bullet + inline math ($...$)
                    results.append(
                        RecognizedRegion(
                            bbox=full_box,
                            type=RegionType.TEXT,
                            confidence=0.95,
                            content=clean_line,
                            latex="",
                            status="success",
                            metadata={"engine": "texify"},
                        )
                    )
                else:
                    # Do NOT turn plain prose lines into math equations
                    math_words = {
                        "sin", "cos", "tan", "cot", "sec", "csc", "cosec", "arcsin", "arccos", "arctan",
                        "sinh", "cosh", "tanh", "log", "ln", "lim", "max", "min", "sup", "inf",
                        "det", "dim", "gcd", "exp", "dx", "dy", "dt", "dz", "dr", "mod",
                    }
                    stripped_cmds = re.sub(r"\\[a-zA-Z]+", " ", clean_line)
                    prose_tokens = [
                        w for w in re.findall(r"[A-Za-z]{2,}", stripped_cmds)
                        if w.lower() not in math_words
                    ]
                    has_math_syntax = bool(
                        re.search(r"\\[a-zA-Z]+", clean_line)
                        or any(op in clean_line for op in ("=", "^", "_", "<", ">", "±", "≤", "≥", "≠", "√", "∫", "∑"))
                    )
                    if prose_tokens or not has_math_syntax:
                        results.append(
                            RecognizedRegion(
                                bbox=full_box,
                                type=RegionType.TEXT,
                                confidence=0.95,
                                content=clean_line,
                                latex="",
                                status="success",
                                metadata={"engine": "texify"},
                            )
                        )
                    else:
                        results.append(
                            RecognizedRegion(
                                bbox=full_box,
                                type=RegionType.MATH,
                                confidence=0.93,
                                content=f"$${clean_line}$$",
                                latex=clean_line,
                                status="success",
                                metadata={"engine": "texify"},
                            )
                        )
            return results if results else None
        except Exception as exc:
            logger.warning(f"Texify full-image recognition skipped ({exc}); using per-region pipeline.")
            return None

    def process_image(
        self,
        image_source: Union[Image.Image, np.ndarray, str, bytes],
        deskew: bool = True
    ) -> StructuredDocument:
        """
        Executes end-to-end scientific recognition on a single image.
        """
        cv_img = ensure_cv2_image(image_source)

        if deskew:
            cv_img, _ = ImagePreprocessor.deskew(cv_img)

        # 1. Detect layout regions
        detected_regions = self.layout_detector.detect_regions(cv_img)

        # Fallback if no layout regions detected: treat ink bounding box or full image as candidate region
        if not detected_regions:
            h, w = cv_img.shape[:2]
            gray = ImagePreprocessor.to_grayscale(cv_img)
            _, bin_inv = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
            pts = cv2.findNonZero(bin_inv)
            if pts is not None:
                ix, iy, iw, ih = cv2.boundingRect(pts)
                margin = 8
                x1 = max(0, ix - margin)
                y1 = max(0, iy - margin)
                x2 = min(w, ix + iw + margin)
                y2 = min(h, iy + ih + margin)
                ink_box = BoundingBox(x1, y1, x2, y2)
            else:
                ink_box = BoundingBox(0, 0, w, h)
            detected_regions = [(ink_box, RegionType.MATH, 0.90)]

        recognized_regions: List[RecognizedRegion] = []
        blocks: List[DocumentBlock] = []

        # 2. Try unified local Texify model first for math/formula-sheet images
        texify_regions = self._try_texify_math_document(cv_img, detected_regions)
        if texify_regions is not None:
            recognized_regions = texify_regions
        else:
            # Per-region fallback (handles chemistry structures/reactions/tables or when Texify unavailable)
            for box, rtype, _ in detected_regions:
                region = self._recognize_single_region(cv_img, box, rtype)
                recognized_regions.append(region)

        for region in recognized_regions:
            # Build DocumentBlock representation
            block = DocumentBlock(
                type=region.type.value if isinstance(region.type, RegionType) else str(region.type),
                content=region.content,
                latex=region.latex,
                smiles=region.smiles,
                mol_graph=region.mol_graph,
                confidence=region.confidence,
                bbox=region.bbox.to_list(),
                status=region.status,
                message=region.message
            )
            blocks.append(block)

        # 3. Construct export documents
        markdown_doc = self._build_markdown(blocks)
        latex_doc = self._build_latex_document(blocks)
        plain_text = self._build_plain_text(blocks)

        return StructuredDocument(
            blocks=blocks,
            page_number=1,
            total_pages=1,
            markdown=markdown_doc,
            latex_document=latex_doc,
            plain_text=plain_text,
            regions=recognized_regions
        )

    def process_document(
        self,
        file_bytes_or_path: Union[bytes, str],
        dpi: int = 200,
        max_pages: Optional[int] = 10
    ) -> List[StructuredDocument]:
        """
        Processes an image or multi-page PDF document.
        Returns a list of StructuredDocument objects (one per page).
        """
        if PDFProcessor.is_pdf(file_bytes_or_path):
            pages = PDFProcessor.render_pdf_to_images(file_bytes_or_path, dpi=dpi, max_pages=max_pages)
            results: List[StructuredDocument] = []
            for i, page in enumerate(pages):
                doc = self.process_image(page)
                doc.page_number = i + 1
                doc.total_pages = len(pages)
                results.append(doc)
            return results

        # Single image
        doc = self.process_image(file_bytes_or_path)
        return [doc]

    def _build_markdown(self, blocks: List[DocumentBlock]) -> str:
        lines: List[str] = []
        i = 0
        while i < len(blocks):
            b = blocks[i]
            opt_content = b.latex or b.content or ""
            m_opt = re.match(r"^\s*(\([a-dA-D1-4@©]\)|[a-dA-D1-4][\.\)])\s*(.*)$", opt_content)

            if m_opt:
                label = m_opt.group(1)
                math_part = m_opt.group(2).strip()
                if math_part.startswith("$$") and math_part.endswith("$$"):
                    math_part = math_part[2:-2].strip()
                elif math_part.startswith("$") and math_part.endswith("$"):
                    math_part = math_part[1:-1].strip()
                formatted_cur = f"{label} ${math_part}$" if math_part else label

                # Pair with next option if on the same horizontal row
                if i + 1 < len(blocks) and b.bbox and blocks[i + 1].bbox:
                    next_b = blocks[i + 1]
                    next_content = next_b.latex or next_b.content or ""
                    m_next = re.match(r"^\s*(\([a-dA-D1-4@©]\)|[a-dA-D1-4][\.\)])\s*(.*)$", next_content)
                    b_y1, b_y2 = b.bbox[1], b.bbox[3]
                    nb_y1, nb_y2 = next_b.bbox[1], next_b.bbox[3]
                    y_overlap = min(b_y2, nb_y2) - max(b_y1, nb_y1)
                    min_h = min(b_y2 - b_y1, nb_y2 - nb_y1)
                    if m_next and min_h > 0 and (y_overlap / min_h > 0.40):
                        n_label = m_next.group(1)
                        n_math = m_next.group(2).strip()
                        if n_math.startswith("$$") and n_math.endswith("$$"):
                            n_math = n_math[2:-2].strip()
                        elif n_math.startswith("$") and n_math.endswith("$"):
                            n_math = n_math[1:-1].strip()
                        formatted_next = f"{n_label} ${n_math}$" if n_math else n_label
                        lines.append(f"{formatted_cur} \\qquad {formatted_next}")
                        i += 2
                        continue

                lines.append(formatted_cur)
                i += 1
                continue

            if b.type == RegionType.MATH.value and b.latex:
                lines.append(f"\n$$\n{b.latex}\n$$\n")
            elif b.type == RegionType.CHEM_STRUCTURE.value and b.smiles:
                lines.append(f"\n**Chemical Structure (SMILES):** `{b.smiles}`\n")
            elif b.type == RegionType.CHEM_FORMULA.value:
                lines.append(f"{b.content or b.latex or ''}")
            else:
                if b.content:
                    lines.append(b.content)
            i += 1

        return "\n\n".join(lines).strip()

    def _build_latex_document(self, blocks: List[DocumentBlock]) -> str:
        parts: List[str] = [
            r"\documentclass{article}",
            r"\usepackage{amsmath}",
            r"\usepackage{amssymb}",
            r"\usepackage{chemformula}",
            r"\begin{document}",
        ]
        for b in blocks:
            if b.type == RegionType.MATH.value and b.latex:
                parts.append(r"\begin{equation}")
                parts.append(b.latex)
                parts.append(r"\end{equation}")
            elif b.type == RegionType.CHEM_STRUCTURE.value and b.smiles:
                parts.append(f"% Chemical Structure: SMILES {b.smiles}")
            elif b.type == RegionType.CHEM_FORMULA.value and b.latex:
                parts.append(f"${b.latex}$")
            else:
                if b.content:
                    # Escape special TeX characters roughly
                    text = b.content.replace("&", r"\&").replace("%", r"\%").replace("_", r"\_")
                    parts.append(f"\n{text}\n")
        parts.append(r"\end{document}")
        return "\n".join(parts)

    def _build_plain_text(self, blocks: List[DocumentBlock]) -> str:
        lines: List[str] = []
        for b in blocks:
            if b.content:
                lines.append(b.content)
            elif b.latex:
                lines.append(b.latex)
            elif b.smiles:
                lines.append(f"[SMILES: {b.smiles}]")
        return "\n\n".join(lines).strip()
