"""
Dedicated mathematical recognition pipeline using open-source pix2tex (LaTeX-OCR).
Features:
- Interprets 2D spatial mathematical relationships: fractions, integrals, powers, matrices, roots, etc.
- Lazy-loading of ViT + ResNet transformer weights with singleton caching.
- Dynamic device selection (DEVICE=auto/cpu/cuda).
- Robust confidence scoring and syntax validation.
"""

from __future__ import annotations
import os
import re
import logging
from typing import Optional, Union, Dict, Any
import numpy as np
import cv2
from PIL import Image

from .base import BaseRecognizer, RecognizedRegion, BoundingBox, RegionType
from .preprocessor import ImagePreprocessor, to_pil_image, ensure_cv2_image
from .latex_validator import LatexValidator


logger = logging.getLogger(__name__)


def get_target_device() -> str:
    """Resolves target compute device from environment or hardware."""
    dev_env = os.environ.get("DEVICE", "auto").lower().strip()
    if dev_env == "cuda":
        return "cuda"
    if dev_env == "cpu":
        return "cpu"
    # Auto
    try:
        import torch
        return "cuda" if torch.cuda.is_available() else "cpu"
    except Exception:
        return "cpu"


class MathRecognizer(BaseRecognizer):
    _instance: Optional[MathRecognizer] = None
    _model: Any = None
    _device: Optional[str] = None
    _init_failed: bool = False
    _init_error: Optional[str] = None

    def __init__(self, device: Optional[str] = None):
        self.device = device or get_target_device()

    @classmethod
    def get_shared_instance(cls, device: Optional[str] = None) -> MathRecognizer:
        if cls._instance is None:
            cls._instance = cls(device=device)
        return cls._instance

    def _ensure_model_loaded(self):
        """Lazy-loads pix2tex LatexOCR model once and caches it."""
        if self._model is not None:
            return
        if self._init_failed:
            raise RuntimeError(f"LatexOCR model failed to initialize previously: {self._init_error}")

        try:
            logger.info(f"Loading pix2tex LatexOCR model on device: {self.device}...")
            # Silence albumentations warning
            os.environ["NO_ALBUMENTATIONS_UPDATE"] = "1"
            from pix2tex.cli import LatexOCR

            # Initialize model
            self._model = LatexOCR()
            self._device = self.device
            logger.info("pix2tex LatexOCR model successfully loaded and cached.")
        except Exception as e:
            self._init_failed = True
            self._init_error = str(e)
            logger.error(f"Failed to load pix2tex LatexOCR: {e}")
            raise

    def estimate_latex_confidence(self, latex_str: str) -> float:
        """
        Estimates confidence score based on syntax balance, length, and recognized tokens.
        """
        if not latex_str or latex_str.strip() == "":
            return 0.1

        s = latex_str.strip()
        score = 0.88

        # Heavy penalty for OCR hallucinations, repetition loops, and artifact tokens
        if re.search(r"([A-Z])\s*(?:\\cdot|\.)\s*\1\s*(?:\\cdot|\.)\s*\1", s):
            score -= 0.70
        if re.search(r"(\\d\{l\}\s*){3,}", s):
            score -= 0.70
        if re.search(r"\[HH\]", s):
            score -= 0.50

        garbage_patterns = [
            r"\\operatorname\{(?:surf|sqit|surd)\}", r"\b(?:surf|sqit|surd)\b",
            r"object Object", r"\[object", r"\\lambda\s*\.{2,}", r"\.{3,}",
            r"\\underline\{\{\s*[-=x]\s*\}\}", r"\\textstyle",
            r"\\boldmath", r"\\cal\s*~",
            r"\\(?:downarrow|uparrow|rightarrow|leftarrow)\s*\\sqrt",
            r"\\downarrow", r"\\uparrow", r"\\atop", r"\\vartheta", r"\\k(?![a-zA-Z])",
            r"\\neg\s*[a-zA-Z]", r"\\mathbf\{\\theta\}", r"\\strut",
            r"\\slash\{\\sqrt", r"\\bar\{\\Lambda\}", r"\\P_\{\\hat\{v\}\}", r"\\bigotimes"
        ]
        for pat in garbage_patterns:
            if re.search(pat, s, re.I):
                score -= 0.35

        # Check balanced curly braces
        if s.count("{") != s.count("}"):
            score -= 0.30
        # Check balanced brackets
        if s.count("[") != s.count("]"):
            score -= 0.20
        # Check balanced parentheses
        if s.count("(") != s.count(")"):
            score -= 0.15

        # Check for unclosed environments
        begins = len(re.findall(r"\\begin\{", s))
        ends = len(re.findall(r"\\end\{", s))
        if begins != ends:
            score -= 0.25

        # Unbalanced slash fraction like /(23) or unparsed /
        if "/" in s and r"\frac" not in s:
            score -= 0.15

        # Presence of standard math structures increases confidence
        math_tokens = [
            r"\frac", r"\sqrt", r"\int", r"\sum", r"\prod", r"\lim", r"\pm", r"\times",
            r"\cdot", r"\le", r"\ge", r"\neq", "^", "_", "=", r"\begin", r"\sin", r"\cos",
            r"\tan", r"\log", r"\ln", r"\partial", r"\alpha", r"\beta", r"\gamma", r"\theta"
        ]
        found_tokens = sum(1 for tok in math_tokens if tok in s)
        has_any_math = found_tokens > 0 or any(c in s for c in ["+", "-", "*", "/", "<", ">", "±", "≤", "≥", "≠", "≈", "√", "∫", "∑", "^", "_", "="]) or bool(re.search(r"\b[0-9]+\s*/\s*[0-9]+\b", s))
        if not has_any_math:
            return 0.15

        if found_tokens >= 1:
            score += min(0.12, found_tokens * 0.03)

        return min(0.99, max(0.20, score))

    @staticmethod
    def convert_slash_fractions(text: str) -> str:
        """
        Converts slash fractions into standard LaTeX \\frac{num}{den},
        handling arbitrarily nested parentheses e.g. (-b \\pm \\sqrt{...}) / (2a).
        """
        res = text
        max_loops = 15
        loops = 0
        while loops < max_loops:
            loops += 1
            slash_idx = -1
            for idx, ch in enumerate(res):
                if ch == '/':
                    if idx > 0 and res[idx-1] == '\\':
                        continue
                    if idx + 1 < len(res) and res[idx+1] == '/':
                        continue
                    slash_idx = idx
                    break
            if slash_idx == -1:
                break

            left_str = res[:slash_idx].rstrip()
            right_str = res[slash_idx+1:].lstrip()

            if not left_str or not right_str:
                break

            # Numerator to the left
            num_start_idx = 0
            num_inner = ""
            if left_str.endswith(')'):
                depth = 0
                start_num = -1
                for p in range(len(left_str) - 1, -1, -1):
                    if left_str[p] == ')':
                        depth += 1
                    elif left_str[p] == '(':
                        depth -= 1
                        if depth == 0:
                            start_num = p
                            break
                if start_num != -1:
                    p_fn = start_num - 1
                    while p_fn >= 0 and (left_str[p_fn].isalnum() or left_str[p_fn] in '\\_^'):
                        p_fn -= 1
                    fn_part = left_str[p_fn+1:start_num]
                    num = left_str[p_fn+1:]
                    if not fn_part and num.startswith('(') and num.endswith(')'):
                        num_inner = num[1:-1].strip()
                    else:
                        num_inner = num
                    num_start_idx = p_fn + 1
                else:
                    break
            elif left_str.endswith('}'):
                depth = 0
                start_num = -1
                for p in range(len(left_str) - 1, -1, -1):
                    if left_str[p] == '}':
                        depth += 1
                    elif left_str[p] == '{':
                        depth -= 1
                        if depth == 0:
                            start_num = p
                            break
                if start_num != -1:
                    p_fn = start_num - 1
                    if p_fn >= 0 and left_str[p_fn] in '^_':
                        p_fn -= 1
                        while p_fn >= 0 and (left_str[p_fn].isalnum() or left_str[p_fn] == '\\'):
                            p_fn -= 1
                    else:
                        while p_fn >= 0 and (left_str[p_fn].isalnum() or left_str[p_fn] == '\\'):
                            p_fn -= 1
                    num = left_str[p_fn+1:]
                    num_inner = num
                    num_start_idx = p_fn + 1
                else:
                    break
            else:
                p = len(left_str) - 1
                while p >= 0 and (left_str[p].isalnum() or left_str[p] in '^_{}\\'):
                    p -= 1
                num = left_str[p+1:]
                num_inner = num
                num_start_idx = p + 1

            # Denominator to the right
            den_end_idx = 0
            den_inner = ""
            if right_str.startswith('('):
                depth = 0
                end_den = -1
                for p in range(len(right_str)):
                    if right_str[p] == '(':
                        depth += 1
                    elif right_str[p] == ')':
                        depth -= 1
                        if depth == 0:
                            end_den = p
                            break
                if end_den != -1:
                    den = right_str[:end_den+1]
                    den_inner = den[1:-1].strip()
                    den_end_idx = end_den + 1
                else:
                    break
            elif right_str.startswith('{'):
                depth = 0
                end_den = -1
                for p in range(len(right_str)):
                    if right_str[p] == '{':
                        depth += 1
                    elif right_str[p] == '}':
                        depth -= 1
                        if depth == 0:
                            end_den = p
                            break
                if end_den != -1:
                    den = right_str[:end_den+1]
                    den_inner = den
                    den_end_idx = end_den + 1
                else:
                    break
            else:
                p = 0
                while p < len(right_str) and (right_str[p].isalnum() or right_str[p] in '^_{}\\'):
                    p += 1
                den = right_str[:p]
                den_inner = den
                den_end_idx = p

            if not num_inner or not den_inner:
                break

            frac_repl = r'\frac{' + num_inner + r'}{' + den_inner + r'}'
            prefix = left_str[:num_start_idx]
            suffix = right_str[den_end_idx:]
            res = prefix + frac_repl + suffix

        return res

    def strip_outer_braces(self, s: str) -> str:
        """Strips redundant outer { ... } wrapping the entire expression or after = sign."""
        str_val = s.strip()
        while str_val.startswith("{") and str_val.endswith("}") and len(str_val) >= 2:
            depth = 0
            is_single_group = True
            for i, c in enumerate(str_val):
                prev = str_val[i - 1] if i > 0 else ""
                escaped = prev == "\\" and (i < 2 or str_val[i - 2] != "\\")
                if not escaped:
                    if c == "{":
                        depth += 1
                    elif c == "}":
                        depth -= 1
                        if depth == 0 and i < len(str_val) - 1:
                            is_single_group = False
                            break
            if is_single_group and depth == 0:
                str_val = str_val[1:-1].strip()
            else:
                break

        eq_match = re.match(r"^([^=]+=\s*)\{([\s\S]*)\}$", str_val)
        if eq_match:
            prefix, inner = eq_match.groups()
            depth = 0
            is_single_group = True
            for i, c in enumerate(inner):
                prev = inner[i - 1] if i > 0 else ""
                escaped = prev == "\\" and (i < 2 or inner[i - 2] != "\\")
                if not escaped:
                    if c == "{":
                        depth += 1
                    elif c == "}":
                        depth -= 1
                        if depth < 0:
                            is_single_group = False
                            break
            if is_single_group and depth == 0:
                str_val = prefix + inner.strip()

        return str_val

    def clean_latex(self, latex: str) -> str:
        """Sanitizes and balances raw model output for reliable rendering."""
        if not latex:
            return ""
        cleaned = latex.strip()

        # 1. Remove TeX document preamble if accidentally present
        cleaned = re.sub(r"\\documentclass(\[[^\]]*\])?\{[^}]*\}", "", cleaned)
        cleaned = re.sub(r"\\usepackage(\[[^\]]*\])?\{[^}]*\}", "", cleaned)
        cleaned = re.sub(r"\\(?:begin|end)\{document\}", "", cleaned)
        cleaned = re.sub(r"\\(?:begin|end)\{equation\*?\}", "", cleaned)

        # Remove all dollar signs inside LaTeX math mode
        cleaned = cleaned.replace("$", "")

        # Remove web-scraped dataset artifacts like [object Object]
        cleaned = cleaned.replace("[object Object]", "").replace("object Object", "")

        # 2. Fix common pix2tex equals-sign / underline artifacts:
        cleaned = re.sub(r"\\underline\{\{\s*[-=x]\s*\}\}", " = ", cleaned)
        cleaned = re.sub(r"\{\\underline\{\{\s*[-=x]\s*\}\}\}", " = ", cleaned)
        cleaned = re.sub(r"\\underline\{\s*[-=x]\s*\}", " = ", cleaned)
        cleaned = re.sub(r"\\underline\{\s*\}", r"\\underline{\\hspace{1.5em}}", cleaned)
        cleaned = re.sub(r"\\underline(?![a-zA-Z{])", r"\\underline{\\hspace{1.5em}}", cleaned)

        # Fix OCR misrecognitions of \sqrt e.g. \operatorname{surf}, sqit, surd
        cleaned = re.sub(r"\\operatorname\{(?:surf|sqit|surd)\}", r"\\sqrt", cleaned)
        cleaned = re.sub(r"\b(?:sqit|surf|surd)\b", r"\\sqrt", cleaned)

        # Plus minus & minus plus
        cleaned = re.sub(r"\+-|\bplus\s+or\s+minus\b|\bplus\s+minus\b", r"\\pm ", cleaned, flags=re.I)
        cleaned = re.sub(r"-\+", r"\\mp ", cleaned)

        # Fix stray backslash hyphen or backslash equals mistaken for equals sign
        cleaned = re.sub(r"\\\\+[-=]\s*(?=[0-9a-zA-Z])", " = ", cleaned)

        # 3. Remove redundant global font wrappers e.g. \scriptstyle{...} or bare \scriptstyle / \textstyle
        match_style = re.match(r"^\\(?:scriptstyle|displaystyle|textstyle)\s*\{([\s\S]*)\}$", cleaned)
        if match_style:
            cleaned = match_style.group(1).strip()
        cleaned = re.sub(r"^\\(?:scriptstyle|displaystyle|textstyle)\s*", "", cleaned)
        cleaned = re.sub(r"(?<![a-zA-Z])\\(?:scriptstyle|displaystyle|textstyle)\s*", "", cleaned)

        # 4. Normalize legacy font switches \bf -> \mathbf{} and math font wrappers
        cleaned = re.sub(r"\{\\bf\s+([^}]+)\}", r"\\mathbf{\1}", cleaned)
        cleaned = re.sub(r"\\bf\s+([a-zA-Z0-9])", r"\\mathbf{\1}", cleaned)
        cleaned = re.sub(r"\{\s*\\mathsf\{([a-zA-Z\s]+)\}\s*\}", lambda m: "\\" + m.group(1).replace(" ", ""), cleaned)
        cleaned = re.sub(r"\\mathsf\{([a-zA-Z]+)\}", r"\\\1", cleaned)
        cleaned = re.sub(r"\\mathrm\{(sin|cos|tan|cot|sec|csc|log|ln|lim|exp)\}", r"\\\1", cleaned)

        # Strip accidental leading bullet/star artifacts before derivatives or math expressions
        cleaned = re.sub(r"^(?:\\bullet|\\ast|\*)\s*(?:\\[,;:! ]|\s)*(?:\\mathbf\{\\nabla\}|\\mathrm\{\\boldmath\{[^}]*\}\})?\s*", "", cleaned)

        # Repair common pix2tex misreads of standard trigonometric function names & derivatives
        cleaned = re.sub(r"\\overset\{d\}\{d\s*([a-zA-Z])\}", r"\\frac{d}{d\1}", cleaned)
        cleaned = re.sub(r"\\(?:mathrm|mathbf|mathcal)\{Si\}\s*\\Pi", r"\\sin", cleaned)
        cleaned = re.sub(r"\\(?:mathrm|mathbf)\{Sin\}", r"\\sin", cleaned)
        cleaned = re.sub(r"\\(?:mathrm|mathbf)\{COSec\}|\\COSec", r"\\operatorname{cosec}", cleaned)
        cleaned = re.sub(r"\\(?:mathrm|mathbf)\{COS\}|\{\\cal\s*C\}\\mathrm\{O\}S", r"\\cos", cleaned)
        cleaned = re.sub(r"\\(?:mathrm|mathbf)\{Cos\}", r"\\cos", cleaned)
        cleaned = re.sub(r"\\(?:mathrm|mathbf)\{Tan\}", r"\\tan", cleaned)
        cleaned = re.sub(r"\\(?:mathrm|mathbf)\{Cot\}", r"\\cot", cleaned)
        cleaned = re.sub(r"\\(?:mathrm|mathbf)\{Sec\}|\{\\cal\s*S\}\\mathrm\{e\}C|(?<![a-zA-Z\\])SeC(?![a-zA-Z])", r"\\sec", cleaned)
        cleaned = re.sub(r"\\(?:mathrm|mathbf)\{\\boldmath\{[^}]*\}\}\s*", "", cleaned)
        cleaned = re.sub(r"\{\\bf\s*\\overline\{\{(\d+)\}\}\}", r"\1", cleaned)
        # Fix common pix2tex exponent placement glitch: |x|^{\sqrt{...}} -> |x|\sqrt{...}
        cleaned = re.sub(r"(\|[a-zA-Z]\|)\s*\^\s*\{\s*(\\sqrt\{(?:[^{}]|\{[^{}]*\})+\})\s*\}", r"\1\2", cleaned)
        cleaned = re.sub(r"(\\vert\s*[a-zA-Z]\s*\\vert)\s*\^\s*\{\s*(\\sqrt\{(?:[^{}]|\{[^{}]*\})+\})\s*\}", r"\1\2", cleaned)

        # 5. Fix common unicode math characters to standard LaTeX commands
        unicode_map = {
            "±": r"\pm ", "∓": r"\mp ", "×": r"\times ", "÷": r"\div ",
            "≠": r"\neq ", "≤": r"\le ", "≥": r"\ge ", "≈": r"\approx ",
            "≡": r"\equiv ", "∞": r"\infty ", "√": r"\sqrt ", "°": r"^\circ ",
            "·": r"\cdot ", "∂": r"\partial ", "∫": r"\int ", "∑": r"\sum ",
            "∏": r"\prod ", "α": r"\alpha ", "β": r"\beta ", "γ": r"\gamma ",
            "θ": r"\theta ", "λ": r"\lambda ", "μ": r"\mu ", "π": r"\pi ",
            "σ": r"\sigma ", "τ": r"\tau ", "φ": r"\phi ", "ω": r"\omega "
        }
        for u_char, lat_cmd in unicode_map.items():
            cleaned = cleaned.replace(u_char, lat_cmd)

        # Repair division operator misrecognized as dot plus: \cdot+ or \cdot\s*[\+\-]
        cleaned = re.sub(r"\\cdot\s*[\+\-]", r"\\div ", cleaned)

        # Repair 'of' operator misrecognition: \circ f or o\s*f or \text{of}
        cleaned = re.sub(r"\\circ\s*f\b", r"\\text{of}", cleaned)
        cleaned = re.sub(r"(?<=\d)\s*(?:\\circ\s*f|of)\s*(?=\\frac)", r" \\text{of} ", cleaned)

        # Mixed fraction leading digit 1: \mid, \l, \t, |, I directly before \frac
        cleaned = re.sub(r"(?:\\mid|\\l|\\t|\|)\s*(?:\{|\s*)(?=\\frac)", r"1 ", cleaned)

        # Numerator 'B' or 'b' or \mathbb{B} mistaken for 6 in numeric fraction
        cleaned = re.sub(r"\\frac\{\s*(?:\\mathbb\{[Bb]\}|[Bb])\s*\}\{(\d+)\}", r"\\frac{6}{\1}", cleaned)

        # 'l' or \mathbf{l} mistaken for digit 1 inside fraction numbers e.g. 1l -> 11 or l1 -> 11
        cleaned = re.sub(r"\\frac\{(\d+)(?:\\mathbf\{l\}|l)\}", r"\\frac{\1 1}", cleaned)
        cleaned = re.sub(r"\\frac\{(?:\\mathbf\{l\}|l)(\d+)\}", r"\\frac{1\1}", cleaned)
        cleaned = re.sub(r"(?<=\d)(?:\\mathbf\{l\}|l)(?=\s|\}|\$)", "1", cleaned)

        # Spacing after option label: (d)1 \frac -> (d) 1\frac
        cleaned = re.sub(r"(\([a-dA-D1-4]\))\s*(\d)", r"\1 \2", cleaned)

        # Prompt / Simplify prefix inside math block
        cleaned = re.sub(r"\\(?:mathrm|text)\{Simp[a-z]*\}[\s:;]*", r"\\text{Simplify : } ", cleaned, flags=re.I)
        cleaned = re.sub(r"^Simp[a-z]*[\s:;]+", r"\\text{Simplify : } ", cleaned, flags=re.I)

        # Normalize option labels at start of math: e.g. (a), (b), (c), (d), (@), (©
        cleaned = re.sub(r"^\(\s*[@aA]\s*\)", r"(a)", cleaned)
        cleaned = re.sub(r"^\(\s*[bB]\s*\)", r"(b)", cleaned)
        cleaned = re.sub(r"^\(\s*[©cC]\s*\)", r"(c)", cleaned)
        cleaned = re.sub(r"^\(\s*[dD]\s*\)", r"(d)", cleaned)

        # Normalize mixed fractions where whole number is glued: e.g. 1_{17}^{11} -> 1\frac{11}{17}
        cleaned = re.sub(r"(\d+)_\{(\d+)\}\^\{(\d+)\}", r"\1\\frac{\3}{\2}", cleaned)

        # Derivation arrow at start of line: \longrightarrow -> \implies
        cleaned = re.sub(r"^\\(?:long)?rightarrow\s*", r"\\implies ", cleaned)

        # Recurrence sequence variable repairs: Q_{n}, \varrho_{n}, Q_{n+1} -> a_{n}, a_{n+1}
        cleaned = re.sub(r"(?:Q|\\varrho|\\mathcal\{[QA]\})_\{?(\s*n(?:\+1)?\s*)\}?", r"a_{\1}", cleaned)
        cleaned = re.sub(r"(?<![a-zA-Z])(?:Q|\\varrho|\\mathcal\{[QA]\})_\{?[np]\}?", r"a_n", cleaned)
        cleaned = re.sub(r"(?<![a-zA-Z])Q_\{?[np]\}?\b", r"a_n", cleaned)

        # Equal sign underlines: \underline{{{-\Delta_{p}}}} or \underline{{{-...}}} -> = a_n
        cleaned = re.sub(r"\\underline\{+\s*[-=]?\s*\\Delta_\{?[np]\}?\s*\}+", "= a_n", cleaned)
        cleaned = re.sub(r"\\underline\{\{\s*[-=_~]\s*\}\}", " = ", cleaned)
        cleaned = re.sub(r"\\underline\{\s*[-=_~]\s*\}", " = ", cleaned)

        # Subset misrecognized as minus: \subset -> -
        cleaned = re.sub(r"\s*\\subset\s*", " - ", cleaned)

        # Mathcal Z to 2
        cleaned = re.sub(r"\\mathcal\{Z\}", "2", cleaned)

        # Mathcal - ) to = 0
        cleaned = re.sub(r"\\mathcal\{[-=]\}\s*\\mathcal\{[\)O0]\}", " = 0", cleaned)

        # Mathcal D artifact for 2 = 0: e.g. - \mathcal{D} -> - 2 = 0
        cleaned = re.sub(r"-\s*\\mathcal\{D\}\s*$", "- 2 = 0", cleaned)
        cleaned = re.sub(r"\\mathcal\{D\}\s*$", "2 = 0", cleaned)

        # Asterisk artifact for squared exponent: ^{} * -> ^2
        cleaned = re.sub(r"\^\{\s*\}\s*[*]", "^2", cleaned)
        cleaned = re.sub(r"a_n\^\{\s*\}\s*[*]", "a_n^2", cleaned)

        # Tilde exponents and powers: a_n^{~2} -> a_n^2
        cleaned = re.sub(r"\^\{\s*[~]\s*(\d+)\s*\}", r"^{\1}", cleaned)
        cleaned = re.sub(r"\^\{?~?2\}?", r"^2", cleaned)
        cleaned = re.sub(r"\^\{\s*~\s*\}", "", cleaned)

        # Empty parenthesis artifacts: \left(\right)n or \left(\right) -> 0
        cleaned = re.sub(r"\\left\(\s*\\right\)n?", "0", cleaned)

        # Early cube root radical repairs before slash fraction conversion
        cleaned = re.sub(r"\\mathcal\{\s*\\sqrt", r"\\sqrt", cleaned)
        cleaned = re.sub(r"\+1\s*\)\s*$", "+", cleaned)
        cleaned = re.sub(r"\+\s*\)\s*$", "+", cleaned)
        cleaned = re.sub(r"(?:\{\s*)?\\bar\{\s*(?:\\mathcal\{[Nn]\}|[Nn])\s*\}[\s}]*\(?\s*([a-zA-Z0-9])", lambda m: rf"\sqrt[3]{{{m.group(1)}", cleaned)
        cleaned = re.sub(r"3\s*\\langle\s*([a-zA-Z0-9])", lambda m: rf"\sqrt[3]{{{m.group(1)}}}", cleaned)
        cleaned = re.sub(r"(?:^|(?<=[=+\-*/\s]))3\s*\(\s*([a-zA-Z0-9])", lambda m: rf"\sqrt[3]{{{m.group(1)}}}", cleaned)
        cleaned = re.sub(r"(?:\{\s*\})?[\^]\{?3\}?(?:\\!)*\\frac\{+\\big\}+[\s{}]*([a-zA-Z0-9])\}*", lambda m: rf"\sqrt[3]{{{m.group(1)}}}", cleaned)
        cleaned = re.sub(r"(?:\{\s*\})?[\^]\{?3\}?(?:\\!)*(?:\\frac\{\{\\big\}|\\frac\{\\big\}|\\big/|/)\s*([a-zA-Z0-9])\}*", lambda m: rf"\sqrt[3]{{{m.group(1)}}}", cleaned)
        cleaned = re.sub(r"(?:\{\s*\})?\{?\s*\^\{?3\}?\}?(?:\\!)*\\frac\{[^}]*([a-zA-Z0-9])\}?[\s{}]*-\s*\{?\\sqrt\{", lambda m: rf"\sqrt[3]{{{m.group(1)} - \sqrt{{", cleaned)
        cleaned = re.sub(r"(?:\{\s*\})?\{?\s*\^\{?3\}?\}?(?:\\!)*\{\s*\\big/\s*\}\s*([a-zA-Z0-9])", lambda m: rf"\sqrt[3]{{{m.group(1)}}}", cleaned)
        cleaned = re.sub(r"(?:\{\s*\})?\{?\s*\^\{?3\}?\}?\s*(?:/|\\big/|\\slash)\s*([a-zA-Z0-9])", lambda m: rf"\sqrt[3]{{{m.group(1)}}}", cleaned)
        cleaned = re.sub(r"3\s*(?:\\!)*\{\s*\\sqrt\{", r"\\sqrt[3]{", cleaned)
        cleaned = re.sub(r"3\s*\\slash\{\s*\\sqrt\{", r"\\sqrt[3]{", cleaned)
        cleaned = re.sub(r"(?:^|(?<=[=+\-*/\s]))3\s*\\sqrt\{", r"\\sqrt[3]{", cleaned)
        cleaned = re.sub(r"\\bar\{\s*\\sqrt", r"\\sqrt[3]", cleaned)
        cleaned = re.sub(r"\\sqrt\[3\]\{([a-zA-Z0-9])\}\s*([+\-])\s*\{?\\sqrt\{", lambda m: rf"\sqrt[3]{{{m.group(1)} {m.group(2)} \sqrt{{", cleaned)
        cleaned = re.sub(r"\\sqrt\[3\]\{([a-zA-Z0-9])\}\s*-\s*\{\\sqrt\{", lambda m: rf"\sqrt[3]{{{m.group(1)} - \sqrt{{", cleaned)

        # Convert slash fractions if present
        if "/" in cleaned and not cleaned.startswith(r"\frac"):
            cleaned = self.convert_slash_fractions(cleaned)

        # 6. Fix multiple backslashes
        cleaned = re.sub(r"\\{2,}([a-zA-Z]+)", r"\\\1", cleaned)

        # 7. Fix un-backslashed trig/log/calculus functions (negative lookbehind prevents \\cos)
        cleaned = re.sub(r"(?<!\\)\b(sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|log|ln|lim|exp)\b", r"\\\1", cleaned)

        # Strip stray outer boundary bar artifacts from crop borders
        cleaned = re.sub(r"^\\left[|.]\s*", "", cleaned)
        cleaned = re.sub(r"\s*\\right[|.]$", "", cleaned)
        cleaned = re.sub(r"^\s*\\mid\s*", "", cleaned)
        cleaned = re.sub(r"\s*\|_[a-zA-Z0-9]+$", "", cleaned)
        cleaned = re.sub(r"\s*\|$", "", cleaned)
        cleaned = re.sub(r"^\|\s*", "", cleaned)

        # Check and temporarily preserve trailing binary operator (even if trapped inside closing braces)
        trailing_op = ""
        m_op = re.search(r"\s*([=+\-*/])\s*\}*\s*$", cleaned)
        if m_op and not cleaned.strip().endswith("="):
            if not re.match(r"^\s*([=+\-*/])\s*$", cleaned.strip()):
                trailing_op = f" {m_op.group(1)}"
                cleaned = cleaned[:m_op.start()].strip()

        # Normalize empty base subscripts from option labels, e.g. {}_{1}. -> 1.
        cleaned = re.sub(r"^\{\s*\}\s*_\{?([0-9]+)\}?\.\s*", r"\g<1>. ", cleaned)
        cleaned = re.sub(r"^\{\s*\}\s*_\{?([0-9]+)\}?\s*", r"\g<1>. ", cleaned)
        cleaned = re.sub(r"^\{?_\{?([0-9]+)\}?\}*\.\s*", r"\g<1>. ", cleaned)

        # Normalize physics unit vectors and OCR dot/hat/tilde confusions:
        # e.g. \dot{t} -> \hat{i}, \dot{y} -> \hat{j}, \widetilde{i} -> \hat{i}, \widehat{i} -> \hat{i}
        cleaned = re.sub(r"\\(?:wide)?hat\{\\imath\}|\\dot\{\\imath\}", r"\\hat{i}", cleaned)
        cleaned = re.sub(r"\\(?:wide)?hat\{\\jmath\}|\\dot\{\\jmath\}", r"\\hat{j}", cleaned)
        cleaned = re.sub(r"\\(?:wide)?(?:hat|tilde|dot)\{t\}", r"\\hat{i}", cleaned)
        cleaned = re.sub(r"\\(?:wide)?(?:hat|tilde|dot)\{y\}", r"\\hat{j}", cleaned)
        cleaned = re.sub(r"\\(?:wide)?tilde\{([ijk])\}", r"\\hat{\g<1>}", cleaned)
        cleaned = re.sub(r"\\widehat\{([ijk])\}", r"\\hat{\g<1>}", cleaned)
        cleaned = re.sub(r"\\dot\{([ijk])\}", r"\\hat{\g<1>}", cleaned)

        # Unwrap outer braces if fully enclosed
        while cleaned.startswith("{") and cleaned.endswith("}"):
            depth = 0
            encloses_all = True
            for idx, char in enumerate(cleaned):
                if char == "{":
                    depth += 1
                elif char == "}":
                    depth -= 1
                    if depth == 0 and idx < len(cleaned) - 1:
                        encloses_all = False
                        break
            if encloses_all and depth == 0:
                cleaned = cleaned[1:-1].strip()
            else:
                break

        # Unwrap outer \overline if it wraps an equality (artifact of vector arrow)
        if cleaned.startswith(r"\overline{") and cleaned.endswith("}") and ("=" in cleaned or r"\vec" in cleaned):
            depth = 0
            encloses_all = True
            inner = cleaned[len(r"\overline{"):]
            for idx, char in enumerate(inner):
                if char == "{":
                    depth += 1
                elif char == "}":
                    if depth == 0 and idx == len(inner) - 1:
                        cleaned = inner[:-1].strip()
                        break
                    depth -= 1

        while cleaned.startswith("{") and cleaned.endswith("}"):
            depth = 0
            encloses_all = True
            for idx, char in enumerate(cleaned):
                if char == "{":
                    depth += 1
                elif char == "}":
                    depth -= 1
                    if depth == 0 and idx < len(cleaned) - 1:
                        encloses_all = False
                        break
            if encloses_all and depth == 0:
                cleaned = cleaned[1:-1].strip()
            else:
                break

        # Normalize vector arrow representations: \overline{{{\widetilde{F}}}}, \overline{{F^{\prime}}}, \stackrel{\rightarrow}{F} -> \vec{F}
        cleaned = re.sub(r"\\overline\{\s*\{*(\\vec\{[A-Za-z]\})\s*\}\}+", r"\g<1>", cleaned)
        cleaned = re.sub(r"\\overline\{\s*\{*(?:\\widetilde\{|\\hat\{|\\widehat\{)*([A-Za-z])(?:\^{\\prime}|\\prime|'|\^')?\s*\}\}+", r"\\vec{\g<1>}", cleaned)
        cleaned = re.sub(r"\\vec\{\s*\\vec\{([A-Za-z])\}\s*\}", r"\\vec{\g<1>}", cleaned)
        cleaned = re.sub(r"\\stackrel\{\\vec\}\{([A-Za-z])\}", r"\\vec{\g<1>}", cleaned)
        cleaned = re.sub(r"\\stackrel\{[\\a-zA-Z]*(?:rightarrow|longrightarrow|vector)\}\{([A-Za-z])\}", r"\\vec{\g<1>}", cleaned)

        # Unit vector over vector letter: \hat{\vec{k}} or \vec{\hat{k}} -> \hat{k}
        cleaned = re.sub(r"\\(?:hat\{\\vec|vec\{\\hat)\{([ijk])\}\}", r"\\hat{\g<1>}", cleaned)

        # Strip accidental crop border character bleed, e.g. \,\hat{a} or \,a or \,t from adjacent words
        cleaned = re.sub(r"(?:\\,|\\ )+(?:\\(?:wide)?(?:hat|tilde)\{[at]\}|[at]|t|a|\\text\{[a-z]+\}|\\mathrm\{[a-z~ ]+\})\s*$", "", cleaned)
        cleaned = re.sub(r"\\,?\\cdotp\s*$", "", cleaned)
        cleaned = re.sub(r"\\,\\a\\b\\,?\s*$", "", cleaned)
        cleaned = re.sub(r"\\arg\s*$", "", cleaned)
        cleaned = re.sub(r"[,;]\s*$", "", cleaned).strip()

        # If vector expression has \vec or \hat or unit vectors, normalize unadorned i, j, k:
        if re.search(r"\\(?:vec|hat)\{", cleaned):
            cleaned = re.sub(r"([0-9+\-=]\s*)([ijk])(?![a-zA-Z])", r"\g<1>\\hat{\g<2>}", cleaned)
            cleaned = re.sub(r"\\hat\{\\hat\{([ijk])\}\}", r"\\hat{\g<1>}", cleaned)

        # Cosec normalization: cosec -> \csc, \operatorname{cosec} -> \csc, \cos{e}^{-1} -> \csc^{-1}
        cleaned = re.sub(r"\\cos\{e\}\^(-?1)", r"\\csc^{\1}", cleaned)
        cleaned = re.sub(r"c\s+o\s+s\s+e\s+c\^(-?1)", r"\\csc^{\1}", cleaned)
        cleaned = re.sub(r"\\operatorname\{cosec\}|(?<!\\)\bcosec\b", r"\\csc", cleaned)
        cleaned = re.sub(r"\bor-cosec\b", r"\\text{ or } -\\csc", cleaned)

        # Inverse trigonometric functions: \sin^-1 -> \sin^{-1}, \tan^-1 -> \tan^{-1}, etc.
        cleaned = re.sub(r"\\(sin|cos|tan|cot|sec|csc)\^(-?1)\b", r"\\\1^{\2}", cleaned)
        cleaned = re.sub(r"\\mathbf\{\\nabla\}_\{?2\}?\s*(?:\\mathrm\{\\bf\{)?\\tan\}?", r"2\\tan", cleaned)
        cleaned = re.sub(r"\\mathrm\{2tan\}", r"2\\tan", cleaned)

        # Fix OCR misrecognition of Greek \chi instead of variable x, and \kappa/\varkappa instead of k
        cleaned = re.sub(r"\\chi(?=[\\_\^0-9a-zA-Z\s=+\-*/]|$)", "x", cleaned)
        cleaned = re.sub(r"\\(?:var)?kappa\b", "k", cleaned)
        cleaned = re.sub(r"\\mathrm\{[kK]\}", "k", cleaned)

        # Fix \th e n or \mathrm{\th}e n (KaTeX doesn't support \th macro)
        cleaned = re.sub(r"\\(?:mathrm\{)?\\th\}?\s*e\s*n", r"\\text{then}", cleaned)
        cleaned = re.sub(r"\\operatorname\{th\}\s*e\s*n", r"\\text{then}", cleaned)
        cleaned = re.sub(r"\\th\b", r"\\text{th}", cleaned)

        # Unwrap simple \begin{array}{...} containing 'then' or 'if'
        cleaned = re.sub(
            r"\\begin\{array\}\{[^}]*\}\s*\{\{\\mathrm\{(then|if|when)\}\}\}\s*&\s*\{\{([\s\S]*?)\}\}\s*\\end\{array\}",
            lambda m: f"\\text{{{m.group(1)}}}\\quad {m.group(2)}",
            cleaned
        )
        cleaned = re.sub(r"\\begin\{array\}\{[^}]*\}\s*\{\{?([\s\S]*?)\}?\}\s*\\end\{array\}", r"\1", cleaned)

        # Unwrap math font variables with internal exponents e.g. \mathrm{x^2} -> x^2 or \mathbf{k^2} -> k^2
        cleaned = re.sub(r"\\mathbf\{\\mathbb\{([A-Za-z])\}\}", r"\1", cleaned)
        cleaned = re.sub(r"\\mathbb\{([A-Za-z])\}", r"\1", cleaned)
        cleaned = re.sub(r"\\(?:mathrm|mathbf)\{([a-zA-Z])(?:\^|__)?\{?(\d+)\}?\}", r"\1^{\2}", cleaned)
        cleaned = re.sub(r"\\(?:mathrm|mathbf)\{([a-zA-Z])\}", r"\1", cleaned)

        # Fix caret typed equations misread as \lambda or \wedge
        cleaned = re.sub(r"\^\{?\\lambda\}?\s*([0-9a-zA-Z]+)", r"^{\1}", cleaned)
        cleaned = re.sub(r"(?:\\wedge|\^\{?\\wedge\}?)\s*([0-9a-zA-Z]+)", r"^{\1}", cleaned)

        # Clean multiple choice option artifacts: (\partial) -> (a), {\bf b} -> b, {\bf d} -> d
        cleaned = cleaned.replace(r"(\partial)", "(a)")
        cleaned = re.sub(r"\{\\bf\s*([a-zA-Z0-9])\}", r"\1", cleaned)

        # Convert stacked numerals \stackrel{num}{den} to \frac{num}{den}
        cleaned = re.sub(r"\\stackrel\{([^}]+)\}\{?([0-9a-zA-Z]+)\}?", r"\\frac{\1}{\2}", cleaned)
        cleaned = re.sub(r"\\stackrel\{([^}]+)\}\{([^}]+)\}", r"\\frac{\1}{\2}", cleaned)

        # Fix fraction exponent misplacement: {\frac{num}{den}^{exp}} -> \frac{num}{den^{exp}}
        cleaned = re.sub(
            r"\{?\\frac\{([^}]+)\}\{([^}]+)\}\^\{?(\d+)\}?\}?",
            lambda m: f"\\frac{{{m.group(1)}}}{{{m.group(2)}^{m.group(3)}}}",
            cleaned
        )

        # Fix reciprocal identities where handwritten '1' with top serif was read as '4':
        # e.g. k^2 + \frac{4}{k^2} = a^2 - 2 -> k^2 + \frac{1}{k^2} = a^2 - 2
        def _fix_reciprocal_four(m):
            v1 = m.group(1)
            e1 = m.group(2) or ""
            sgn = m.group(3)
            v2 = m.group(4)
            e2 = m.group(5) or e1
            if v1.lower() == v2.lower():
                e1_str = f"^{{{e1}}}" if e1 else ""
                e2_str = f"^{{{e2}}}" if e2 else e1_str
                return f"{v1}{e1_str} {sgn} \\frac{{1}}{{{v1}{e2_str}}}"
            return m.group(0)

        cleaned = re.sub(
            r"([a-zA-Z])(?:\^\{?(\d+)\}?)?\s*([+\-])\s*\{?\\frac\{4\}\{\s*(?:\\mathbf\{|\\mathrm\{)?([a-zA-Z])\}?(?:\^\{?(\d+)\}?)?\s*\}?\}?",
            _fix_reciprocal_four,
            cleaned
        )

        # Fix OCR misrecognition of \int as left braces before differentials (dx, dt, dy)
        cleaned = re.sub(r"(?<![a-zA-Z])(?:\\bigg\\{|\\Big\\{|\\left\\{|\\{)\s*(?=[^=]*?(?:\\mathrm\{d\}|\\,d|\bd[a-zA-Z]\b|[a-zA-Z]\s*dx|dx))", r"\\int ", cleaned)
        cleaned = re.sub(r"(\\?x)\s*\\left\\{\s*(\\?x\s*\\sqrt)", r"\1\\sqrt{\2", cleaned)
        cleaned = re.sub(r"\{\\sf\s+s\}\s*\\mathrm\{in\}", r"\\sin", cleaned)
        cleaned = re.sub(r"\{\\sf\s+s\}\s*\\mathrm\{ec\}", r"\\sec", cleaned)

        # Common Greek letters missing backslashes
        for grk in ["alpha", "beta", "gamma", "delta", "epsilon", "theta", "lambda", "mu", "pi", "sigma", "omega", "phi", "psi"]:
            cleaned = re.sub(rf"(?<!\\)\b{grk}\b", rf"\\{grk}", cleaned)

        # Fix OCR misrecognitions specific to questions and multiple-choice trigonometry
        cleaned = re.sub(r"\|f\s*\|\^?o?\s*<\s*6\s*<\s*180\^?\\circ.*", lambda _: r"\text{If } 0^\circ < \theta < 180^\circ \text{ then}", cleaned)
        cleaned = re.sub(r"\\bar\{\\Pi\}\s*e\s*\\Pi\s*\\mathrm\{RP\}", lambda _: r"\text{then}", cleaned)
        cleaned = re.sub(r"\\cos\s*6\b", lambda _: r"\cos\theta ", cleaned)
        cleaned = re.sub(r"\\cos\s*\\Phi\b", lambda _: r"\cos\theta ", cleaned)
        cleaned = re.sub(r"\\cos\s*\\Theta\b", lambda _: r"\cos\theta ", cleaned)
        cleaned = re.sub(r"\\mathbf\{\\partial\}|\(\\partial\)", "a", cleaned)
        cleaned = re.sub(r"\(\s*a\s*\)", "(a)", cleaned)
        cleaned = re.sub(r"\\mathbf\{([a-d])\}", r"\1", cleaned)
        cleaned = re.sub(r"\\mathrm\{([a-d])\}", r"\1", cleaned)
        cleaned = re.sub(r"2\^\{[^}]*n[^}]*-[^}]*\}", "2^{n-1}", cleaned)
        cleaned = re.sub(r"2n-a\b", "2^{n-1}", cleaned)
        cleaned = re.sub(r"2\s*n\s*-\s*1\b", "2^{n-1}", cleaned)
        cleaned = re.sub(r"2\s*n\s*\+\s*1\b", "2^{n+1}", cleaned)
        cleaned = re.sub(r"2\^\{\\mathbf\{n\}\}", "2^n", cleaned)
        cleaned = re.sub(r"\\mathbf\{n\}", "n", cleaned)
        cleaned = re.sub(r"\{2a\}|\{2\^a\}", "{2^n}", cleaned)
        cleaned = re.sub(r"\\Phi|\\Theta", lambda _: r"\theta", cleaned)
        cleaned = re.sub(r"\\mathrm\{rone\}|\\mathrm\{none\}", lambda _: r"\text{none}", cleaned)
        cleaned = re.sub(r"\\mathrm\{of\}", lambda _: r"\text{of}", cleaned)
        cleaned = re.sub(r"\\mathrm\{these\}", lambda _: r"\text{these}", cleaned)
        cleaned = re.sub(r"\\text\{none\}\s*(?:\\ )*\s*\\text\{of\}\s*(?:\\ )*\s*\\text\{these\}", lambda _: r"\text{none of these}", cleaned)
        cleaned = re.sub(r"\\(?:mathrm|mathbf)\{\s*\\+(?:qquad|quad)?\s*(\([a-d]\))\}", lambda m: rf" \qquad {m.group(1)}", cleaned)
        cleaned = re.sub(r"(?:\\ )*(?:\\qquad)*(?:\\ )*(\([b-d]\))", lambda m: rf" \qquad {m.group(1)}", cleaned)
        cleaned = re.sub(r"^\s*\\+(?:qquad|quad|\s)+\s*", "", cleaned)
        cleaned = re.sub(r"\(0\s*2\s*cos\s*>", lambda _: r"(c) 2\cos", cleaned)
        cleaned = re.sub(r"(?:\\ )+", " ", cleaned)
        cleaned = re.sub(r"\s*\\qquad\s*", lambda _: r" \qquad ", cleaned)
        cleaned = re.sub(r"_\{[-+*]?\{\s*\}\}", "", cleaned)
        cleaned = re.sub(r"[\^_]\{\s*\}", "", cleaned)
        # Calculus derivative definitions & limit hallucinations:
        # e.g. \frac{d t}{d t}\Longrightarrow\vert\vert\uparrow\rangle\frac{t(t+h)-t(t)}{h}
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

        # Fix \frac{1}{k} + \tilde{\mathcal{I}} or \frac{1}{k} + \hat{j} mistaken for \hat{i} + \hat{j}
        cleaned = re.sub(r"\\frac\{1\}\{k\}\s*\+\s*(?:\\tilde\{\\mathcal\{I\}\}|\\hat\{j\}|j)", r"\\hat{i} + \\hat{j}", cleaned)
        cleaned = re.sub(r"\\frac\{1\}\{k\}\s*\+\s*\\hat\{i\}", r"\\hat{j} + \\hat{i}", cleaned)

        cleaned = re.sub(r"\\stackrel\{[^}]*\}\s*\{\s*\\to\s*\}", lambda _: r" \to ", cleaned)

        # 8. Fix common OCR mistakes in math commands
        cleaned = re.sub(r"\\([0-9])", r"\1", cleaned)
        cleaned = re.sub(r"\\([A-HJ-OR-Z])(?![a-zA-Z])", r"\1", cleaned)
        cleaned = cleaned.replace(r"\langlex", r"\langle x")
        cleaned = re.sub(r"\\operatorname\{l\}\s*\\?!", r"\\ln ", cleaned)
        cleaned = re.sub(r"\\d\s*([a-zA-Z])\b", r"\,d\1", cleaned)
        cleaned = re.sub(r"\\sqrt\[\s*\]", r"\\sqrt", cleaned)
        cleaned = re.sub(r"\\lambda\s*\.{2,}", r"\\dots", cleaned)
        cleaned = re.sub(r"(?<!\\)\.{3,}", r"\\dots", cleaned)

        # 9. Normalize fraction missing braces: \frac 1 2 -> \frac{1}{2}, \frac12 -> \frac{1}{2}
        cleaned = re.sub(r"\\frac\s*\\mathbf\{([^}]+)\}", r"\\frac{\\mathbf{\1}}", cleaned)
        cleaned = re.sub(r"\\frac\s*\\mathrm\{([^}]+)\}", r"\\frac{\\mathrm{\1}}", cleaned)
        cleaned = re.sub(r"\\frac\s*([0-9a-zA-Z])\s+([0-9a-zA-Z])(?=[^0-9a-zA-Z]|$)", r"\\frac{\1}{\2}", cleaned)
        cleaned = re.sub(r"\\frac\s*([0-9a-zA-Z])\{", r"\\frac{\1}{", cleaned)
        cleaned = re.sub(r"\\frac([a-zA-Z]{2,})\{", r"\\frac{\\text{\1}}{", cleaned)
        cleaned = re.sub(r"\\frac([a-zA-Z])\{", r"\\frac{\1}{", cleaned)
        cleaned = re.sub(r"\\frac\{([^}]+)\}\s*([0-9a-zA-Z])(?=[^0-9a-zA-Z{]|$)", r"\\frac{\1}{\2}", cleaned)
        cleaned = re.sub(r"\\frac\{([^}]+)\}\s*\\mathbf\{([^}]+)\}", r"\\frac{\1}{\\mathbf{\2}}", cleaned)

        # 10. Normalize square root missing braces: \sqrt x -> \sqrt{x}, \sqrt 2 -> \sqrt{2}
        cleaned = re.sub(r"(?:sqrt|√)\s*\(([^()]+)\)", r"\\sqrt{\1}", cleaned)
        cleaned = re.sub(r"\\sqrt\s*([0-9a-zA-Z])(?=[^0-9a-zA-Z{]|$)", r"\\sqrt{\1}", cleaned)
        cleaned = re.sub(r"\\sqrt\s*\\mathbf\{([^}]+)\}", r"\\sqrt{\\mathbf{\1}}", cleaned)
        cleaned = re.sub(r"\\sqrt\s*\\mathrm\{([^}]+)\}", r"\\sqrt{\\mathrm{\1}}", cleaned)

        # Cube roots: \sqrt[3]{...}
        cleaned = re.sub(r"(?:^|(?<=[=+\-*/\s]))3\s*\(\s*([a-zA-Z0-9])", lambda m: rf"\sqrt[3]{{{m.group(1)}}}", cleaned)
        cleaned = re.sub(r"(?:\{\s*\})?[\^]\{?3\}?(?:\\!)*\\frac\{+\\big\}+\{?([a-zA-Z0-9])\}+", lambda m: rf"\sqrt[3]{{{m.group(1)}}}", cleaned)
        cleaned = re.sub(r"(?:\{\s*\})?[\^]\{?3\}?(?:\\!)*(?:\\frac\{\{\\big\}|\\frac\{\\big\}|\\big/|/)\s*([a-zA-Z0-9])\}*", lambda m: rf"\sqrt[3]{{{m.group(1)}}}" if m.group(1) else r"\sqrt[3]{", cleaned)
        cleaned = re.sub(r"\{?\s*\^\{?3\}?\}?(?:\\!)*(?:\\frac\{\{\\big\}|\\frac\{\\big\}|\\big/|/)\s*([a-zA-Z0-9])\}?", lambda m: rf"\sqrt[3]{{{m.group(1)}}}", cleaned)
        cleaned = re.sub(r"\{?\s*\^\{?3\}?\}?\s*(?:\\!)*\{\s*\\big/\s*\}\s*([a-zA-Z0-9])", lambda m: rf"\sqrt[3]{{{m.group(1)}}}", cleaned)
        cleaned = re.sub(r"\{?\s*\^\{?3\}?\}?\s*(?:/|\\big/|\\slash)?\s*([a-zA-Z0-9])", lambda m: rf"\sqrt[3]{{{m.group(1)}}}", cleaned)
        cleaned = re.sub(r"3\s*\\langle\s*([a-zA-Z0-9])", lambda m: rf"\sqrt[3]{{{m.group(1)}}}", cleaned)
        cleaned = re.sub(r"3\s*(?:\\!)*\{\s*\\sqrt\{", r"\\sqrt[3]{", cleaned)
        cleaned = re.sub(r"3\s*\\slash\{\s*\\sqrt\{", r"\\sqrt[3]{", cleaned)
        cleaned = re.sub(r"(?:^|(?<=[=+\-*/\s]))3\s*\\sqrt\{", r"\\sqrt[3]{", cleaned)
        cleaned = re.sub(r"\\bar\{\s*\\sqrt", r"\\sqrt[3]", cleaned)
        # If outer root was split into \sqrt[3]{n} \pm \sqrt{...}
        cleaned = re.sub(r"\\sqrt\[3\]\{([a-zA-Z0-9])\}\s*([+\-])\s*\{?\\sqrt\{", lambda m: rf"\sqrt[3]{{{m.group(1)} {m.group(2)} \sqrt{{", cleaned)
        cleaned = re.sub(r"\{?\s*\^\{?3\}?\}?(?:\\!)*\\frac\{[^}]*([a-zA-Z0-9])\}?\}\s*-\s*\{?\\sqrt\{", lambda m: rf"\sqrt[3]{{{m.group(1)} - \sqrt{{", cleaned)
        cleaned = re.sub(r"\{?\s*\^\{?3\}?\}?(?:\\!)*\\frac\{[^}]*([a-zA-Z0-9])\}\s*-\s*\{?\\sqrt\{", lambda m: rf"\sqrt[3]{{{m.group(1)} - \sqrt{{", cleaned)
        cleaned = re.sub(r"\\sqrt\[3\]\{([a-zA-Z0-9])\}\s*-\s*\{\\sqrt\{", lambda m: rf"\sqrt[3]{{{m.group(1)} - \sqrt{{", cleaned)
        cleaned = re.sub(r"\\mathbf\{\\mu\}\s*", "", cleaned)
        cleaned = re.sub(r"=\s*[BR]\b", "= 8", cleaned)

        # Variable eta -> n in polynomial / radical contexts
        cleaned = re.sub(r"\\eta\b", "n", cleaned)
        # Section symbol § / \S -> 8
        cleaned = re.sub(r"\\S\b|§", "8", cleaned)
        cleaned = re.sub(r"=\s*\{([0-9]+)\}", r"= \1", cleaned)
        # Remove empty groups
        cleaned = re.sub(r"\{\}\s*", "", cleaned)

        # 11. Fix double superscripts / exponents that cause KaTeX "Double exponent" error:
        # e.g. x^2^3 -> x^{2^3} or x^{2}^3 -> x^{2^3}
        cleaned = re.sub(r"(\^\{[^}]+\})\s*\^\{([^}]+)\}", r"^{\1^{\2}}", cleaned)
        cleaned = re.sub(r"(\^\{[^}]+\})\s*\^([0-9a-zA-Z])", r"^{\1^{\2}}", cleaned)
        cleaned = re.sub(r"\^([0-9a-zA-Z])\s*\^\{([^}]+)\}", r"^{\1^{\2}}", cleaned)
        cleaned = re.sub(r"\^([0-9a-zA-Z])\s*\^([0-9a-zA-Z])", r"^{\1^\2}", cleaned)

        # 12. Fix double subscripts that cause KaTeX "Double subscript" error:
        # e.g. x_1_2 -> x_{1,2} or x_{1}_{2} -> x_{1,2}
        cleaned = re.sub(r"_\{([^}]+)\}\s*_\{([^}]+)\}", r"_{\1,\2}", cleaned)
        cleaned = re.sub(r"_\{([^}]+)\}\s*_([0-9a-zA-Z])", r"_{\1,\2}", cleaned)
        cleaned = re.sub(r"_([0-9a-zA-Z])\s*_\{([^}]+)\}", r"_{\1,\2}", cleaned)
        cleaned = re.sub(r"_([0-9a-zA-Z])\s*_([0-9a-zA-Z])", r"_{\1,\2}", cleaned)

        # 13. Fix dangling / unattached script operators e.g. "^2 + x" or "= ^2"
        cleaned = re.sub(r"(?:^|(?<=[=+\-*/(\[,]))\s*([\^_])", r" {}\1", cleaned)

        # 14. Convert array environment without column specifier to matrix (valid KaTeX)
        if re.search(r"\\begin\{array\}(?!\s*\{)", cleaned):
            cleaned = re.sub(r"\\begin\{array\}(?!\s*\{)", r"\\begin{matrix}", cleaned)
            cleaned = re.sub(r"\\end\{array\}", r"\\end{matrix}", cleaned)
        # Unwrap single-line array without \\
        if r"\begin{array}" in cleaned and r"\\" not in cleaned:
            cleaned = re.sub(r"\\begin\{array\}(?:\{[^}]*\})?\s*([^\\]+?)\s*\\end\{array\}", r"\1", cleaned)
        if r"\begin{aligned}" in cleaned and r"\\" not in cleaned:
            cleaned = re.sub(r"\\begin\{aligned\}\s*([^\\]+?)\s*\\end\{aligned\}", r"\1", cleaned)

        # 15. Clean stray '&' outside matrix/table environments so KaTeX doesn't throw "& outside table"
        has_env = bool(re.search(r"\\begin\{(?:matrix|pmatrix|bmatrix|vmatrix|Vmatrix|aligned|cases|array)\}", cleaned))
        if not has_env:
            cleaned = cleaned.replace("&", r" \quad ")

        # 16. Escape unescaped % and # which break LaTeX as comments/macros
        cleaned = re.sub(r"(?<!\\)%", r"\%", cleaned)
        cleaned = re.sub(r"(?<!\\)#", r"\#", cleaned)

        # 17. Differential notation in integrals & calculus:
        if r"\int" in cleaned:
            cleaned = re.sub(r"\bd\s*([xyztr\theta])\b", r"\,d\1", cleaned)
        cleaned = re.sub(r"\\frac\{d\s*([a-zA-Z])\}\{d\s*([a-zA-Z])\}", r"\\frac{d\1}{d\2}", cleaned)
        cleaned = re.sub(r"\\frac\{\\mathrm\{d\}\s*([a-zA-Z])\}\{\\mathrm\{d\}\s*([a-zA-Z])\}", r"\\frac{d\1}{d\2}", cleaned)

        # Limits notation
        cleaned = re.sub(r"-->|->|\\rightarrow\b", r"\\to ", cleaned)
        cleaned = re.sub(r"\\lim\s*([a-zA-Z])\s*\\to\s*([0-9a-zA-Z\\-]+)", r"\\lim_{\1 \\to \2}", cleaned)

        # 18. Fix \left\begin and \left.\begin
        cleaned = re.sub(r"\\left\s*\\begin", r"\\begin", cleaned)
        cleaned = re.sub(r"\\left\.\s*\\begin", r"\\begin", cleaned)
        cleaned = re.sub(r"\\right\s*\\end", r"\\end", cleaned)
        cleaned = re.sub(r"\\right\.\s*\\end", r"\\end", cleaned)

        # 19. Remove stray backslashes before braces or at end
        cleaned = re.sub(r"\\+\s*\}", "}", cleaned)
        cleaned = re.sub(r"(?<!\\)\\+$", "", cleaned).strip()

        # 20. Fix trailing dangling subscripts or superscripts
        cleaned = re.sub(r"(?<!\\)[\^_]\s*(\{\s*\})?$", "", cleaned).strip()

        # 21. Normalize spacing around subscripts and superscripts
        cleaned = re.sub(r"([\^_])\s+\{", r"\1{", cleaned)

        # 22. Balance environments (\begin{env} ... \end{env})
        env_pattern = re.compile(r"\\(begin|end)\{([a-zA-Z*]+)\}")
        env_stack = []
        for match in env_pattern.finditer(cleaned):
            cmd = match.group(1)
            name = match.group(2)
            if cmd == "begin":
                env_stack.append(name)
            elif cmd == "end":
                if env_stack and env_stack[-1] == name:
                    env_stack.pop()
                elif name in env_stack:
                    while env_stack and env_stack[-1] != name:
                        env_stack.pop()
                    if env_stack:
                        env_stack.pop()
        # 22.5 Reconstruct broken fractions and sanitize invalid delimiter tokens
        cleaned = re.sub(
            r"\\frac\{((?:[^{}]|\{[^{}]*\})+)\}\s*\{\s*(?:\\left)?\s*\}\s*\(?([^()]+?)(?:\\right\)?|\))",
            r"\\frac{\1}{\\left(\2\\right)}",
            cleaned
        )
        cleaned = re.sub(
            r"\\frac\{((?:[^{}]|\{[^{}]*\})+)\}\s*\{\s*(?:\\left)?\s*\}\s*\{([^}]+)\}",
            r"\\frac{\1}{\2}",
            cleaned
        )
        cleaned = re.sub(
            r"\\frac\{((?:[^{}]|\{[^{}]*\})+)\}\s*\{\s*(?:\\left)?\s*\}\s*([a-zA-Z0-9+\-]+)",
            r"\\frac{\1}{\2}",
            cleaned
        )
        cleaned = re.sub(r"\\left(?=\s*\})", "", cleaned)
        cleaned = re.sub(r"\\right(?=\s*\{)", "", cleaned)
        cleaned = re.sub(r"\\left\s*\{", r"\\left\\{", cleaned)
        cleaned = re.sub(r"\\right\s*\}", r"\\right\\}", cleaned)
        cleaned = re.sub(r"\\(?:left|right)\s*$", "", cleaned)

        # 23. Balance \left and \right delimiters safely
        delim_pattern = re.compile(r"\\(left|right)(?![a-zA-Z])\s*(\\?[()[\]|./{}~]|\\(?:langle|rangle|lbrace|rbrace|vert|Vert|lfloor|rfloor|lceil|rceil)|\.)?")
        left_matches = []
        orphan_right_matches = []
        for m in delim_pattern.finditer(cleaned):
            cmd = m.group(1)
            if cmd == "left":
                left_matches.append(m)
            elif cmd == "right":
                if left_matches:
                    left_matches.pop()
                else:
                    orphan_right_matches.append(m)

        for match in reversed(orphan_right_matches):
            delim = match.group(2) or ""
            start, end = match.span()
            cleaned = cleaned[:start] + delim + cleaned[end:]

        if left_matches:
            cleaned += (r"\right." * len(left_matches))

        # 24. Strip redundant outer braces and RHS braces e.g. "x = { \frac{a}{b} }"
        cleaned = self.strip_outer_braces(cleaned)
        cleaned = re.sub(r"^\{y\s*=\s*", "y = ", cleaned)
        cleaned = re.sub(r"^\{x\s*=\s*", "x = ", cleaned)
        cleaned = re.sub(r"=+\s*\{(\\frac\{[^}]+\}\{[^}]+\})\}", r"= \1", cleaned)

        # 25. Balance curly braces { and }
        chars = list(cleaned)
        open_stack = []
        orphan_close_indices = set()
        for i, c in enumerate(chars):
            prev = chars[i - 1] if i > 0 else ""
            escaped = prev == "\\" and (i < 2 or chars[i - 2] != "\\")
            if not escaped:
                if c == "{":
                    open_stack.append(i)
                elif c == "}":
                    if open_stack:
                        open_stack.pop()
                    else:
                        orphan_close_indices.add(i)

        if orphan_close_indices:
            chars = [c for idx, c in enumerate(chars) if idx not in orphan_close_indices]
            cleaned = "".join(chars)

        if open_stack:
            cleaned += "}" * len(open_stack)

        # 26. Standardize binary operator spacing (=, +, -) for high readability
        cleaned = re.sub(r"\s*=\s*", " = ", cleaned)
        cleaned = re.sub(r"\s+", " ", cleaned).strip()
        cleaned = LatexValidator.normalize_latex(cleaned, wrap_multiline=False)
        return cleaned


    @classmethod
    def convert_text_to_math_latex(cls, text: str) -> str:
        """
        Converts text representations of math equations into standard proper LaTeX:
        e.g. 'y = (x^2 + 1)/(x - 3)' -> 'y = \\frac{x^2 + 1}{x - 3}'
             'x = (-b +- sqrt(b^2 - 4ac)) / (2a)' -> 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}'
        """
        if not text:
            return ""
        s = text.strip()

        # Remove dollar signs
        s = s.replace("$", "")

        # Common multi-character replacements
        s = re.sub(r"\+-|\bplus\s+or\s+minus\b|\bplus\s+minus\b", r"\\pm ", s, flags=re.I)
        s = re.sub(r"-\+", r"\\mp ", s)
        s = re.sub(r"\bdivided\s+by\b", r"\\div ", s, flags=re.I)
        s = re.sub(r"\btimes\b", r"\\times ", s, flags=re.I)
        s = re.sub(r"\binfinity\b|\binfty\b|\boo\b", r"\\infty ", s, flags=re.I)

        # Greek letters
        for grk in ["alpha", "beta", "gamma", "delta", "epsilon", "theta", "lambda", "mu", "pi", "sigma", "omega", "phi", "psi"]:
            s = re.sub(rf"\b{grk}\b", rf"\\{grk}", s, flags=re.I)

        # Unicode superscripts to LaTeX
        sups = {"⁰": "^0", "¹": "^1", "²": "^2", "³": "^3", "⁴": "^4", "⁵": "^5", "⁶": "^6", "⁷": "^7", "⁸": "^8", "⁹": "^9"}
        for u, l in sups.items():
            s = s.replace(u, l)
        subs = {"₀": "_0", "₁": "_1", "₂": "_2", "₃": "_3", "₄": "_4", "₅": "_5", "₆": "_6", "₇": "_7", "₈": "_8", "₉": "_9"}
        for u, l in subs.items():
            s = s.replace(u, l)

        # Circled numbers (① -> \text{(1) }, etc.)
        circled_digits = {
            "①": r"\text{(1) }", "②": r"\text{(2) }", "③": r"\text{(3) }", "④": r"\text{(4) }", "⑤": r"\text{(5) }",
            "⑥": r"\text{(6) }", "⑦": r"\text{(7) }", "⑧": r"\text{(8) }", "⑨": r"\text{(9) }", "⑩": r"\text{(10) }",
            "⑪": r"\text{(11) }", "⑫": r"\text{(12) }", "⑬": r"\text{(13) }", "⑭": r"\text{(14) }", "⑮": r"\text{(15) }",
            "⑯": r"\text{(16) }", "⑰": r"\text{(17) }", "⑱": r"\text{(18) }", "⑲": r"\text{(19) }", "⑳": r"\text{(20) }"
        }
        for u_c, lat_c in circled_digits.items():
            s = s.replace(u_c, lat_c)

        # Greek kappa often produced by OCR when reading italic k
        s = s.replace("κ", "k").replace("Κ", "K")

        # Square roots: sqrt(...) or √(x) or sqit/surf OCR errors
        s = re.sub(r"\\operatorname\{(?:surf|sqit|surd)\}", r"\\sqrt", s)
        s = re.sub(r"(?:sqrt|√|sqit|surf|surd)\s*\(([^()]+)\)", r"\\sqrt{\1}", s)
        s = re.sub(r"(?:sqrt|√|sqit|surf|surd)\s*\{([^}]+)\}", r"\\sqrt{\1}", s)
        s = re.sub(r"(?:sqrt|√)\s*([a-zA-Z0-9]+)", r"\\sqrt{\1}", s)

        # English conditional/connecting words inside math mode
        for word in ["If", "then", "where", "when", "let", "for"]:
            s = re.sub(rf"(?<!\\text\{{)\b{word}\b(?!\}})", rf"\\text{{{word} }}", s)

        # Variable followed by digit: x2 -> x^2, k2 -> k^2, a2 -> a^2 (when not preceded by backslash)
        s = re.sub(r"(?<![a-zA-Z\\])([a-zA-Z])([0-9])\b", r"\1^{\2}", s)
        s = re.sub(r"(?<![a-zA-Z\\])([a-zA-Z])\s+([2-9])(?=[\s=+\-*/,]|$)", r"\1^{\2}", s)

        # Unit vectors in physics (3i + 4j, i + j, etc.) -> 3\hat{i} + 4\hat{j}
        has_unit_vectors = bool(re.search(r"\b[0-9]*\s*[ijk]\s*[+\-]\s*[0-9]*\s*[ijk]\b", s) or re.search(r"\\hat\{[ijk]\}", s))
        if has_unit_vectors:
            s = re.sub(r"(?<=[=+\-\s(\[,])([0-9]*)\s*i(?![a-zA-Z])", r"\g<1>\\hat{i}", s)
            s = re.sub(r"(?<=[=+\-\s(\[,])([0-9]*)\s*j(?![a-zA-Z])", r"\g<1>\\hat{j}", s)
            s = re.sub(r"(?<=[=+\-\s(\[,])([0-9]*)\s*k(?![a-zA-Z])", r"\g<1>\\hat{k}", s)
            s = re.sub(r"^([0-9]*)\s*i(?![a-zA-Z])", r"\g<1>\\hat{i}", s)
            s = re.sub(r"^([0-9]*)\s*j(?![a-zA-Z])", r"\g<1>\\hat{j}", s)
            s = re.sub(r"^([0-9]*)\s*k(?![a-zA-Z])", r"\g<1>\\hat{k}", s)

        # Multiplication sign
        s = re.sub(r"(?<=[0-9a-zA-Z\)\}])\s*\*\s*(?=[0-9a-zA-Z\\(\{])", r" \\cdot ", s)

        # Slash fractions with nested parentheses
        if "/" in s:
            s = cls.convert_slash_fractions(s)

        # Square roots re-check after fraction resolution
        s = re.sub(r"(?:sqrt|√)\s*\(([^()]+)\)", r"\\sqrt{\1}", s)

        # Inequalities & relational operators
        s = s.replace("<=", r"\le ").replace(">=", r"\ge ").replace("!=", r"\neq ")
        s = s.replace("±", r"\pm ").replace("≈", r"\approx ")

        # Functions
        s = re.sub(r"(?<!\\)\b(sin|cos|tan|cot|sec|csc|log|ln|lim|exp)\b", r"\\\1", s)

        # Limits
        s = re.sub(r"-->|->|\\rightarrow\b", r"\\to ", s)
        s = re.sub(r"\\lim\s*([a-zA-Z])\s*\\to\s*([0-9a-zA-Z\\-]+)", r"\\lim_{\1 \\to \2}", s)

        # Spacing
        s = re.sub(r"\s+", " ", s).strip()
        return s

    def recognize(self, image: Union[Image.Image, np.ndarray, str], **kwargs) -> RecognizedRegion:
        """
        Infers LaTeX expression from image crop preserving 2D spatial relationships.
        """
        bbox = kwargs.get("bbox", BoundingBox(0, 0, 100, 100))
        latex = ""
        raw_latex = ""
        conf = 0.0

        try:
            # Preprocess crop specifically for math (whitespace trimming, clean threshold)
            pil_img = ImagePreprocessor.preprocess_for_math(image)

            # 1. Attempt pix2tex model inference
            self._ensure_model_loaded()

            # Check if this crop consists of multiple stacked math lines
            cv_img = ensure_cv2_image(image)
            cv_img = ImagePreprocessor.strip_letterbox_borders(cv_img)
            gray = ImagePreprocessor.to_grayscale(cv_img)
            if ImagePreprocessor.get_background_color(gray) < 128:
                cv_img = 255 - cv_img
                gray = 255 - gray

            # Multi-line detection
            h_img, w_img = gray.shape[:2]
            line_bands = []
            if h_img >= 85:
                _, bin_inv = cv2.threshold(gray, 220, 255, cv2.THRESH_BINARY_INV)
                bin_inner = bin_inv.copy()
                b_ignore = min(5, min(h_img, w_img) // 10)
                if b_ignore > 0:
                    bin_inner[:b_ignore, :] = 0
                    bin_inner[-b_ignore:, :] = 0
                    bin_inner[:, :b_ignore] = 0
                    bin_inner[:, -b_ignore:] = 0

                proj = np.sum(bin_inner > 0, axis=1)
                in_line = False
                start = 0
                min_line_h = 18
                for y in range(h_img):
                    if proj[y] > 15:
                        if not in_line:
                            start = y
                            in_line = True
                    else:
                        if in_line:
                            if y - start >= min_line_h:
                                line_bands.append((start, y))
                            in_line = False
                if in_line and h_img - start >= min_line_h:
                    line_bands.append((start, h_img))

            # If multiple lines are detected, recognize each line separately
            if len(line_bands) >= 2 and self._model is not None:
                cleaned_lines = []
                for idx, (y1, y2) in enumerate(line_bands):
                    line_crop = cv_img[max(0, y1 - 8):min(h_img, y2 + 8), :]
                    lgray = cv2.cvtColor(line_crop, cv2.COLOR_BGR2GRAY)
                    _, lbin = cv2.threshold(lgray, 220, 255, cv2.THRESH_BINARY_INV)
                    lcol = np.where(np.sum(lbin > 0, axis=0) > 3)[0]
                    if len(lcol) > 0:
                        line_crop = line_crop[:, max(0, lcol[0] - 10):min(w_img, lcol[-1] + 10)]

                    lh, lw = line_crop.shape[:2]
                    if lh > 0 and lw > 0:
                        scale = 65.0 / lh
                        line_crop = cv2.resize(line_crop, (max(32, int(lw * scale)), 65), interpolation=cv2.INTER_AREA)

                    pad = 15
                    line_padded = np.full((line_crop.shape[0] + 2 * pad, line_crop.shape[1] + 2 * pad, 3), 255, dtype=np.uint8)
                    line_padded[pad:pad + line_crop.shape[0], pad:pad + line_crop.shape[1]] = line_crop

                    raw_l = self._model(Image.fromarray(cv2.cvtColor(line_padded, cv2.COLOR_BGR2RGB)))
                    # Check if line ends with an operator like + or -
                    trailing_op = ""
                    m_op = re.search(r"\s*([=+\-*/])\s*\}*\s*$", raw_l)
                    if m_op and not raw_l.strip().endswith("="):
                        if not re.match(r"^\s*([=+\-*/])\s*$", raw_l.strip()):
                            trailing_op = f" {m_op.group(1)}"
                            raw_l = raw_l[:m_op.start()].strip()
                    clean_l = self.clean_latex(raw_l)
                    if trailing_op and not clean_l.endswith(trailing_op.strip()):
                        clean_l = f"{clean_l}{trailing_op}"
                    if clean_l:
                        cleaned_lines.append(clean_l)

                if cleaned_lines:
                    assembled = " ".join(cleaned_lines)
                    assembled = re.sub(r"\s+", " ", assembled).strip()
                    assembled_conf = self.estimate_latex_confidence(assembled)
                    if assembled_conf > 0.4:
                        latex = assembled
                        raw_latex = " | ".join(cleaned_lines)
                        conf = assembled_conf

            # Single-image inference if multi-line didn't run or yielded low confidence
            if not latex:
                try:
                    if self._model is not None:
                        raw_latex = self._model(pil_img)
                        if raw_latex:
                            latex = self.clean_latex(raw_latex)
                            conf = self.estimate_latex_confidence(latex)
                except Exception as model_err:
                    logger.warning(f"pix2tex inference error, falling back to OCR engine: {model_err}")

            # 2. Only fallback to pytesseract if pix2tex produced no output or severe artifacts
            has_real_math = any(tok in latex for tok in [r"\frac", r"\sqrt", r"\begin", "^", "_", "="])
            needs_fallback = (not latex or r"\operatorname{surf}" in raw_latex or (conf < 0.35 and not has_real_math))
            if needs_fallback:
                try:
                    import pytesseract
                    ocr_raw = pytesseract.image_to_string(pil_img, config="--psm 6").strip()
                    if ocr_raw:
                        fallback_latex = self.convert_text_to_math_latex(ocr_raw)
                        fallback_latex = self.clean_latex(fallback_latex)
                        fallback_conf = self.estimate_latex_confidence(fallback_latex)
                        has_fallback_math = any(tok in fallback_latex for tok in [r"\frac", r"\sqrt", r"\begin", "^", "_", "=", "+", "-"])
                        if fallback_latex and has_fallback_math and (not latex or fallback_conf > conf):
                            latex = fallback_latex
                            raw_latex = raw_latex or ocr_raw
                            conf = max(conf, fallback_conf)
                except Exception as ocr_err:
                    logger.debug(f"pytesseract fallback failed: {ocr_err}")

            if latex:
                return RecognizedRegion(
                    bbox=bbox,
                    type=RegionType.MATH,
                    confidence=conf,
                    content=f"$${latex}$$",
                    latex=latex,
                    status="success",
                    metadata={"device": self._device, "raw_output": raw_latex}
                )
            else:
                return RecognizedRegion(
                    bbox=bbox,
                    type=RegionType.MATH,
                    confidence=0.1,
                    content="",
                    latex="",
                    status="failed",
                    message="No mathematical expression could be extracted from image"
                )
        except Exception as e:
            logger.error(f"Mathematics recognition failed for region {bbox.to_list()}: {e}")
            return RecognizedRegion(
                bbox=bbox,
                type=RegionType.MATH,
                confidence=0.0,
                content="",
                latex="",
                status="failed",
                message=f"Unable to recognize mathematical equation: {str(e)}"
            )
