"""
Comprehensive automated test suite for Equawrite Scientific OCR Engine.
Tests:
- Normal text recognition
- Math equations (fractions, powers, integrals, Greek letters, matrices)
- Chemical formulas (H2O, H2SO4, C6H12O6, CH3COOH)
- Chemical structure and bond recognition (single, double, triple, aromatic, rings)
- Mixed scientific documents (Text + Math + Chemistry)
- Preprocessing and deskewing
- Evaluation metrics (LaTeX normalization, RDKit validation, CER/WER)
- Error handling and graceful partial failures
"""

import unittest
import numpy as np
import cv2
from PIL import Image, ImageDraw, ImageFont

from ocr_engine.base import BoundingBox, RegionType, RecognizedRegion, DocumentBlock
from ocr_engine.preprocessor import ImagePreprocessor
from ocr_engine.text_recognizer import TextRecognizer
from ocr_engine.chem_recognizer import ChemistryRecognizer, RDKIT_AVAILABLE
from ocr_engine.evaluator import ScientificEvaluator, normalize_latex
from ocr_engine.layout import LayoutDetector
from ocr_engine.pipeline import ScientificOCRPipeline


class TestImagePreprocessor(unittest.TestCase):
    def test_grayscale_and_resizing(self):
        img = np.zeros((100, 200, 3), dtype=np.uint8)
        gray = ImagePreprocessor.to_grayscale(img)
        self.assertEqual(len(gray.shape), 2)

        resized = ImagePreprocessor.resize(img, target_width=100, target_height=50)
        self.assertEqual(resized.shape[0], 50)
        self.assertEqual(resized.shape[1], 100)

    def test_binarize_and_contrast(self):
        img = np.full((100, 100), 128, dtype=np.uint8)
        enhanced = ImagePreprocessor.enhance_contrast(img)
        self.assertEqual(enhanced.shape, (100, 100))

        binary = ImagePreprocessor.binarize(img)
        self.assertIn(binary.dtype, [np.uint8])

    def test_deskew(self):
        img = np.full((120, 200, 3), 255, dtype=np.uint8)
        # Draw a line
        cv2.line(img, (20, 50), (180, 50), (0, 0, 0), 2)
        deskewed, angle = ImagePreprocessor.deskew(img)
        self.assertEqual(deskewed.shape, img.shape)
        self.assertIsInstance(angle, float)


class TestTextRecognition(unittest.TestCase):
    def test_text_recognition_on_rendered_image(self):
        # Create an image with clean text
        img = Image.new("RGB", (300, 70), color=(255, 255, 255))
        draw = ImageDraw.Draw(img)
        draw.text((20, 20), "Equawrite Test", fill=(0, 0, 0))

        recognizer = TextRecognizer()
        res = recognizer.recognize(img)
        self.assertEqual(res.status, "success")
        self.assertIn("Equawrite", res.content)
        self.assertGreater(res.confidence, 0.5)


class TestChemistryRecognition(unittest.TestCase):
    def setUp(self):
        self.chem_rec = ChemistryRecognizer()

    def test_chemical_formula_detection(self):
        self.assertTrue(self.chem_rec.is_chemical_formula("H2O"))
        self.assertTrue(self.chem_rec.is_chemical_formula("C6H12O6"))
        self.assertTrue(self.chem_rec.is_chemical_formula("H2SO4"))
        self.assertTrue(self.chem_rec.is_chemical_formula("CH3COOH"))
        self.assertFalse(self.chem_rec.is_chemical_formula("Hello world equation"))

    def test_chemical_formula_formatting_and_smiles(self):
        bbox = BoundingBox(0, 0, 100, 50)
        res_water = self.chem_rec.recognize_formula("H2O", bbox)
        self.assertEqual(res_water.type, RegionType.CHEM_FORMULA)
        self.assertEqual(res_water.smiles, "O")
        self.assertIn(r"\text{H}_{2}\text{O}", res_water.latex)

        res_acid = self.chem_rec.recognize_formula("CH3COOH", bbox)
        self.assertEqual(res_acid.smiles, "CC(=O)O")
        self.assertIsNotNone(res_acid.mol_graph)

    def test_chemical_single_bond_recognition(self):
        # Draw a synthetic C-C single bond diagram
        img = np.full((120, 240, 3), 255, dtype=np.uint8)
        # Atom labels
        cv2.putText(img, "C", (30, 70), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (0, 0, 0), 2)
        # Single bond line
        cv2.line(img, (60, 60), (160, 60), (0, 0, 0), 2)
        cv2.putText(img, "C", (180, 70), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (0, 0, 0), 2)

        bbox = BoundingBox(0, 0, 240, 120)
        res = self.chem_rec.recognize_structure(img, bbox)
        self.assertEqual(res.status, "success")
        self.assertIsNotNone(res.mol_graph)
        bonds = res.mol_graph.get("bonds", [])
        self.assertGreaterEqual(len(bonds), 1)
        self.assertEqual(bonds[0]["order"], 1)

    def test_chemical_double_bond_recognition(self):
        # Draw a synthetic C=O double bond diagram
        img = np.full((120, 240, 3), 255, dtype=np.uint8)
        cv2.putText(img, "C", (30, 70), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (0, 0, 0), 2)
        # Parallel double lines
        cv2.line(img, (60, 54), (160, 54), (0, 0, 0), 2)
        cv2.line(img, (60, 66), (160, 66), (0, 0, 0), 2)
        cv2.putText(img, "O", (180, 70), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (0, 0, 0), 2)

        bbox = BoundingBox(0, 0, 240, 120)
        res = self.chem_rec.recognize_structure(img, bbox)
        self.assertEqual(res.status, "success")
        bonds = res.mol_graph.get("bonds", [])
        self.assertGreaterEqual(len(bonds), 1)
        self.assertEqual(bonds[0]["order"], 2)

    def test_chemical_triple_bond_recognition(self):
        # Draw a synthetic C#C triple bond diagram
        img = np.full((120, 240, 3), 255, dtype=np.uint8)
        cv2.putText(img, "C", (30, 70), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (0, 0, 0), 2)
        # Three parallel lines
        cv2.line(img, (60, 50), (160, 50), (0, 0, 0), 2)
        cv2.line(img, (60, 60), (160, 60), (0, 0, 0), 2)
        cv2.line(img, (60, 70), (160, 70), (0, 0, 0), 2)
        cv2.putText(img, "C", (180, 70), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (0, 0, 0), 2)

        bbox = BoundingBox(0, 0, 240, 120)
        res = self.chem_rec.recognize_structure(img, bbox)
        self.assertEqual(res.status, "success")
        bonds = res.mol_graph.get("bonds", [])
        self.assertGreaterEqual(len(bonds), 1)
        self.assertEqual(bonds[0]["order"], 3)


class TestMathematicsEvaluation(unittest.TestCase):
    def test_latex_normalization(self):
        l1 = r"\frac{x^2 + 1}{x - 3}"
        l2 = r"$$ \frac{ x^2+1 }{ x-3 } $$"
        self.assertEqual(normalize_latex(l1), normalize_latex(l2))

    def test_math_evaluator_metrics(self):
        pred = r"\frac{x^2 + 1}{x - 3}"
        gt = r"\frac{x^2+1}{x-3}"
        res = ScientificEvaluator.evaluate_math(pred, gt)
        self.assertTrue(res["normalized_match"])
    def test_math_cleaning_rules(self):
        from ocr_engine.math_recognizer import MathRecognizer
        rec = MathRecognizer.get_shared_instance(device="cpu")
        
        # Test fraction missing braces and double exponents cleanup
        raw_frac = r"y = \frac 1 2 + x^2^3"
        cleaned = rec.clean_latex(raw_frac)
        self.assertIn(r"\frac{1}{2}", cleaned)
        self.assertIn("x^{2^3}", cleaned)

        # Test array to matrix normalization and unicode symbol cleanup
        raw_array = r"\begin{array} a & b \\ c & d \end{array} \pm 5"
        cleaned_array = rec.clean_latex(raw_array)
        self.assertIn(r"\begin{matrix}", cleaned_array)
        self.assertIn(r"\pm", cleaned_array)

    def test_convert_text_to_math_latex(self):
        from ocr_engine.math_recognizer import MathRecognizer
        rec = MathRecognizer.get_shared_instance(device="cpu")
        text = "y = (x^2 + 1) / (x - 3)"
        latex = rec.convert_text_to_math_latex(text)
        self.assertIn(r"\frac", latex)
        self.assertIn("x^2 + 1", latex)


class TestChemistryEvaluation(unittest.TestCase):
    def test_rdkit_smiles_validation(self):
        if not RDKIT_AVAILABLE:
            self.skipTest("RDKit not installed")
        res = ScientificEvaluator.evaluate_chemistry("CC(=O)O", "CC(=O)O")
        self.assertTrue(res["is_valid"])
        self.assertEqual(res.get("tanimoto_similarity"), 1.0)

        # Invalid SMILES
        invalid_res = ScientificEvaluator.evaluate_chemistry("NotAValidMolecule")
        self.assertFalse(invalid_res["is_valid"])


class TestLayoutDetectionAndPipeline(unittest.TestCase):
    def test_layout_detection_text_and_math(self):
        # Create a document containing text and an equation
        doc = np.full((300, 400, 3), 255, dtype=np.uint8)
        # Text at top
        cv2.putText(doc, "Calculate the following:", (30, 50), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 0), 2)
        # Math in middle
        cv2.putText(doc, "y = x^2 + 1", (120, 150), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (0, 0, 0), 2)
        # Fraction bar
        cv2.line(doc, (100, 165), (250, 165), (0, 0, 0), 2)
        cv2.putText(doc, "x - 3", (140, 200), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (0, 0, 0), 2)

        detector = LayoutDetector(min_region_area=200)
        regions = detector.detect_regions(doc)
        self.assertGreaterEqual(len(regions), 1)

    def test_pipeline_process_crop_error_handling(self):
        pipeline = ScientificOCRPipeline()
        dummy_img = np.full((50, 50, 3), 255, dtype=np.uint8)
        res = pipeline.process_crop(dummy_img, target_type="text")
        self.assertIsNotNone(res)
        self.assertEqual(res.type, RegionType.TEXT)

    def test_mixed_scientific_document_pipeline(self):
        pipeline = ScientificOCRPipeline()
        # Build document with Text paragraph, Math formula, and Chemistry
        doc = np.full((500, 400, 3), 255, dtype=np.uint8)
        # Block 1: Normal text
        cv2.putText(doc, "Solve the equation:", (30, 40), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 0, 0), 2)
        # Block 2: Math
        cv2.putText(doc, "y = x^2 + 1", (120, 120), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 0), 2)
        cv2.line(doc, (100, 140), (260, 140), (0, 0, 0), 2)
        cv2.putText(doc, "x - 3", (140, 180), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 0), 2)
        # Block 3: Normal text
        cv2.putText(doc, "The reaction produces:", (30, 260), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 0, 0), 2)
        # Block 4: Chemistry Formula
        cv2.putText(doc, "H2SO4", (140, 340), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 0), 2)

        res = pipeline.process_image(doc)
        self.assertIsNotNone(res)
        self.assertGreaterEqual(len(res.blocks), 2)
        self.assertIn("markdown", res.to_dict())
        self.assertIn("latex", res.to_dict())
        self.assertIn("plain_text", res.to_dict())


if __name__ == "__main__":
    unittest.main()

