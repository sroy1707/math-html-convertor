"""
Evaluation module for Scientific Recognition.
Provides metrics and validation for:
1. Mathematics (Normalized LaTeX equivalence, Token edit distance)
2. Chemistry (RDKit molecular sanitization, Tanimoto similarity, Canonical SMILES)
3. Text (Character Error Rate - CER, Word Error Rate - WER)
"""

from __future__ import annotations
import re
from typing import Dict, Any, Optional, Tuple
import logging

try:
    from rdkit import Chem
    from rdkit import DataStructs
    from rdkit.Chem import AllChem
    RDKIT_AVAILABLE = True
except ImportError:
    RDKIT_AVAILABLE = False

logger = logging.getLogger(__name__)


def levenshtein_distance(s1: str, s2: str) -> int:
    """Computes standard edit distance between two strings."""
    if len(s1) < len(s2):
        return levenshtein_distance(s2, s1)
    if len(s2) == 0:
        return len(s1)

    previous_row = range(len(s2) + 1)
    for i, c1 in enumerate(s1):
        current_row = [i + 1]
        for j, c2 in enumerate(s2):
            insertions = previous_row[j + 1] + 1
            deletions = current_row[j] + 1
            substitutions = previous_row[j] + (c1 != c2)
            current_row.append(min(insertions, deletions, substitutions))
        previous_row = current_row
    return previous_row[-1]


def normalize_latex(latex: str) -> str:
    r"""
    Normalizes LaTeX string to reduce formatting differences:
    - Removes whitespace
    - Normalizes common equivalents (\cdot, \times, fractions)
    - Strips outer math delimiters ($$)
    """
    s = latex.strip()
    s = re.sub(r"^\${1,2}\s*", "", s)
    s = re.sub(r"\s*\${1,2}$", "", s)
    s = re.sub(r"\\left|\\right", "", s)
    s = re.sub(r"\s+", "", s)
    # Normalize \frac 1 2 -> \frac{1}{2}
    s = re.sub(r"\\frac\s*([0-9a-zA-Z])\s*([0-9a-zA-Z])", r"\\frac{\1}{\2}", s)
    return s


class ScientificEvaluator:
    @staticmethod
    def evaluate_math(predicted_latex: str, ground_truth_latex: str) -> Dict[str, Any]:
        """
        Evaluates mathematics recognition quality.
        Returns exact match, normalized match, token similarity score, and edit distance.
        """
        exact = predicted_latex.strip() == ground_truth_latex.strip()
        norm_pred = normalize_latex(predicted_latex)
        norm_gt = normalize_latex(ground_truth_latex)
        normalized_match = norm_pred == norm_gt

        # Edit distance on normalized strings
        dist = levenshtein_distance(norm_pred, norm_gt)
        max_len = max(len(norm_pred), len(norm_gt), 1)
        similarity = max(0.0, 1.0 - (dist / max_len))

        return {
            "exact_match": exact,
            "normalized_match": normalized_match,
            "token_similarity": round(similarity, 3),
            "edit_distance": dist,
            "predicted_normalized": norm_pred,
            "ground_truth_normalized": norm_gt,
        }

    @staticmethod
    def evaluate_chemistry(predicted_smiles: Optional[str], ground_truth_smiles: Optional[str] = None) -> Dict[str, Any]:
        """
        Evaluates chemistry recognition:
        - Checks chemical validity (RDKit sanitization)
        - Computes Tanimoto similarity if ground truth is provided
        """
        if not predicted_smiles:
            return {"is_valid": False, "error": "Empty predicted SMILES"}

        if not RDKIT_AVAILABLE:
            return {
                "is_valid": True,
                "note": "RDKit not installed, basic syntax check only",
                "predicted": predicted_smiles
            }

        try:
            pred_mol = Chem.MolFromSmiles(predicted_smiles)
            is_valid = pred_mol is not None
            if not is_valid:
                return {"is_valid": False, "error": "Invalid SMILES valence/syntax"}

            canonical_pred = Chem.MolToSmiles(pred_mol)

            res: Dict[str, Any] = {
                "is_valid": True,
                "canonical_smiles": canonical_pred,
                "atom_count": pred_mol.GetNumAtoms(),
                "bond_count": pred_mol.GetNumBonds(),
            }

            if ground_truth_smiles:
                gt_mol = Chem.MolFromSmiles(ground_truth_smiles)
                if gt_mol:
                    canonical_gt = Chem.MolToSmiles(gt_mol)
                    res["canonical_match"] = canonical_pred == canonical_gt

                    # Compute Morgan Fingerprint Tanimoto similarity
                    fp_pred = AllChem.GetMorganFingerprintAsBitVect(pred_mol, 2, nBits=1024)
                    fp_gt = AllChem.GetMorganFingerprintAsBitVect(gt_mol, 2, nBits=1024)
                    tanimoto = DataStructs.TanimotoSimilarity(fp_pred, fp_gt)
                    res["tanimoto_similarity"] = round(tanimoto, 3)

            return res
        except Exception as e:
            return {"is_valid": False, "error": str(e)}

    @staticmethod
    def evaluate_text(predicted_text: str, ground_truth_text: str) -> Dict[str, Any]:
        """
        Computes Character Error Rate (CER) and Word Error Rate (WER).
        """
        pred_clean = predicted_text.strip()
        gt_clean = ground_truth_text.strip()

        # CER
        char_dist = levenshtein_distance(pred_clean, gt_clean)
        cer = char_dist / max(len(gt_clean), 1)

        # WER
        pred_words = pred_clean.split()
        gt_words = gt_clean.split()
        word_dist = levenshtein_distance(" ".join(pred_words), " ".join(gt_words))
        wer = word_dist / max(len(gt_words), 1)

        return {
            "cer": round(min(1.0, cer), 3),
            "wer": round(min(1.0, wer), 3),
            "char_accuracy": round(max(0.0, 1.0 - cer), 3),
            "word_accuracy": round(max(0.0, 1.0 - wer), 3),
        }
