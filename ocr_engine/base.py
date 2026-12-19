"""
Base classes, data models, and interfaces for the Scientific OCR Engine.
"""

from __future__ import annotations
from dataclasses import dataclass, field, asdict
from enum import Enum
from typing import List, Dict, Any, Optional
from abc import ABC, abstractmethod


class RegionType(str, Enum):
    TEXT = "text"
    MATH = "math"
    CHEM_FORMULA = "chem_formula"
    CHEM_STRUCTURE = "chem_structure"
    TABLE = "table"
    DIAGRAM = "diagram"
    UNKNOWN = "unknown"


@dataclass
class BoundingBox:
    x1: int
    y1: int
    x2: int
    y2: int

    @property
    def width(self) -> int:
        return max(0, self.x2 - self.x1)

    @property
    def height(self) -> int:
        return max(0, self.y2 - self.y1)

    @property
    def area(self) -> int:
        return self.width * self.height

    def to_list(self) -> List[int]:
        return [self.x1, self.y1, self.x2, self.y2]

    def iou(self, other: BoundingBox) -> float:
        ix1 = max(self.x1, other.x1)
        iy1 = max(self.y1, other.y1)
        ix2 = min(self.x2, other.x2)
        iy2 = min(self.y2, other.y2)

        iw = max(0, ix2 - ix1)
        ih = max(0, iy2 - iy1)
        intersection = iw * ih

        union = self.area + other.area - intersection
        return intersection / union if union > 0 else 0.0

    @classmethod
    def from_list(cls, coords: List[int]) -> BoundingBox:
        if len(coords) != 4:
            raise ValueError("Bounding box list must contain 4 coordinates: [x1, y1, x2, y2]")
        return cls(int(coords[0]), int(coords[1]), int(coords[2]), int(coords[3]))


@dataclass
class RecognizedRegion:
    bbox: BoundingBox
    type: RegionType
    confidence: float
    content: str
    latex: Optional[str] = None
    smiles: Optional[str] = None
    mol_graph: Optional[Dict[str, Any]] = None
    mol_block: Optional[str] = None
    raw_crop_base64: Optional[str] = None
    status: str = "success"  # "success" or "failed"
    message: Optional[str] = None
    metadata: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        data = {
            "type": self.type.value if isinstance(self.type, RegionType) else str(self.type),
            "bbox": self.bbox.to_list(),
            "confidence": round(self.confidence, 3),
            "content": self.content,
            "status": self.status,
        }
        if self.latex is not None:
            data["latex"] = self.latex
        if self.smiles is not None:
            data["smiles"] = self.smiles
        if self.mol_graph is not None:
            data["mol_graph"] = self.mol_graph
        if self.mol_block is not None:
            data["mol_block"] = self.mol_block
        if self.raw_crop_base64 is not None:
            data["raw_crop_base64"] = self.raw_crop_base64
        if self.message is not None:
            data["message"] = self.message
        if self.metadata:
            data["metadata"] = self.metadata
        return data


@dataclass
class DocumentBlock:
    type: str
    content: Optional[str] = None
    latex: Optional[str] = None
    smiles: Optional[str] = None
    mol_graph: Optional[Dict[str, Any]] = None
    confidence: float = 1.0
    bbox: Optional[List[int]] = None
    status: str = "success"
    message: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        d: Dict[str, Any] = {
            "type": self.type,
            "confidence": round(self.confidence, 3),
            "status": self.status,
        }
        if self.content is not None:
            d["content"] = self.content
        if self.latex is not None:
            d["latex"] = self.latex
        if self.smiles is not None:
            d["smiles"] = self.smiles
        if self.mol_graph is not None:
            d["mol_graph"] = self.mol_graph
        if self.bbox is not None:
            d["bbox"] = self.bbox
        if self.message is not None:
            d["message"] = self.message
        return d


@dataclass
class StructuredDocument:
    blocks: List[DocumentBlock]
    page_number: int = 1
    total_pages: int = 1
    markdown: str = ""
    latex_document: str = ""
    plain_text: str = ""
    regions: List[RecognizedRegion] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        math_blocks = [b.latex for b in self.blocks if b.latex and b.latex.strip()]
        clean_latex = "\n\n".join(math_blocks) if math_blocks else (self.blocks[0].content if self.blocks else "")
        return {
            "page_number": self.page_number,
            "total_pages": self.total_pages,
            "blocks": [b.to_dict() for b in self.blocks],
            "markdown": self.markdown,
            "latex": clean_latex,
            "latex_document": self.latex_document,
            "plain_text": self.plain_text,
            "regions": [r.to_dict() for r in self.regions],
        }


class BaseRecognizer(ABC):
    @abstractmethod
    def recognize(self, image, **kwargs) -> RecognizedRegion:
        """
        Recognize content from a cropped image region.
        `image` can be a PIL.Image, numpy.ndarray, or file path.
        """
        pass


@dataclass
class ScanRegion:
    bbox: List[int]
    type: str
    latex: str
    confidence: float

    def to_dict(self) -> Dict[str, Any]:
        return {
            "bbox": self.bbox,
            "type": self.type,
            "latex": self.latex,
            "confidence": round(self.confidence, 3),
        }


@dataclass
class ScanResult:
    latex: str
    type: str
    confidence: float
    regions: List[ScanRegion] = field(default_factory=list)
    warnings: List[str] = field(default_factory=list)
    smiles: Optional[str] = None
    plain_text: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        data: Dict[str, Any] = {
            "latex": self.latex,
            "type": self.type,
            "confidence": round(self.confidence, 3),
            "regions": [r.to_dict() for r in self.regions],
            "warnings": self.warnings,
        }
        if self.smiles:
            data["smiles"] = self.smiles
        if self.plain_text:
            data["plain_text"] = self.plain_text
        return data

