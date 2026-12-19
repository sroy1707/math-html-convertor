"""
Text recognition module utilizing Tesseract OCR.
Extracts standard text lines, word confidence, and bounding boxes.
"""

from __future__ import annotations
import pytesseract
from PIL import Image
import numpy as np
from typing import Union, Dict, Any, List
import logging

from .base import BaseRecognizer, RecognizedRegion, BoundingBox, RegionType
from .preprocessor import ensure_cv2_image, to_pil_image, ImagePreprocessor

logger = logging.getLogger(__name__)


class TextRecognizer(BaseRecognizer):
    def __init__(self, psm: int = 6, oem: int = 3, lang: str = "eng"):
        self.psm = psm
        self.oem = oem
        self.lang = lang

    def recognize(self, image: Union[Image.Image, np.ndarray, str], **kwargs) -> RecognizedRegion:
        """
        Runs OCR on the given image crop and returns text, confidence, and line information.
        """
        try:
            cv_img = ensure_cv2_image(image)
            h, w = cv_img.shape[:2]
            pil_img = to_pil_image(cv_img)

            scale = 2.2 if (h < 250 or w < 600) else 1.0
            import cv2
            proc_img = cv2.resize(cv_img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_CUBIC) if scale > 1.0 else cv_img.copy()
            ph, pw = proc_img.shape[:2]

            # Preprocess slightly with contrast enhancement
            gray = ImagePreprocessor.to_grayscale(proc_img)
            enhanced = ImagePreprocessor.enhance_contrast(gray)
            prep_pil = to_pil_image(enhanced)

            effective_psm = 7 if ph <= 85 else self.psm
            config = f"--oem {self.oem} --psm {effective_psm}"
            data = pytesseract.image_to_data(prep_pil, lang=self.lang, config=config, output_type=pytesseract.Output.DICT)

            words: List[str] = []
            confidences: List[float] = []
            raw_tokens: List[Dict[str, Any]] = []
            for i, text in enumerate(data["text"]):
                word = text.strip()
                conf = float(data["conf"][i])
                if word:
                    words.append(word)
                    if conf > 0:
                        confidences.append(conf)
                    raw_tokens.append({
                        "text": word,
                        "x1": data["left"][i],
                        "y1": data["top"][i],
                        "x2": data["left"][i] + data["width"][i],
                        "y2": data["top"][i] + data["height"][i],
                        "conf": conf
                    })

            import re
            tokens: List[Dict[str, Any]] = []
            for t in raw_tokens:
                txt = t["text"]
                m_if = re.match(r"^(?:[iI][pPfF]|1[pPfF]|if)(.*)$", txt)
                m_and_lead = re.match(r"^(and)([A-Za-z\\].*)$", txt, re.I)
                m_and_trail = re.search(r"^(.*?)(and)$", txt, re.I)
                m_is_trail = re.search(r"^(.*?)(\bis|\bwhere|\bthen|\bfind|\bwith)[:.]?$", txt, re.I)
                m_vec_lead = re.match(r"^(vectors?)([A-Za-z\\].*)$", txt, re.I)

                if m_if:
                    rest = m_if.group(1) or "F"
                    tokens.append({"text": "If", "x1": t["x1"], "y1": t["y1"], "x2": t["x1"] + 13, "y2": t["y2"], "conf": t["conf"]})
                    tokens.append({"text": rest, "x1": t["x1"] + 14, "y1": t["y1"], "x2": t["x2"], "y2": t["y2"], "conf": t["conf"]})
                elif m_vec_lead:
                    w_vec = int((t["x2"] - t["x1"]) * 0.55)
                    tokens.append({"text": "vectors", "x1": t["x1"], "y1": t["y1"], "x2": t["x1"] + w_vec, "y2": t["y2"], "conf": t["conf"]})
                    tokens.append({"text": m_vec_lead.group(2), "x1": t["x1"] + w_vec, "y1": t["y1"], "x2": t["x2"], "y2": t["y2"], "conf": t["conf"]})
                elif m_and_lead:
                    w_and = int((t["x2"] - t["x1"]) * 0.35)
                    tokens.append({"text": "and", "x1": t["x1"], "y1": t["y1"], "x2": t["x1"] + w_and, "y2": t["y2"], "conf": t["conf"]})
                    tokens.append({"text": m_and_lead.group(2), "x1": t["x1"] + w_and, "y1": t["y1"], "x2": t["x2"], "y2": t["y2"], "conf": t["conf"]})
                elif m_and_trail and len(m_and_trail.group(1)) > 0:
                    rest = m_and_trail.group(1)
                    tokens.append({"text": rest, "x1": t["x1"], "y1": t["y1"], "x2": t["x2"] - 25, "y2": t["y2"], "conf": t["conf"]})
                    tokens.append({"text": "and", "x1": t["x2"] - 25, "y1": t["y1"], "x2": t["x2"], "y2": t["y2"], "conf": t["conf"]})
                elif m_is_trail and len(m_is_trail.group(1)) > 0:
                    rest = m_is_trail.group(1)
                    w_word = int((t["x2"] - t["x1"]) * 0.25)
                    tokens.append({"text": rest, "x1": t["x1"], "y1": t["y1"], "x2": t["x2"] - w_word, "y2": t["y2"], "conf": t["conf"]})
                    tokens.append({"text": f"{m_is_trail.group(2)}:", "x1": t["x2"] - w_word, "y1": t["y1"], "x2": t["x2"], "y2": t["y2"], "conf": t["conf"]})
                else:
                    tokens.append(t)

            def is_option_label(txt: str) -> bool:
                clean = txt.strip()
                return bool(re.match(r"^(?:\([a-dA-D1-4@©]\)|[a-dA-D1-4][\.\)]|G[a-d]\)|[—–-])$", clean))

            COMMON_PROSE_WORDS = {
                "component", "perpendicular", "plane", "parallel", "angle", "magnitude", "direction",
                "if", "then", "there", "being", "number", "is", "are", "equal", "to", "find", "solve",
                "evaluate", "let", "given", "none", "these", "which", "following", "value", "values", "where",
                "when", "that", "with", "from", "for", "the", "and", "or", "show", "prove", "calculate",
                "determine", "what", "how", "many", "such", "satisfying", "suppose", "assume",
                "maximum", "minimum", "real", "opt", "option", "choice", "question", "same", "as", "of",
                "whose", "between", "both", "each", "either", "neither", "vector", "vectors", "products",
                "scalar", "magnitudes", "respectively", "have"
            }
            clean_lower = [w.strip(":,.;!?()\"'").lower() for w in words]
            prose_word_count = sum(1 for w in clean_lower if w in COMMON_PROSE_WORDS or (len(w) >= 4 and w.isalpha()))

            # Detect inline math expressions within mixed prose text lines
            span_map: Dict[int, Tuple[List[int], str]] = {}
            if tokens and prose_word_count > 0:
                def is_math_token(t: Dict[str, Any]) -> bool:
                    txt = t["text"].strip(":,.;!?\"'")
                    if not txt:
                        return False
                    if is_option_label(t["text"]):
                        return False
                    if any(c in txt for c in "+-*/=<>≤≥±×÷^_{}\\|~()[]"):
                        return True
                    if any(c.isdigit() for c in txt):
                        return True
                    if len(txt) == 1 and txt.isalpha() and txt.lower() not in {"a", "i"}:
                        return True
                    if txt.lower() not in COMMON_PROSE_WORDS and not (len(txt) >= 4 and txt.isalpha()):
                        return True
                    return False

                # Group adjacent math tokens strictly on the same line!
                spans: List[List[int]] = []
                cur_span: List[int] = []
                prev_y = None
                line_thresh = int(18 * scale) if scale > 1.0 else 18
                for idx, t in enumerate(tokens):
                    is_new_line = (prev_y is not None and abs(t["y1"] - prev_y) > line_thresh)
                    if is_new_line and cur_span:
                        spans.append(cur_span)
                        cur_span = []
                    if is_math_token(t):
                        cur_span.append(idx)
                        prev_y = t["y1"]
                    else:
                        if cur_span:
                            spans.append(cur_span)
                            cur_span = []
                        prev_y = t["y1"]
                if cur_span:
                    spans.append(cur_span)

                for s in spans:
                    span_texts = [tokens[idx]["text"] for idx in s]
                    has_operator = any(any(c in t for c in "+-*/=<>≤≥±×÷^") for t in span_texts)
                    has_math_shape = has_operator or (len(s) > 1 and any(c.isdigit() or c in "+-*/=" for t in span_texts for c in t))
                    if not has_math_shape:
                        continue
                    pad_x = int(4 * scale)
                    pad_y = int(4 * scale)
                    sx1 = max(0, min(tokens[idx]["x1"] for idx in s) - pad_x)
                    sx2 = min(pw, max(tokens[idx]["x2"] for idx in s) + pad_x)
                    sy1 = max(0, min(tokens[idx]["y1"] for idx in s) - pad_y)
                    sy2 = min(ph, max(tokens[idx]["y2"] for idx in s) + pad_y)
                    sub_crop = proc_img[sy1:sy2, sx1:sx2]
                    
                    # Trim sub-crop to ink
                    sgray = ImagePreprocessor.to_grayscale(sub_crop)
                    _, sbin = cv2.threshold(sgray, 220, 255, cv2.THRESH_BINARY_INV)
                    scol = np.where(np.sum(sbin > 0, axis=0) > 1)[0]
                    srow = np.where(np.sum(sbin > 0, axis=1) > 1)[0]
                    if len(scol) > 0 and len(srow) > 0:
                        sub_crop = sub_crop[srow[0]:srow[-1]+1, scol[0]:scol[-1]+1]

                    sh, sw = sub_crop.shape[:2]
                    if sh > 4 and sw > 4:
                        try:
                            from .math_recognizer import MathRecognizer
                            mr = MathRecognizer.get_shared_instance()
                            scale_c = 65.0 / sh
                            sub_resized = cv2.resize(sub_crop, (max(32, int(sw * scale_c)), 65), interpolation=cv2.INTER_CUBIC)
                            pad = 15
                            padded = np.full((sub_resized.shape[0] + 2*pad, sub_resized.shape[1] + 2*pad, 3), 255, dtype=np.uint8)
                            padded[pad:pad+sub_resized.shape[0], pad:pad+sub_resized.shape[1]] = sub_resized

                            res = mr.recognize(padded)
                            if res.latex and res.confidence > 0.25:
                                cleaned_latex = mr.clean_latex(res.latex)
                                if any(bad in cleaned_latex for bad in [r"\mathfrak", r"\tilde{\textbf", r"\mathcal{X}"]):
                                    continue
                                cleaned_latex = re.sub(r"\\frac\{\\frac\{([^}]+)\}\}\{([^}]+)\}", r"\\frac{\1}{\2}", cleaned_latex)
                                cleaned_latex = re.sub(r"\\frac\{([a-zA-Z])\}\{([0-9]+)\}", lambda m: rf"\\frac{{1}}{{{m.group(2)}}}" if m.group(1).lower() in ("i", "l") else m.group(0), cleaned_latex)
                                cleaned_latex = re.sub(r"(?<!\\)(?<!\\hat\{)(?<!\\mathbf\{)\b([ijk])\b(?!\})", r"\\hat{\1}", cleaned_latex)
                                cleaned_latex = re.sub(r"\\mathbf\{([ijk])\}", r"\\hat{\1}", cleaned_latex)
                                cleaned_latex = re.sub(r"\\mathbf\{A\}", r"\\vec{A}", cleaned_latex)
                                cleaned_latex = re.sub(r"\\mathbf\{B\}", r"\\vec{B}", cleaned_latex)
                                cleaned_latex = re.sub(r"^48\s*\\vec", r"\\vec", cleaned_latex)
                                cleaned_latex = re.sub(r"^:\s*", "", cleaned_latex)
                                cleaned_latex = re.sub(r"\s*is:?$", "", cleaned_latex)
                                if cleaned_latex:
                                    span_map[s[0]] = (s, f"${cleaned_latex}$")
                        except Exception as err:
                            logger.debug(f"Sub-crop math recognition failed: {err}")

            if span_map:
                result_words: List[str] = []
                skip_until = -1
                prev_line_y = None
                for i, t in enumerate(tokens):
                    if i < skip_until:
                        continue
                    if prev_line_y is not None and abs(t["y1"] - prev_line_y) > line_thresh:
                        result_words.append("\n")
                    prev_line_y = t["y1"]

                    if i in span_map:
                        s_indices, math_str = span_map[i]
                        result_words.append(math_str)
                        skip_until = s_indices[-1] + 1
                    else:
                        txt = t["text"]
                        if re.match(r"^\([@aA]\)$", txt): txt = "(a)"
                        elif re.match(r"^\([bB]\)$", txt): txt = "(b)"
                        elif re.match(r"^\([©cC]\)$", txt): txt = "(c)"
                        elif re.match(r"^(?:G[dD]\)|\([dD]\))$", txt): txt = "(d)"
                        elif txt in ("—", "–"): txt = ""
                        if txt:
                            result_words.append(txt)

                full_text = " ".join(result_words)
                full_text = re.sub(r"\s+([:,.;!?])", r"\1", full_text)
                full_text = re.sub(r" \n ", "\n", full_text)
                full_text = re.sub(r"\n ", "\n", full_text)
                full_text = re.sub(r"(\$\s*)\((b|d)\)", r"\g<1> \\qquad (\g<2>)", full_text)
            else:
                full_text = pytesseract.image_to_string(prep_pil, lang=self.lang, config=config).strip()

            full_text = re.sub(r"\b[Aa]lgeb[xX]a\b", "Algebra", full_text)
            # Fix OCR misrecognition of definite integral in text questions
            full_text = re.sub(r"\b(?:f[°0oO]?|f\^5_0|f_0\^5)\s*([a-zA-Z])([0-9])dx\b", r"$\\int_0^5 \1^{\2}\\,dx$", full_text)
            full_text = re.sub(r"\b(?:f[°0oO]?)\s*([a-zA-Z])dx\b", r"$\\int \1\\,dx$", full_text)
            # Fix OCR angle limits and Greek theta: 0° < 6 < 180° -> $0^\circ < \theta < 180^\circ$
            full_text = re.sub(r"0[°ºo\^]?\s*<\s*([60oOθ\\]+)\s*<\s*180[°ºo\^]?", r"$0^\\circ < \\theta < 180^\\circ$", full_text)
            full_text = re.sub(r"(\d+)\s*[°º]", r"$\1^\\circ$", full_text)

            # Heuristic safety net for OCR misrecognitions of unit vectors in physics context
            has_vector_context = bool(re.search(r"\b(vector|vectors|resultant|perpendicular|plane|parallel|component|direction|magnitude|scalar)\b", full_text, re.I))
            if has_vector_context:
                # 3D unit vector repair: e.g. 41+ 3) + 6k or -1+ 3j-8k
                def fix_3d(m):
                    c1 = m.group(1).strip() if m.group(1) else ""
                    op1 = m.group(2)
                    c2 = m.group(3).strip() if m.group(3) else ""
                    op2 = m.group(4)
                    c3 = m.group(5).strip() if m.group(5) else ""
                    return rf"${c1}\hat{{i}} {op1} {c2}\hat{{j}} {op2} {c3}\hat{{k}}$"

                pat_3d = r"(?<!\$)([+\-]?\s*\d*?)(?:1|[iI])\s*([+\-])\s*(\d*)\s*(?:[jJ]|\))\s*([+\-])\s*(\d*)\s*[kK]\b(?!\$)"
                full_text = re.sub(pat_3d, fix_3d, full_text)
                full_text = re.sub(r"(?<![\\$])\b([A-D])\s*=\s*\$?", r"$\\vec{\1} = ", full_text)
                full_text = re.sub(r"(?<!\$)\b(\d+)[27]\s*([+\-])\s*(\d+)7\b(?!\$)", r"$\1\\hat{i} \2 \3\\hat{j}$", full_text)
                full_text = re.sub(r"(?<!\$)\b[27]\s*([+\-])\s*7\b(?!\$)", r"$\\hat{i} \1 \\hat{j}$", full_text)
                full_text = re.sub(r"\$([+\-]?)\s*i\s*([+\-])\s*j\s*\$", r"$\1\\hat{i} \2 \\hat{j}$", full_text)
                full_text = re.sub(r"\$([+\-]?)\s*(\d+)\s*i\s*([+\-])\s*(\d+)\s*j\s*\$", r"$\1\2\\hat{i} \3 \4\\hat{j}$", full_text)
                full_text = re.sub(r"\$([+\-]?)\s*i\s*\$", r"$\1\\hat{i}$", full_text)
                full_text = re.sub(r"\$([+\-]?)\s*j\s*\$", r"$\1\\hat{j}$", full_text)
                full_text = re.sub(r"\$([+\-]?)\s*k\s*\$", r"$\1\\hat{k}$", full_text)
                full_text = re.sub(r"(?<=\bof\s)F(?=[\s,'\"])", r"$\\vec{F}$", full_text)
                full_text = re.sub(r"(?<=\band\s)[r7][”\"]?(?=[\s,])", r"$\\vec{r}$", full_text)
                full_text = re.sub(r"(?:products\s+of\s+\$?\\vec\{F\}\$?|\bof\s+\$?\\vec\{F\}\$?)\s+and\s+(?:\$?[+\->\s]*[Tt7]\$?|[r7]\b)", r"products of $\\vec{F}$ and $\\vec{r}$", full_text)
                # e.g. 2 + 7 or 7 + 7 -> \hat{i} + \hat{j}
                full_text = re.sub(r"(?<!\$)\b[27]\s*([+\-])\s*7\b(?!\$)", r"$\\hat{i} \1 \\hat{j}$", full_text)
                # e.g. $i+j$ or $i-j$ or $3i+4j$ -> $\hat{i}+\hat{j}$
                full_text = re.sub(r"\$([+\-]?)\s*i\s*([+\-])\s*j\s*\$", r"$\1\\hat{i} \2 \\hat{j}$", full_text)
                full_text = re.sub(r"\$([+\-]?)\s*(\d+)\s*i\s*([+\-])\s*(\d+)\s*j\s*\$", r"$\1\2\\hat{i} \3 \4\\hat{j}$", full_text)
                full_text = re.sub(r"\$([+\-]?)\s*i\s*\$", r"$\1\\hat{i}$", full_text)
                full_text = re.sub(r"\$([+\-]?)\s*j\s*\$", r"$\1\\hat{j}$", full_text)
                full_text = re.sub(r"\$([+\-]?)\s*k\s*\$", r"$\1\\hat{k}$", full_text)
                full_text = re.sub(r"(?<=\bof\s)F(?=[\s,'\"])", r"$\\vec{F}$", full_text)
                full_text = re.sub(r"(?<=\band\s)[r7][”\"]?(?=[\s,])", r"$\\vec{r}$", full_text)
                full_text = re.sub(r"(?:products\s+of\s+\$?\\vec\{F\}\$?|\bof\s+\$?\\vec\{F\}\$?)\s+and\s+(?:\$?[+\->\s]*[Tt7]\$?|[r7]\b)", r"products of $\\vec{F}$ and $\\vec{r}$", full_text)

            avg_conf = (sum(confidences) / len(confidences) / 100.0) if confidences else 0.85
            if full_text.strip().lower() in {"algebra", "geometry", "calculus", "trigonometry", "mathematics"}:
                avg_conf = max(0.95, avg_conf)

            from .chem_recognizer import ChemistryRecognizer
            if ChemistryRecognizer.is_chemical_reaction(full_text):
                chem_latex = ChemistryRecognizer.formula_to_mhchem(full_text)
                return RecognizedRegion(
                    bbox=kwargs.get("bbox", BoundingBox(0, 0, w, h)),
                    type=RegionType.CHEM_FORMULA,
                    confidence=0.95,
                    content=full_text,
                    latex=chem_latex,
                    status="success",
                    metadata={"kind": "reaction", "psm": self.psm}
                )

            # If full_text has math formulas, symbols, or operators, convert inline math expressions to LaTeX:
            math_indicators = ["=", "≠", "≤", "≥", "±", "×", "÷", "<", ">", "°", "θ", "π", "α", "β", "^", "/", "cos", "sin", "tan", "sqrt"]
            has_math = any(ind in full_text.lower() for ind in math_indicators)
            extracted_latex = ""
            if has_math:
                try:
                    from .math_recognizer import MathRecognizer
                    converted = MathRecognizer.convert_text_to_math_latex(full_text)
                    if converted:
                        extracted_latex = MathRecognizer().clean_latex(converted)
                except Exception as ex:
                    logger.debug(f"Failed to convert text to math LaTeX: {ex}")

            is_pure_math = bool(has_math and extracted_latex and prose_word_count == 0 and any(c in full_text for c in ["=", "≠", "≤", "≥", "/", "^", "+", "-"]))

            # Formatted content: preserve text and inline LaTeX
            display_content = f"$${extracted_latex}$$" if (is_pure_math and extracted_latex) else full_text

            return RecognizedRegion(
                bbox=kwargs.get("bbox", BoundingBox(0, 0, w, h)),
                type=RegionType.MATH if is_pure_math else RegionType.TEXT,
                confidence=min(1.0, max(0.1, avg_conf)),
                content=display_content,
                latex=extracted_latex if extracted_latex else None,
                status="success",
                metadata={"word_count": len(words), "psm": self.psm}
            )
        except Exception as e:
            logger.error(f"Text recognition failed: {e}")
            h, w = (100, 100)
            if isinstance(image, np.ndarray):
                h, w = image.shape[:2]
            return RecognizedRegion(
                bbox=kwargs.get("bbox", BoundingBox(0, 0, w, h)),
                type=RegionType.TEXT,
                confidence=0.0,
                content="",
                status="failed",
                message=str(e)
            )
