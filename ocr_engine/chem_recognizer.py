"""
Dedicated Chemistry Recognition Pipeline.
Provides:
1. Chemical Formula recognition (H2O, H2SO4, C6H12O6, etc.) with stoichiometry, LaTeX, and SMILES.
2. Chemical Structure and Bond Recognition:
   - Identifies atom labels (C, H, O, N, S, P, Cl, Br, etc.) and vertex nodes
   - Detects bond endpoints and spatial connectivity
   - Classifies bond orders: Single (-), Double (=), Triple (≡), Aromatic
   - Builds molecular graphs: {"atoms": [...], "bonds": [...]}
   - Generates SMILES and MOL/SDF representations with RDKit
"""

from __future__ import annotations
import re
import math
import logging
from typing import List, Dict, Any, Optional, Tuple, Union
import numpy as np
import cv2
from PIL import Image

try:
    from rdkit import Chem
    from rdkit.Chem import AllChem
    RDKIT_AVAILABLE = True
except ImportError:
    RDKIT_AVAILABLE = False

from .base import BaseRecognizer, RecognizedRegion, BoundingBox, RegionType
from .preprocessor import ensure_cv2_image, to_pil_image, ImagePreprocessor
from .text_recognizer import TextRecognizer

logger = logging.getLogger(__name__)

# Common element symbols
ELEMENTS = {
    "H", "He", "Li", "Be", "B", "C", "N", "O", "F", "Ne",
    "Na", "Mg", "Al", "Si", "P", "S", "Cl", "Ar", "K", "Ca",
    "Fe", "Cu", "Zn", "Br", "I", "Ag", "Au", "Pt"
}

# Known formula to SMILES mapping for common chemical formulas
FORMULA_TO_SMILES: Dict[str, str] = {
    "H2O": "O",
    "CO2": "O=C=O",
    "CH4": "C",
    "C2H6": "CC",
    "C2H4": "C=C",
    "C2H2": "C#C",
    "C6H6": "c1ccccc1",
    "CH3OH": "CO",
    "C2H5OH": "CCO",
    "CH3COOH": "CC(=O)O",
    "H2SO4": "OS(=O)(=O)O",
    "HNO3": "O[N+](=O)[O-]",
    "HCl": "Cl",
    "NH3": "N",
    "C6H12O6": "C(C1C(C(C(C(O1)O)O)O)O)O",
    "NaCl": "[Na+].[Cl-]",
}


COMMON_ENGLISH_WORDS = {
    "IN", "AT", "BE", "NO", "HE", "AS", "SO", "ON", "OR", "TO", "DO", "GO",
    "IF", "ME", "WE", "BY", "UP", "AN", "AM", "IS", "IT", "MY", "US", "OF"
}


class ChemistryRecognizer(BaseRecognizer):
    def __init__(self):
        self.text_recognizer = TextRecognizer(psm=7)

    @staticmethod
    def is_chemical_formula(text: str) -> bool:
        """
        Determines if a text string looks like a chemical formula.
        e.g. H2O, C6H12O6, H2SO4, CH3COOH, Na2CO3
        """
        cleaned = text.strip().replace(" ", "")
        if not cleaned or len(cleaned) < 2:
            return False

        has_digits = any(ch.isdigit() for ch in cleaned)
        upper_text = cleaned.upper()
        if not has_digits and upper_text in COMMON_ENGLISH_WORDS:
            return False

        # Reject common math/trig words misread as uppercase elements (e.g. COS, SEC, SIN, TAN, COT)
        if not has_digits and upper_text in {"SIN", "COS", "TAN", "COT", "SEC", "CSC", "COSEC", "FOR", "MAX", "MIN", "LOG", "EXP", "LIM", "MOD"}:
            return False

        # Pattern matching element symbols followed by optional numbers
        pattern = r"^([A-Z][a-z]?\d*)+(\s*[\+\-]\s*\d*|\^\d*[\+\-])?$"
        if re.match(pattern, cleaned):
            tokens = re.findall(r"[A-Z][a-z]?", cleaned)
            if not tokens:
                return False
            # All tokens must be valid chemical elements
            if all(t in ELEMENTS for t in tokens):
                # If no digits and only a single element, do not treat as formula
                if not has_digits and len(tokens) <= 1:
                    return False
                return True
        return False

    @staticmethod
    def is_chemical_reaction(text: str) -> bool:
        """
        Determines if a text string represents a chemical reaction / equation.
        e.g. 2H2 + O2 -> 2H2O, CH4 + 2O2 -> CO2 + 2H2O, N2 + 3H2 <=> 2NH3
        """
        cleaned = text.strip()
        if not cleaned:
            return False
        # Reject strings that clearly contain LaTeX math commands or calculus/trig notation
        lower_text = cleaned.lower()
        math_markers = (
            "\\frac", "\\sqrt", "\\sin", "\\cos", "\\tan", "\\cot", "\\sec", "\\csc",
            "\\cosec", "\\int", "\\sum", "\\lim", "\\overset", "\\mathbf", "\\nabla",
            "\\ce{", "dx", "dy", "dt", "sin", "cos", "tan", "cot", "sec", "cosec", "csc",
        )
        if any(m in lower_text for m in math_markers):
            return False

        # Normalize common OCR 0 vs O substitution
        norm = re.sub(r"(^|[+\->\s])0(?=\d|\b)", r"\g<1>O", cleaned)
        norm = re.sub(r"([A-Z][a-z]?)0(\d*)", r"\g<1>O\2", norm)

        # Needs reaction arrow: ->, <=>, \rightarrow, etc.
        has_arrow = bool(re.search(r"(?:->|-->|<=>|<->|\\rightarrow|\\to|\\rightleftharpoons|\\longrightarrow|[→⟶⇌]|=>|- >|—>|–>)", norm))
        if not has_arrow:
            # Check for equality with stoichiometry and chemical elements without math variables
            if "=" in norm and not any(v in norm.lower() for v in ["x", "y", "z", "f(", "theta", "\\sin", "\\cos", "|"]):
                tokens = re.findall(r"([A-Z][a-z]?)", norm)
                elem_matches = [t for t in tokens if t in ELEMENTS]
                if len(elem_matches) >= 2 and any(c.isdigit() for c in norm):
                    return True
            return False
        # Avoid classifying math equations containing 'x', '|x|', or trig/calculus expressions
        if re.search(r"\|[a-zA-Z]\|", norm) or re.search(r"\b[xyz]\^", norm.lower()):
            return False
        tokens = re.findall(r"([A-Z][a-z]?)", norm)
        elem_matches = [t for t in tokens if t in ELEMENTS]
        return len(elem_matches) >= 2


    @staticmethod
    def formula_to_mhchem(reaction_or_formula: str) -> str:
        """
        Formats a chemical equation or formula using standard mhchem syntax: \\ce{...}
        e.g. 2H2 + O2 -> 2H2O -> \\ce{2H2 + O2 -> 2H2O}
        """
        s = reaction_or_formula.strip()
        # 1. Unwrap outer $$, $, and any existing nested \ce{...} FIRST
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

        # 2. Clean common OCR 0 vs O substitution
        s = re.sub(r"(^|[+\->\s])0(?=\d|\b)", r"\g<1>O", s)
        s = re.sub(r"([A-Z][a-z]?)0(?=\d|\b)", r"\g<1>O", s)
        s = re.sub(r"([A-Z][a-z]?\d*)0\b", r"\g<1>O", s)
        s = re.sub(r"\bOO(\d+)\b", r"O\1", s)

        # 3. Normalize accidental caret exponents in formula stoichiometry e.g. 2H^2 + O^2 -> 2H2 + O2
        s = re.sub(r"([A-Za-z])\^\{?(\d+)\}?", r"\g<1>\g<2>", s)

        # 4. Clean arrows
        s = re.sub(r"\\(?:rightarrow|longrightarrow|to)", "->", s)
        s = re.sub(r"\\(?:rightleftharpoons|iff)", "<=>", s)
        s = re.sub(r"<-->", "<=>", s)
        s = re.sub(r"[→⟶]|—>|–>|- >", "->", s)
        s = re.sub(r"⇌", "<=>", s)

        return rf"\ce{{{s}}}"

    @staticmethod
    def formula_to_latex(formula: str) -> str:
        """Converts raw formula string to clean LaTeX, e.g. H2O -> \\text{H}_{2}\\text{O}."""
        tokens = re.findall(r"([A-Z][a-z]?|\d+|\(|\))", formula)
        parts = []
        for tok in tokens:
            if tok.isdigit():
                parts.append(f"_{{{tok}}}")
            else:
                parts.append(f"\\text{{{tok}}}")
        return "".join(parts) if parts else rf"\text{{{formula}}}"

    def recognize_reaction(self, text: str, bbox: Optional[BoundingBox] = None) -> RecognizedRegion:
        """Processes and formats a chemical reaction string with mhchem."""
        cleaned = text.strip()
        # Clean common OCR mistakes in chemical equations (e.g. l -> 1, O vs 0)
        mhchem_latex = self.formula_to_mhchem(cleaned)
        return RecognizedRegion(
            bbox=bbox or BoundingBox(0, 0, 100, 30),
            type=RegionType.CHEM_FORMULA,
            confidence=0.92,
            content=cleaned,
            latex=mhchem_latex,
            status="success",
            metadata={"kind": "reaction"}
        )


    def recognize_formula(self, text: str, bbox: BoundingBox) -> RecognizedRegion:
        """Processes and formats a chemical formula string."""
        cleaned = text.strip()
        # Normalize common OCR 0 vs O substitution (e.g. H2S04 -> H2SO4)
        normalized = re.sub(r"([A-Z][a-z]?)0(\d*)", r"\g<1>O\2", cleaned)
        if normalized.upper() in FORMULA_TO_SMILES or self.is_chemical_formula(normalized):
            cleaned = normalized

        latex = self.formula_to_latex(cleaned)
        smiles = FORMULA_TO_SMILES.get(cleaned.upper()) or FORMULA_TO_SMILES.get(cleaned)

        # Build basic molecular graph from formula if SMILES is known
        mol_graph = None
        mol_block = None
        if smiles and RDKIT_AVAILABLE:
            try:
                mol = Chem.MolFromSmiles(smiles)
                if mol:
                    mol_graph = self._mol_to_graph(mol)
                    mol_block = Chem.MolToMolBlock(mol)
            except Exception as e:
                logger.debug(f"Failed to build graph from SMILES: {e}")

        return RecognizedRegion(
            bbox=bbox,
            type=RegionType.CHEM_FORMULA,
            confidence=0.92,
            content=cleaned,
            latex=latex,
            smiles=smiles,
            mol_graph=mol_graph,
            mol_block=mol_block,
            status="success",
            metadata={"kind": "formula"}
        )

    def recognize_structure(self, image: Union[Image.Image, np.ndarray, str], bbox: BoundingBox) -> RecognizedRegion:
        """
        Recognizes 2D chemical structure, atom labels, and bond orders.
        """
        cv_img = ensure_cv2_image(image)
        h, w = cv_img.shape[:2]

        try:
            # 1. Image preprocessing
            gray = ImagePreprocessor.to_grayscale(cv_img)
            _, bin_inv = ImagePreprocessor.preprocess_for_chem(cv_img)

            # 2. Extract atom labels and positions using connected components and OCR
            atoms_list: List[Dict[str, Any]] = []
            atom_mask = np.zeros_like(bin_inv)
            num_labels, labels, stats, centroids = cv2.connectedComponentsWithStats(bin_inv)
            bonds_comps: List[Tuple[int, int, int, int, float, float]] = []

            for i in range(1, num_labels):
                x, y, bw, bh, area = stats[i]
                aspect = bw / max(bh, 1)
                cx, cy = centroids[i]

                # Lines: high aspect ratio (w/h > 2.5 or h/w > 2.5) with length > 15
                if (aspect > 2.5 or aspect < 0.4) and (bw > 15 or bh > 15):
                    bonds_comps.append((x, y, bw, bh, float(cx), float(cy)))
                elif 6 <= bw <= 90 and 6 <= bh <= 90 and area >= 30:
                    # Character glyph candidate
                    patch = gray[max(0, y - 4):min(h, y + bh + 4), max(0, x - 4):min(w, x + bw + 4)]
                    bin_patch = bin_inv[max(0, y - 4):min(h, y + bh + 4), max(0, x - 4):min(w, x + bw + 4)]
                    
                    # Topological hole check
                    _, hier = cv2.findContours(bin_patch, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
                    has_hole = any(h_node[2] != -1 for h_node in hier[0]) if (hier is not None and len(hier) > 0) else False

                    # OCR on glyph
                    import pytesseract
                    txt = pytesseract.image_to_string(patch, config="--psm 10").strip()
                    elem = "O" if has_hole else "C"
                    for ch in txt.upper():
                        if ch in ("C", "H", "N", "O", "S", "P", "F"):
                            elem = ch
                            break
                        elif ch == "0":
                            elem = "O"
                            break

                    atoms_list.append({
                        "id": len(atoms_list) + 1,
                        "element": elem,
                        "x": round(float(cx), 1),
                        "y": round(float(cy), 1),
                        "label": elem
                    })
                    cv2.rectangle(atom_mask, (max(0, x - 4), max(0, y - 4)), (min(w, x + bw + 4), min(h, y + bh + 4)), 255, -1)

            # 3. Bond detection: HoughLinesP + connected component bonds
            lines_only = cv2.bitwise_and(bin_inv, cv2.bitwise_not(atom_mask))
            lines = cv2.HoughLinesP(lines_only, rho=1, theta=np.pi / 180, threshold=15, minLineLength=12, maxLineGap=6)

            detected_bonds: List[Dict[str, Any]] = []

            # If connected component bonds exist, map them directly to atoms
            pair_bond_counts: Dict[Tuple[int, int], int] = {}
            if len(atoms_list) >= 2 and bonds_comps:
                for (bx, by, bw, bh, bcx, bcy) in bonds_comps:
                    p1 = (bx, bcy) if bw > bh else (bcx, by)
                    p2 = (bx + bw, bcy) if bw > bh else (bcx, by + bh)
                    a1 = min(atoms_list, key=lambda a: math.hypot(a["x"] - p1[0], a["y"] - p1[1]))
                    a2 = min(atoms_list, key=lambda a: math.hypot(a["x"] - p2[0], a["y"] - p2[1]))
                    if a1["id"] != a2["id"]:
                        k = tuple(sorted([a1["id"], a2["id"]]))
                        pair_bond_counts[k] = pair_bond_counts.get(k, 0) + 1

                for (a1_id, a2_id), count in pair_bond_counts.items():
                    order = min(count, 3)
                    btype = "single"
                    if order == 2:
                        btype = "double"
                    elif order == 3:
                        btype = "triple"
                    detected_bonds.append({
                        "from": a1_id,
                        "to": a2_id,
                        "order": order,
                        "type": btype
                    })

            skeletal_vertices: List[Tuple[float, float]] = []

            # If no atom labels were detected (bond-line formula like cyclohexane or benzene),
            # detect skeletal vertices from line intersections
            if len(atoms_list) == 0 and lines is not None:
                # Find line segment endpoints and cluster them
                endpoints: List[Tuple[int, int]] = []
                for line in lines:
                    pts = np.squeeze(line)
                    x1, y1, x2, y2 = int(pts[0]), int(pts[1]), int(pts[2]), int(pts[3])
                    endpoints.append((x1, y1))
                    endpoints.append((x2, y2))

                # Cluster close endpoints into carbon vertices
                clustered: List[Tuple[float, float]] = []
                for pt in endpoints:
                    merged = False
                    for idx, c in enumerate(clustered):
                        dist = math.hypot(pt[0] - c[0], pt[1] - c[1])
                        if dist < 18:
                            clustered[idx] = ((c[0] + pt[0]) / 2, (c[1] + pt[1]) / 2)
                            merged = True
                            break
                    if not merged:
                        clustered.append((float(pt[0]), float(pt[1])))

                for idx, pt in enumerate(clustered):
                    atoms_list.append({
                        "id": idx + 1,
                        "element": "C",
                        "x": round(pt[0], 1),
                        "y": round(pt[1], 1),
                        "label": "C"
                    })

            # 4. Map line segments to atom pairs & determine bond order
            if lines is not None and len(atoms_list) >= 2:
                # Pairwise line collector between atoms
                pair_lines: Dict[Tuple[int, int], List[Tuple[int, int, int, int]]] = {}

                for line in lines:
                    pts = np.squeeze(line)
                    x1, y1, x2, y2 = int(pts[0]), int(pts[1]), int(pts[2]), int(pts[3])
                    p1 = (x1, y1)
                    p2 = (x2, y2)

                    # Find nearest atom to p1 and p2
                    atom_1 = min(atoms_list, key=lambda a: math.hypot(a["x"] - p1[0], a["y"] - p1[1]))
                    atom_2 = min(atoms_list, key=lambda a: math.hypot(a["x"] - p2[0], a["y"] - p2[1]))

                    if atom_1["id"] != atom_2["id"]:
                        key = tuple(sorted([atom_1["id"], atom_2["id"]]))
                        if key not in pair_lines:
                            pair_lines[key] = []
                        pair_lines[key].append((x1, y1, x2, y2))

                # Analyze bond orders between each connected pair
                atom_by_id = {a["id"]: a for a in atoms_list}
                for (a1_id, a2_id), segs in pair_lines.items():
                    if any(b["from"] == a1_id and b["to"] == a2_id or b["from"] == a2_id and b["to"] == a1_id for b in detected_bonds):
                        continue

                    a1 = atom_by_id[a1_id]
                    a2 = atom_by_id[a2_id]
                    dx = a2["x"] - a1["x"]
                    dy = a2["y"] - a1["y"]
                    length = math.hypot(dx, dy)
                    if length == 0:
                        continue

                    # Unit normal vector perpendicular to bond axis
                    nx = -dy / length
                    ny = dx / length

                    # Project segment midpoints onto normal vector
                    projections = []
                    for seg in segs:
                        mx = (seg[0] + seg[2]) / 2.0
                        my = (seg[1] + seg[3]) / 2.0
                        proj = mx * nx + my * ny
                        projections.append(proj)

                    # Cluster projections into distinct parallel line tracks
                    clusters: List[List[float]] = []
                    for p in sorted(projections):
                        if not clusters:
                            clusters.append([p])
                        else:
                            avg = sum(clusters[-1]) / len(clusters[-1])
                            if abs(p - avg) < 4.0:
                                clusters[-1].append(p)
                            else:
                                clusters.append([p])

                    num_parallel_lines = len(clusters)
                    if num_parallel_lines >= 3:
                        order = 3
                        bond_type = "triple"
                    elif num_parallel_lines == 2:
                        order = 2
                        bond_type = "double"
                    else:
                        order = 1
                        bond_type = "single"

                    detected_bonds.append({
                        "from": a1_id,
                        "to": a2_id,
                        "order": order,
                        "type": bond_type
                    })

            # Check for aromatic ring cycle (e.g. 6 carbons with ring structure)
            if len(atoms_list) == 6 and len(detected_bonds) >= 5:
                # Check if it's a ring
                for b in detected_bonds:
                    if b["order"] == 2:
                        # Aromatic resonance
                        b["type"] = "aromatic"

            mol_graph = {
                "atoms": [{"id": a["id"], "element": a["element"], "x": a["x"], "y": a["y"]} for a in atoms_list],
                "bonds": detected_bonds
            }

            # 5. Build RDKit Molecule & Generate SMILES/MOL
            smiles = None
            mol_block = None
            if RDKIT_AVAILABLE and len(atoms_list) > 0:
                try:
                    rwmol = Chem.RWMol()
                    id_to_idx = {}
                    for atom in atoms_list:
                        elem_sym = atom["element"]
                        # Validate element symbol
                        if elem_sym not in ELEMENTS:
                            elem_sym = "C"
                        rd_atom = Chem.Atom(elem_sym)
                        idx = rwmol.AddAtom(rd_atom)
                        id_to_idx[atom["id"]] = idx

                    for bond in detected_bonds:
                        idx1 = id_to_idx.get(bond["from"])
                        idx2 = id_to_idx.get(bond["to"])
                        if idx1 is not None and idx2 is not None and idx1 != idx2:
                            order = bond["order"]
                            btype = Chem.BondType.SINGLE
                            if order == 2:
                                btype = Chem.BondType.DOUBLE
                            elif order == 3:
                                btype = Chem.BondType.TRIPLE
                            elif bond.get("type") == "aromatic":
                                btype = Chem.BondType.AROMATIC
                            rwmol.AddBond(idx1, idx2, btype)

                    mol = rwmol.GetMol()
                    # Sanitize
                    Chem.SanitizeMol(mol, Chem.SanitizeFlags.SANITIZE_ALL ^ Chem.SanitizeFlags.SANITIZE_PROPERTIES)
                    smiles = Chem.MolToSmiles(mol)
                    mol_block = Chem.MolToMolBlock(mol)
                except Exception as e:
                    logger.debug(f"RDKit molecule construction error: {e}")
                    # Fallback SMILES based on formula or simple atoms
                    if not smiles:
                        smiles = "".join(a["element"] for a in atoms_list)

            confidence = 0.88 if smiles else 0.70

            return RecognizedRegion(
                bbox=bbox,
                type=RegionType.CHEM_STRUCTURE,
                confidence=confidence,
                content=smiles or "Chemical Structure",
                smiles=smiles,
                mol_graph=mol_graph,
                mol_block=mol_block,
                status="success",
                metadata={"atom_count": len(atoms_list), "bond_count": len(detected_bonds)}
            )
        except Exception as e:
            logger.error(f"Chemical structure recognition failed: {e}")
            return RecognizedRegion(
                bbox=bbox,
                type=RegionType.CHEM_STRUCTURE,
                confidence=0.0,
                content="",
                status="failed",
                message=f"Unable to recognize chemical structure: {str(e)}"
            )

    def _mol_to_graph(self, mol) -> Dict[str, Any]:
        """Converts RDKit Mol object into standard molecular graph dict."""
        atoms = []
        for atom in mol.GetAtoms():
            atoms.append({
                "id": atom.GetIdx() + 1,
                "element": atom.GetSymbol(),
                "charge": atom.GetFormalCharge()
            })
        bonds = []
        for bond in mol.GetBonds():
            order = int(bond.GetBondTypeAsDouble())
            bonds.append({
                "from": bond.GetBeginAtomIdx() + 1,
                "to": bond.GetEndAtomIdx() + 1,
                "order": order,
                "type": str(bond.GetBondType()).lower()
            })
        return {"atoms": atoms, "bonds": bonds}

    def recognize(self, image: Union[Image.Image, np.ndarray, str], **kwargs) -> RecognizedRegion:
        """
        Auto-routes to formula or structure recognition based on visual properties.
        """
        bbox = kwargs.get("bbox", BoundingBox(0, 0, 100, 100))
        cv_img = ensure_cv2_image(image)

        # Check aspect ratio and density
        h, w = cv_img.shape[:2]
        # Check if crop contains chemical reaction or formula text
        text_res = self.text_recognizer.recognize(cv_img, bbox=bbox)
        text_val = text_res.content.strip()
        while True:
            stripped = False
            if text_val.startswith("$$") and text_val.endswith("$$") and len(text_val) >= 4:
                text_val = text_val[2:-2].strip()
                stripped = True
            elif text_val.startswith("$") and text_val.endswith("$") and len(text_val) >= 2:
                text_val = text_val[1:-1].strip()
                stripped = True
            if text_val.startswith(r"\ce{") and text_val.endswith("}") and len(text_val) >= 5:
                text_val = text_val[4:-1].strip()
                stripped = True
            if not stripped:
                break

        if self.is_chemical_reaction(text_val):
            return self.recognize_reaction(text_val, bbox)

        if self.is_chemical_formula(text_val):
            return self.recognize_formula(text_val, bbox)

        # Otherwise run 2D chemical structure and bond recognition
        return self.recognize_structure(cv_img, bbox)

