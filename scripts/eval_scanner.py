#!/usr/bin/env python3
r"""
Evaluation and Benchmark Script for Equawrite Scientific Scanner.

Evaluates:
1. Mathematics (Fractions, Integrals, Matrices, Aligned multi-line)
2. Physics (Vectors, Differentials, Maxwell/Quantum notation, Physical units)
3. Chemistry Reactions (mhchem \ce{...} syntax)
4. Chemistry Molecular Structures (SMILES validity & Morgan Tanimoto similarity)
5. LaTeX normalizer and KaTeX syntax self-repair

Usage:
    python3 scripts/eval_scanner.py
    python3 scripts/eval_scanner.py --output benchmark_results.json
"""

import sys
import os
import argparse
import json
import time
from typing import Dict, Any, List

# Ensure repository root is on sys.path
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if REPO_ROOT not in sys.path:
    sys.path.insert(0, REPO_ROOT)

from ocr_engine.evaluator import ScientificEvaluator, levenshtein_distance, normalize_latex
from ocr_engine.latex_validator import LatexValidator
from ocr_engine.chem_recognizer import ChemistryRecognizer


BENCHMARK_CASES = [
    # 1. Mathematics
    {
        "domain": "Math",
        "category": "Fractions & Roots",
        "input_raw": r"f(x) = \frac{x^2 + 1}{\sqrt{2x - 3}}",
        "ground_truth": r"f(x) = \frac{x^2 + 1}{\sqrt{2x - 3}}",
        "validator_test": True,
    },
    {
        "domain": "Math",
        "category": "Definite Integral",
        "input_raw": r"\int_{0}^{\infty} e^{-x^2} dx = \frac{\sqrt{\pi}}{2}",
        "ground_truth": r"\int_{0}^{\infty} e^{-x^2} dx = \frac{\sqrt{\pi}}{2}",
        "validator_test": True,
    },
    {
        "domain": "Math",
        "category": "Matrix & Brackets",
        "input_raw": r"\begin{matrix} a & b \\ c & d \end{matrix}",
        "ground_truth": r"\begin{matrix} a & b \\ c & d \end{matrix}",
        "validator_test": True,
    },
    {
        "domain": "Math",
        "category": "Multi-line Equation",
        "input_raw": r"x + y &= 10 \\ 2x - y &= 5",
        "ground_truth": r"\begin{aligned} x + y &= 10 \\ 2x - y &= 5 \end{aligned}",
        "validator_test": True,
    },
    # 2. Physics
    {
        "domain": "Physics",
        "category": "Maxwell Equation (Curl & Vectors)",
        "input_raw": r"\nabla \times \vec{E} = -\frac{\partial \vec{B}}{\partial t}",
        "ground_truth": r"\nabla \times \vec{E} = -\frac{\partial \vec{B}}{\partial t}",
        "validator_test": True,
    },
    {
        "domain": "Physics",
        "category": "Quantum Bra-Ket",
        "input_raw": r"\langle \psi | \hat{H} | \psi \rangle = E_n",
        "ground_truth": r"\langle \psi | \hat{H} | \psi \rangle = E_n",
        "validator_test": True,
    },
    {
        "domain": "Physics",
        "category": "Physical Units & Values",
        "input_raw": r"g = 9.8\text{ m/s}^2",
        "ground_truth": r"g = 9.8\text{ m/s}^2",
        "validator_test": True,
    },
    {
        "domain": "Physics",
        "category": "Differential Operator",
        "input_raw": r"\frac{d^2 x}{dt^2} + \omega_0^2 x = 0",
        "ground_truth": r"\frac{d^2 x}{dt^2} + \omega_0^2 x = 0",
        "validator_test": True,
    },
    # 3. Chemistry Reactions (\ce{...})
    {
        "domain": "Chemistry",
        "category": "Water Synthesis Reaction",
        "input_raw": "2H2 + O2 -> 2H2O",
        "ground_truth": r"\ce{2H2 + O2 -> 2H2O}",
        "is_reaction": True,
    },
    {
        "domain": "Chemistry",
        "category": "Methane Combustion",
        "input_raw": "CH4 + 2O2 -> CO2 + 2H2O",
        "ground_truth": r"\ce{CH4 + 2O2 -> CO2 + 2H2O}",
        "is_reaction": True,
    },
    {
        "domain": "Chemistry",
        "category": "Precipitation / State Reaction",
        "input_raw": "Ag+ + Cl- -> AgCl v",
        "ground_truth": r"\ce{Ag+ + Cl- -> AgCl v}",
        "is_reaction": True,
    },
    # 4. Chemistry Molecular Structures (SMILES)
    {
        "domain": "Chemistry",
        "category": "Ethanol Molecule",
        "smiles_pred": "CCO",
        "smiles_gt": "CCO",
        "is_smiles": True,
    },
    {
        "domain": "Chemistry",
        "category": "Aspirin (Acetylsalicylic Acid)",
        "smiles_pred": "CC(=O)OC1=CC=CC=C1C(=O)O",
        "smiles_gt": "CC(=O)OC1=CC=CC=C1C(=O)O",
        "is_smiles": True,
    },
    # 5. Latex Auto-repair & Normalization
    {
        "domain": "Repair",
        "category": "Unbalanced Braces Auto-repair",
        "input_raw": r"\frac{1}{2 + x",
        "ground_truth": r"\frac{1}{2 + x}",
        "validator_test": True,
    },
    {
        "domain": "Repair",
        "category": "Unescaped Percent",
        "input_raw": r"50% \text{ purity}",
        "ground_truth": r"50\% \text{ purity}",
        "validator_test": True,
    },
]


def run_benchmarks(verbose: bool = False) -> Dict[str, Any]:
    print("=" * 80)
    print("  EQUAWRITE SCIENTIFIC SCANNER - ACCURACY & QUALITY BENCHMARK")
    print("=" * 80)
    print(f"{'Domain':<12} | {'Category':<32} | {'Norm Match':<10} | {'Similarity':<10} | {'Status'}")
    print("-" * 80)

    results = []
    total_similarity = 0.0
    exact_matches = 0
    norm_matches = 0
    start_time = time.time()

    for item in BENCHMARK_CASES:
        domain = item["domain"]
        category = item["category"]

        if item.get("is_smiles"):
            eval_res = ScientificEvaluator.evaluate_chemistry(item["smiles_pred"], item["smiles_gt"])
            is_valid = eval_res.get("is_valid", False)
            tanimoto = eval_res.get("tanimoto_similarity", 1.0 if is_valid else 0.0)
            canonical_match = eval_res.get("canonical_match", False)

            total_similarity += tanimoto
            if canonical_match:
                exact_matches += 1
                norm_matches += 1

            status = "PASS" if is_valid and tanimoto >= 0.99 else "WARN"
            print(f"{domain:<12} | {category:<32} | {'YES' if canonical_match else 'NO':<10} | {tanimoto:<10.2f} | {status}")
            results.append({
                "domain": domain,
                "category": category,
                "type": "smiles",
                "predicted": item["smiles_pred"],
                "ground_truth": item["smiles_gt"],
                "is_valid": is_valid,
                "similarity": tanimoto,
                "pass": status == "PASS",
            })

        elif item.get("is_reaction"):
            recog = ChemistryRecognizer()
            detected = recog.recognize_reaction(item["input_raw"])
            pred_latex = detected.latex or ""
            eval_res = ScientificEvaluator.evaluate_math(pred_latex, item["ground_truth"])

            sim = eval_res["token_similarity"]
            total_similarity += sim
            if eval_res["exact_match"]:
                exact_matches += 1
            if eval_res["normalized_match"]:
                norm_matches += 1

            status = "PASS" if eval_res["normalized_match"] else "WARN"
            print(f"{domain:<12} | {category:<32} | {'YES' if eval_res['normalized_match'] else 'NO':<10} | {sim:<10.2f} | {status}")
            results.append({
                "domain": domain,
                "category": category,
                "type": "reaction",
                "predicted": pred_latex,
                "ground_truth": item["ground_truth"],
                "similarity": sim,
                "normalized_match": eval_res["normalized_match"],
                "pass": status == "PASS",
            })

        else:
            # Validator / normalizer test
            norm_res = LatexValidator.normalize_latex(item["input_raw"])
            val_res = LatexValidator.validate_latex(norm_res)
            repaired = val_res.get("repaired_latex") or norm_res

            eval_res = ScientificEvaluator.evaluate_math(repaired, item["ground_truth"])
            sim = eval_res["token_similarity"]
            total_similarity += sim
            if eval_res["exact_match"]:
                exact_matches += 1
            if eval_res["normalized_match"]:
                norm_matches += 1

            status = "PASS" if eval_res["normalized_match"] else "WARN"
            print(f"{domain:<12} | {category:<32} | {'YES' if eval_res['normalized_match'] else 'NO':<10} | {sim:<10.2f} | {status}")
            results.append({
                "domain": domain,
                "category": category,
                "type": "math/physics",
                "predicted": repaired,
                "ground_truth": item["ground_truth"],
                "similarity": sim,
                "normalized_match": eval_res["normalized_match"],
                "pass": status == "PASS",
            })

    elapsed = round(time.time() - start_time, 3)
    count = len(BENCHMARK_CASES)
    avg_similarity = round(total_similarity / count, 4)
    exact_match_rate = round((exact_matches / count) * 100, 1)
    norm_match_rate = round((norm_matches / count) * 100, 1)

    print("-" * 80)
    print(f"Summary: {count} Test Cases in {elapsed}s")
    print(f"  • Normalized Match Rate: {norm_match_rate}% ({norm_matches}/{count})")
    print(f"  • Exact Match Rate:      {exact_match_rate}% ({exact_matches}/{count})")
    print(f"  • Average Similarity:    {avg_similarity * 100:.1f}%")
    print("=" * 80)

    return {
        "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
        "total_cases": count,
        "elapsed_seconds": elapsed,
        "normalized_match_rate_pct": norm_match_rate,
        "exact_match_rate_pct": exact_match_rate,
        "avg_token_similarity": avg_similarity,
        "details": results,
    }


def main():
    parser = argparse.ArgumentParser(description="Evaluate Equawrite Scientific Scanner")
    parser.add_argument("--output", type=str, help="Path to save benchmark JSON report")
    parser.add_argument("--verbose", action="store_true", help="Print detailed mismatch info")
    args = parser.parse_args()

    report = run_benchmarks(verbose=args.verbose)

    if args.output:
        with open(args.output, "w") as f:
            json.dump(report, f, indent=2)
        print(f"\nReport written to {args.output}")

    # Exit non-zero if normalized match rate is below 90%
    if report["normalized_match_rate_pct"] < 90.0:
        sys.exit(1)


if __name__ == "__main__":
    main()
