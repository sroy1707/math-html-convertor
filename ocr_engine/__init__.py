"""
Scientific OCR Engine package.
"""

from .base import (
    BoundingBox,
    RegionType,
    RecognizedRegion,
    DocumentBlock,
    StructuredDocument,
    BaseRecognizer,
    ScanRegion,
    ScanResult,
)
from .pipeline import ScientificOCRPipeline
from .preprocessor import ImagePreprocessor
from .math_recognizer import MathRecognizer
from .chem_recognizer import ChemistryRecognizer
from .text_recognizer import TextRecognizer
from .layout import LayoutDetector
from .evaluator import ScientificEvaluator
from .pdf_processor import PDFProcessor
from .latex_validator import LatexValidator

try:
    from equation_to_latex import image_to_latex, batch_image_to_latex
except ImportError:
    image_to_latex = None  # type: ignore
    batch_image_to_latex = None  # type: ignore

__all__ = [
    "BoundingBox",
    "RegionType",
    "RecognizedRegion",
    "DocumentBlock",
    "StructuredDocument",
    "BaseRecognizer",
    "ScanRegion",
    "ScanResult",
    "ScientificOCRPipeline",
    "ImagePreprocessor",
    "MathRecognizer",
    "ChemistryRecognizer",
    "TextRecognizer",
    "LayoutDetector",
    "ScientificEvaluator",
    "PDFProcessor",
    "LatexValidator",
    "image_to_latex",
    "batch_image_to_latex",
]

