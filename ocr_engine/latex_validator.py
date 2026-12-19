r"""
LaTeX Normalizer, Auto-Repair, and Validation Module.

Provides:
- Balancing braces ({ }, [ ], ( )) and \left / \right delimiters
- Consistent \frac / \dfrac normalization
- Units and prose words wrapping into \text{...}
- Physics notation formatting (vectors, differentials, bra-ket, partials)
- Chemistry reaction formatting with mhchem \ce{...}
- Multi-line equation wrapping with \begin{aligned}...\end{aligned}
- Server-side syntax validation and automated recovery
"""


from __future__ import annotations
import re
import logging
from typing import List, Dict, Any, Tuple, Optional

logger = logging.getLogger(__name__)

# Common physics units to wrap in \text{} or preserve
PHYSICS_UNITS = [
    "m/s^2", "m/s", "km/h", "m^3", "m^2", "kg", "mol", "cd",
    "rad", "sr", "Hz", "kHz", "MHz", "GHz", "N/m", "N", "Pa", "kPa", "MPa",
    "J", "kJ", "eV", "keV", "MeV", "GeV", "W", "kW", "MW",
    "C", "V", "mV", "kV", "F", "pF", "nF", "uF", "muF", "Omega", "kOmega", "MOmega",
    "S", "Wb", "T", "mT", "H", "mH", "uH", "lm", "lx", "Bq", "Gy", "Sv",
    "sec", "min", "hr", "cm", "mm", "um", "nm", "pm"
]

# Standard chemical element symbols
CHEM_ELEMENTS = {
    "H", "He", "Li", "Be", "B", "C", "N", "O", "F", "Ne",
    "Na", "Mg", "Al", "Si", "P", "S", "Cl", "Ar", "K", "Ca",
    "Sc", "Ti", "V", "Cr", "Mn", "Fe", "Co", "Ni", "Cu", "Zn",
    "Ga", "Ge", "As", "Se", "Br", "Kr", "Rb", "Sr", "Y", "Zr",
    "Nb", "Mo", "Tc", "Ru", "Rh", "Pd", "Ag", "Cd", "In", "Sn",
    "Sb", "Te", "I", "Xe", "Cs", "Ba", "La", "Ce", "Pr", "Nd",
    "Pm", "Sm", "Eu", "Gd", "Tb", "Dy", "Ho", "Er", "Tm", "Yb",
    "Lu", "Hf", "Ta", "W", "Re", "Os", "Ir", "Pt", "Au", "Hg",
    "Tl", "Pb", "Bi", "Po", "At", "Rn", "Fr", "Ra", "Ac", "Th",
    "Pa", "U", "Np", "Pu"
}


class LatexValidator:
    """
    Validates, normalizes, and auto-repairs mathematical and scientific LaTeX.
    """

    @classmethod
    def check_balanced_braces(cls, latex: str) -> Tuple[bool, int, int]:
        """
        Checks if curly braces { } are balanced.
        Returns (is_balanced, open_count, close_count).
        """
        open_count = 0
        close_count = 0
        escaped = False

        for i, char in enumerate(latex):
            if char == "\\" and not escaped:
                escaped = True
                continue
            if not escaped:
                if char == "{":
                    open_count += 1
                elif char == "}":
                    close_count += 1
            escaped = False

        return (open_count == close_count, open_count, close_count)

    @classmethod
    def repair_balanced_braces(cls, latex: str) -> str:
        """
        Closes missing trailing braces or strips extraneous unmatched closing braces.
        """
        balanced, opens, closes = cls.check_balanced_braces(latex)
        if balanced:
            return latex

        repaired = latex
        if opens > closes:
            repaired = repaired + ("}" * (opens - closes))
        elif closes > opens:
            # Strip excessive unmatched closing braces from end if present
            excess = closes - opens
            for _ in range(excess):
                idx = repaired.rfind("}")
                if idx != -1:
                    repaired = repaired[:idx] + repaired[idx + 1:]

        return repaired

    @classmethod
    def balance_left_right(cls, latex: str) -> str:
        """
        Ensures that every \\left has a matching \\right (and vice versa)
        and eliminates invalid delimiters like \\left} or \\right{ that crash KaTeX.
        """
        s = latex
        # 1. Sanitize invalid delimiter placements where group braces { } were placed directly after \left or \right
        s = re.sub(r"\\left(?=\s*\})", "", s)
        s = re.sub(r"\\right(?=\s*\{)", "", s)
        s = re.sub(r"\\left\s*\{", r"\\left\\{", s)
        s = re.sub(r"\\right\s*\}", r"\\right\\}", s)
        s = re.sub(r"\\(?:left|right)\s*$", "", s)

        left_count = len(re.findall(r"\\left(?![a-zA-Z])", s))
        right_count = len(re.findall(r"\\right(?![a-zA-Z])", s))

        if left_count == right_count:
            return s

        repaired = s
        if left_count > right_count:
            repaired = repaired + (r"\right." * (left_count - right_count))
        elif right_count > left_count:
            repaired = (r"\left." * (right_count - left_count)) + repaired

        return repaired

    @classmethod
    def normalize_fractions(cls, latex: str, use_dfrac: bool = False) -> str:
        """
        Ensures consistent \\frac syntax and reconstructs broken fractions where OCR
        stranded the denominator outside the \\frac block.
        """
        s = latex

        # 1. Reconstruct broken fractions where denominator was severed outside:
        # e.g. \frac{A}{\left}(B\right) -> \frac{A}{\left(B\right)}
        s = re.sub(
            r"\\frac\{((?:[^{}]|\{[^{}]*\})+)\}\s*\{\s*(?:\\left)?\s*\}\s*\(?([^()]+?)(?:\\right\)?|\))",
            r"\\frac{\1}{\\left(\2\\right)}",
            s
        )
        # e.g. \frac{A}{\left}{B} -> \frac{A}{B}
        s = re.sub(
            r"\\frac\{((?:[^{}]|\{[^{}]*\})+)\}\s*\{\s*(?:\\left)?\s*\}\s*\{([^}]+)\}",
            r"\\frac{\1}{\2}",
            s
        )
        # e.g. \frac{A}{\left} (B) or \frac{A}{} (B)
        s = re.sub(
            r"\\frac\{((?:[^{}]|\{[^{}]*\})+)\}\s*\{\s*(?:\\left)?\s*\}\s*([a-zA-Z0-9+\-]+)",
            r"\\frac{\1}{\2}",
            s
        )

        # 2. Normalize shorthand notation \frac 1 2 -> \frac{1}{2}
        s = re.sub(r"\\frac\s+([0-9a-zA-Z])\s+([0-9a-zA-Z])", r"\\frac{\1}{\2}", s)
        s = re.sub(r"\\frac\s+([0-9a-zA-Z])\s*\{", r"\\frac{\1}{", s)
        s = re.sub(r"\\frac\{([^{}]+)\}\s*([0-9a-zA-Z])(?![a-zA-Z])", r"\\frac{\1}{\2}", s)

        if use_dfrac:
            s = re.sub(r"\\frac(?![a-zA-Z])", r"\\dfrac", s)

        return s

    @classmethod
    def normalize_physics_notation(cls, latex: str) -> str:
        r"""
        Normalizes physics notation:
        - Vector arrows: \vec{v}, \vec{\mathbf{E}}, \hat{i}, \hat{H}, \hat{n}
        - Differential fractions: dy/dx -> \frac{dy}{dx}, \partial u / \partial t -> \frac{\partial u}{\partial t}
        - Maxwell / Quantum: \nabla, \hbar, bra-ket notation \langle \psi | \phi \rangle
        - Physical units: formats exponents outside \text{} so KaTeX parses without error
        """
        s = latex

        # 1. Vector notation normalization: e.g. \vec v -> \vec{v}, \hat i -> \hat{i}, \hat H -> \hat{H}
        s = re.sub(r"\\vec\s*(\\mathbf\{[^{}]+\})", r"\\vec{\1}", s)
        s = re.sub(r"\\vec\s+([a-zA-Z])(?![a-zA-Z])", r"\\vec{\1}", s)
        s = re.sub(r"\\hat\s+([a-zA-Z])(?![a-zA-Z])", r"\\hat{\1}", s)

        # 2. Bra-ket quantum state normalization
        # Expectation value: < psi | H | psi > -> \langle \psi | H | \psi \rangle
        s = re.sub(
            r"<\s*([a-zA-Z0-9\\_+\-\s\^]+?)\s*\|\s*([a-zA-Z0-9\\_+\-\s\^]+?)\s*\|\s*([a-zA-Z0-9\\_+\-\s\^]+?)\s*>",
            lambda m: rf"\langle {m.group(1).strip()} | {m.group(2).strip()} | {m.group(3).strip()} \rangle",
            s,
        )
        # Inner product: < psi | phi > -> \langle \psi | \phi \rangle
        s = re.sub(
            r"<\s*([a-zA-Z0-9\\_+\-\s\^]+?)\s*\|\s*([a-zA-Z0-9\\_+\-\s\^]+?)\s*>",
            lambda m: rf"\langle {m.group(1).strip()} | {m.group(2).strip()} \rangle",
            s,
        )
        # Standalone bra: < psi | -> \langle \psi |
        s = re.sub(
            r"<\s*([a-zA-Z0-9\\_+\-\^]+)\s*\|",
            lambda m: rf"\langle {m.group(1).strip()} |",
            s,
        )
        # Standalone ket: | psi > -> | \psi \rangle (guarded so |x| > 2 won't match)
        s = re.sub(
            r"(?<!\|)\|\s*([a-zA-Z0-9\\_+\-\^]+)\s*>",
            lambda m: rf"| {m.group(1).strip()} \rangle",
            s,
        )

        # 3. Derivatives and partial derivatives
        # Second derivatives: d^2y/dx^2, \partial^2 u / \partial t^2
        s = re.sub(
            r"\b([dD])\^2\s*([a-zA-Z]?)\s*/\s*([dD])([a-zA-Z])\^2\b",
            lambda m: rf"\frac{{d^2 {m.group(2)}}}{{d{m.group(4)}^2}}" if m.group(2) else rf"\frac{{d^2}}{{d{m.group(4)}^2}}",
            s,
        )
        # Ordinary derivatives: dy/dx, df/dx, d/dx
        s = re.sub(
            r"\b([dD])([a-zA-Z])\s*/\s*([dD])([a-zA-Z])\b",
            r"\\frac{d\2}{d\4}",
            s,
        )
        s = re.sub(
            r"\b([dD])\s*/\s*([dD])([a-zA-Z])\b",
            r"\\frac{d}{d\3}",
            s,
        )
        # Partial derivatives: \partial u / \partial t, \partial / \partial x
        s = re.sub(
            r"(?:\\partial|∂)\s*([a-zA-Z]?)\s*/\s*(?:\\partial|∂)\s*([a-zA-Z])",
            lambda m: rf"\frac{{\partial {m.group(1)}}}{{\partial {m.group(2)}}}" if m.group(1) else rf"\frac{{\partial}}{{\partial {m.group(2)}}}",
            s,
        )

        # 4. Wrap explicit physical units after numbers
        # Format exponents outside \text{} so KaTeX parses without error (e.g. \text{m/s}^{2} not \text{m/s^2})
        for unit in sorted(PHYSICS_UNITS, key=len, reverse=True):
            esc_unit = re.escape(unit)
            m_exp = re.match(r"^([^^]+)\^(\d+)$", unit)
            if m_exp:
                base, exp = m_exp.group(1), m_exp.group(2)
                formatted_unit = rf"\text{{{base}}}^{{{exp}}}"
            else:
                formatted_unit = rf"\text{{{unit}}}"

            pattern = rf"(?<!\\text\{{)(?<!\\mathrm\{{)(\b\d+(?:\.\d+)?)\s*{esc_unit}\b"
            if re.search(pattern, s):
                s = re.sub(pattern, lambda m, fu=formatted_unit: f"{m.group(1)}\\,{fu}", s)

        return s

    @classmethod
    def is_chemistry_reaction(cls, text_or_latex: str) -> bool:
        """
        Detects if string represents a chemical equation or reaction, e.g.:
        2H2 + O2 -> 2H2O
        CH4 + 2O2 -> CO2 + 2H2O
        Fe^{3+} + e^- -> Fe^{2+}
        N2 + 3H2 <=> 2NH3
        """
        raw = text_or_latex.strip()
        norm = re.sub(r"(^|[+\->\s])0(?=\d|\b)", r"\g<1>O", raw)
        norm = re.sub(r"([A-Z][a-z]?)0(\d*)", r"\g<1>O\2", norm)

        # Look for arrow indicators: ->, <=>, \rightarrow, \rightleftharpoons, \to
        has_arrow = bool(re.search(r"(?:->|-->|<=>|<->|\\rightarrow|\\to|\\rightleftharpoons|\\longrightarrow)", norm))
        if not has_arrow:
            return False

        # Look for chemical elements
        tokens = re.findall(r"([A-Z][a-z]?)", norm)
        chem_matches = [t for t in tokens if t in CHEM_ELEMENTS]
        return len(chem_matches) >= 2


    @classmethod
    def convert_to_mhchem(cls, equation: str) -> str:
        r"""
        Converts a chemical equation / reaction into standard mhchem \ce{...} syntax.
        e.g. "2H2 + O2 -> 2H2O" -> "\ce{2H2 + O2 -> 2H2O}"
        """
        # Strip outer math delimiters ($$ or $) if present
        s = equation.strip()
        while True:
            stripped = False
            if s.startswith("$$") and s.endswith("$$") and len(s) >= 4:
                s = s[2:-2].strip()
                stripped = True
            elif s.startswith("$") and s.endswith("$") and len(s) >= 2:
                s = s[1:-1].strip()
                stripped = True
            if s.startswith(r"\ce{") and s.endswith("}") and len(s) >= 5:
                s = s[4:-1].strip()
                stripped = True
            if not stripped:
                break

        # Standardize arrow notations for mhchem
        s = re.sub(r"\\(?:rightarrow|longrightarrow|to)", "->", s)
        s = re.sub(r"\\(?:rightleftharpoons|iff)", "<=>", s)
        s = re.sub(r"<-->", "<=>", s)
        s = re.sub(r"[→⟶]|—>|–>|- >", "->", s)
        s = re.sub(r"⇌", "<=>", s)

        # Clean common OCR 0 vs O substitution
        s = re.sub(r"(^|[+\->\s])0(?=\d|\b)", r"\g<1>O", s)
        s = re.sub(r"([A-Z][a-z]?)0(?=\d|\b)", r"\g<1>O", s)
        s = re.sub(r"([A-Z][a-z]?\d*)0\b", r"\g<1>O", s)
        s = re.sub(r"\bOO(\d+)\b", r"O\1", s)

        # Normalize accidental caret exponents in formula stoichiometry e.g. 2H^2 + O^2 -> 2H2 + O2
        s = re.sub(r"([A-Za-z])\^\{?(\d+)\}?", r"\g<1>\g<2>", s)

        return rf"\ce{{{s}}}"

    @classmethod
    def wrap_multiline_aligned(cls, latex: str) -> str:
        r"""
        Wraps multi-line equations in \begin{aligned}...\end{aligned} if multiple
        lines with line breaks (\\\\) or alignments (&) are present and not already wrapped.
        """
        s = latex.strip()
        if not s:
            return s

        # Already inside an environment?
        if s.startswith(r"\begin{") and s.endswith(r"}"):
            return s

        # Check for multiple lines or alignment points
        has_break = r"\\" in s or "\n" in s
        has_align = "&" in s

        if has_break or has_align:
            # Clean split lines
            lines = [line.strip() for line in re.split(r"\\\\|\n+", s) if line.strip()]
            if len(lines) > 1:
                joined = " \\\\\n  ".join(lines)
                return f"\\begin{{aligned}}\n  {joined}\n\\end{{aligned}}"

        return s

    @classmethod
    def normalize_latex(cls, latex: str, wrap_multiline: bool = True) -> str:
        r"""
        Full post-processing normalization:
        1. Strips unnecessary styles (\scriptstyle, \displaystyle)
        2. Balances braces and \left/\right
        3. Normalizes fractions
        4. Applies physics notation formatting
        5. Converts chemistry reactions to \ce{} if detected
        6. Wraps multi-line expressions in aligned if applicable
        """

        if not latex or not latex.strip():
            return ""

        s = latex.strip()

        # Check chemistry reaction first
        if cls.is_chemistry_reaction(s):
            return cls.convert_to_mhchem(s)

        # Strip display/script style noise
        s = re.sub(r"\\(?:scriptstyle|textstyle|displaystyle)\s*", "", s)
        s = re.sub(r"\\operatorname\{(?:surf|sqit|surd)\}", r"\\sqrt", s)
        s = re.sub(r"\b(?:sqit|surf|surd)\b", r"\\sqrt", s)

        # Balance delimiters and braces
        s = cls.repair_balanced_braces(s)
        s = cls.balance_left_right(s)
        s = cls.normalize_fractions(s)

        # Clean colon-wrapped operators x:-:y -> x - y, x:+:y -> x + y
        s = re.sub(r":\s*-\s*:", " - ", s)
        s = re.sub(r":\s*\+\s*:", " + ", s)

        # Truncate autoregressive hallucination repetition loops
        hallucination_triggers = [
            r"(?<=\])\s*\.?\s*\\?theta\s*'?quad.*",
            r"(?<=\))\s*\.?\s*\\?theta\s*'?quad.*",
            r"\s*'?quad\s*\{\s*\(?\s*\{?i\}_\{?\\?theta.*",
            r"\s*\{_z\}\}.*",
            r"\s*\{\s*\{\s*\\exists\s*\^2\s*\}\}.*",
            r"\s*\{_\{?\\?theta\s*,\s*\\?theta.*",
            r"\s*&\{\{\\frac\{\\Delta\}\{\\zeta\}\}\}.*",
            r"\s*&\{\{\\frac\{\\lambda\}\{\\zeta\}\}\}.*",
        ]
        for pat in hallucination_triggers:
            s = re.sub(pat, "", s)

        # Fix OCR superscript and operator hallucinations
        s = re.sub(r"\^\{\s*\\times\s*\}\s*\{?(\d+)\}?", r"^{\1}", s)
        s = re.sub(r"\^\{\s*\\circ\s*\}\s*\{?(\d+)\}?", r"^{\1}", s)
        s = re.sub(r"\^\{\s*\\circ\s*(\d+)\s*\}", r"^{\1}", s)
        s = re.sub(r"\^\{\s*\\(?:mu|lambda|sim|wedge)\s*\}\s*\{?([0-9a-zA-Z]+)\}?", r"^{\1}", s)
        s = re.sub(r"\\rtimes\s*\{?([0-9a-zA-Z]+)\}?", r"^{\1}", s)
        s = re.sub(r"([a-zA-Z0-9])\^\{-\}\s*([0-9a-zA-Z])", r"\1 - \2", s)
        s = re.sub(r"([a-zA-Z0-9])\^\{\+\}\s*([0-9a-zA-Z])", r"\1 + \2", s)

        # Fix variable misidentifications in polynomial contexts (e.g. \zeta = -> y =, \lor = -> y =)
        s = re.sub(r"^\\(?:zeta|vee|xi|lor)\s*(?:\\[!,;]|\s)*=\s*(?:\\[!,;]|\s)*", "y = ", s)

        # Fix physics mass-energy equivalence hallucinations
        s = re.sub(r"E\s*=\s*m\s*[Ggc]\s*(?:\^2|\^\{\\times\}2|\^\{2\}|\\lambda\,2)", "E = m c^2", s)
        s = re.sub(r"\bm\s*\\,?[Ggc]\s*\^\{?\\times\}?2\b", "m c^2", s)

        s = cls.normalize_physics_notation(s)
        # Escape unescaped % signs (which would otherwise comment out the rest of the LaTeX string)
        s = re.sub(r"(?<!\\)%", r"\%", s)

        if wrap_multiline:
            s = cls.wrap_multiline_aligned(s)

        return s

    @classmethod
    def validate_latex(cls, latex: str) -> Dict[str, Any]:
        """
        Validates LaTeX expression for syntax correctness and KaTeX compatibility.
        Returns:
            {
                "valid": bool,
                "repaired_latex": str,
                "warnings": List[str],
                "error": Optional[str]
            }
        """
        warnings_list: List[str] = []
        if not latex or not latex.strip():
            return {
                "valid": True,
                "repaired_latex": "",
                "warnings": ["Empty LaTeX string"],
                "error": None
            }

        s = latex.strip()

        # 1. Check balanced braces
        balanced, opens, closes = cls.check_balanced_braces(s)
        if not balanced:
            warnings_list.append(f"Unbalanced curly braces: {opens} open, {closes} close (auto-repaired)")
            s = cls.repair_balanced_braces(s)

        # 2. Check \left and \right
        lefts = len(re.findall(r"\\left(?![a-zA-Z])", s))
        rights = len(re.findall(r"\\right(?![a-zA-Z])", s))
        if lefts != rights:
            warnings_list.append(f"Unmatched \\left ({lefts}) and \\right ({rights}) delimiters (auto-repaired)")
            s = cls.balance_left_right(s)

        # 3. Check environments \begin{X} and \end{X}
        begins = re.findall(r"\\begin\{([^}]+)\}", s)
        ends = re.findall(r"\\end\{([^}]+)\}", s)
        if begins != ends:
            missing_ends = [b for b in begins if b not in ends]
            if missing_ends:
                warnings_list.append(f"Unclosed LaTeX environments: {missing_ends} (auto-repaired)")
                for env in reversed(missing_ends):
                    s += f"\n\\end{{{env}}}"

        # 4. Check for OCR artifacts
        artifacts = [
            (r"\b(?:surf|sqit|surd)\b", "Recognized artifact instead of \\sqrt"),
            (r"\[object Object\]", "Malformed object artifact"),
            (r"\\undefined", "Undefined token"),
        ]
        for pat, desc in artifacts:
            if re.search(pat, s, re.I):
                warnings_list.append(f"Potential OCR artifact detected: {desc}")

        is_valid = len(warnings_list) == 0 or all("auto-repaired" in w for w in warnings_list)

        return {
            "valid": is_valid,
            "repaired_latex": s,
            "warnings": warnings_list,
            "error": None if is_valid else "; ".join(warnings_list)
        }
