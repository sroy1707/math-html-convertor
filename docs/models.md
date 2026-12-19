# Model Selection and Technical Architecture

This document details the open-source, local-first models and algorithms selected for Equawrite's advanced scientific document recognition system.

---

## 1. Mathematics Recognition: pix2tex (LaTeX-OCR)

- **Model Architecture**: Hybrid Vision Transformer (ViT) encoder + ResNet backbone paired with a Transformer autoregressive decoder.
- **License**: MIT License (Permissive open-source).
- **Repository**: [lukas-blecher/LaTeX-OCR](https://github.com/lukas-blecher/LaTeX-OCR)
- **Local Inference**: 100% offline local inference without third-party API dependencies.
- **Hardware Acceleration**:
  - Automatically runs on NVIDIA CUDA (`DEVICE=cuda`) when available.
  - Full CPU fallback (`DEVICE=cpu` or `DEVICE=auto`).
- **Model Size**: ~80 MB total (ResNet + ViT encoder + decoder weights).
- **Supported Math Capabilities**:
  - 2D fraction structures (`\frac{a}{b}`)
  - Square and $n$-th roots (`\sqrt{x}`)
  - Exponents, superscripts, and subscripts ($x^2, a_{ij}$)
  - Integrals, contour integrals, and limits ($\int_0^\infty, \lim_{x\to 0}$)
  - Summations and products ($\sum_{i=1}^n, \prod_{j=1}^m$)
  - Matrices and determinants ($\begin{pmatrix} ... \end{pmatrix}$)
  - Greek letters ($\alpha, \beta, \gamma, \theta, \lambda, \mu, \pi, \sigma, \omega$)
  - Trigonometric, logarithmic, and hyperbolic operators ($\sin, \cos, \ln, \log, \exp$)
  - Systems of equations, cases, and multi-line equations
  - Vectors and accents ($\vec{v}, \hat{x}$)
- **Lifecycle & Memory**: Lazy-loaded on the first mathematical equation encounter and cached in memory.

---

## 2. Chemistry Structure & Bond Recognition: RDKit + Contour/Hough Graph Extraction

- **Architecture**: Computer-vision molecular skeleton analyzer + RDKit cheminformatics graph builder.
- **License**: BSD 3-Clause License (RDKit).
- **Repository**: [rdkit/rdkit](https://github.com/rdkit/rdkit)
- **Local Inference**: 100% local C++ / Python library.
- **Bond Recognition Capabilities**:
  - **Single Bonds (`-`)**: Identified as isolated straight-line vector segments connecting atom coordinates with bond order = 1.
  - **Double Bonds (`=`)**: Identified via parallel segment clustering within spatial proximity ($\Delta < \text{threshold}$) with bond order = 2.
  - **Triple Bonds (`\equiv`)**: Identified via triplet collinear segments with bond order = 3.
  - **Aromatic Rings**: Identified through polygonal closed cycles with alternating double bonds or resonance rings.
  - **Atoms and Heteroatoms**: OCR identification of elemental symbols ($C, H, O, N, S, P, Cl, Br, F$, etc.) mapped to 2D vertex coordinates.
  - **Skeletal Carbons**: Vertex intersection clustering for implicit bond-line notation.
- **Output Formats**:
  - Canonical SMILES (e.g. `CC(=O)O`)
  - Molecular Graph JSON (`{"atoms": [...], "bonds": [...]}`)
  - MDL MOL / SDF block format with 2D coordinate conformer.

---

## 3. Chemical Formula Recognition: Stoichiometric Element Parser

- **Architecture**: Regular grammar parsing with IUPAC element token matching.
- **Capabilities**:
  - Subscript formatting ($H_2SO_4 \rightarrow \text{H}_2\text{SO}_4$)
  - Ionic charges ($SO_4^{2-}, NH_4^+$)
  - Common formula-to-SMILES mapping.

---

## 4. Text Recognition: Tesseract 5.5 OCR

- **Model Architecture**: Long Short-Term Memory (LSTM) line recognizer + Leptonica morphology.
- **License**: Apache License 2.0.
- **Repository**: [tesseract-ocr/tesseract](https://github.com/tesseract-ocr/tesseract)
- **Local Inference**: Highly optimized native C++ binary running locally on CPU.
- **Capabilities**:
  - Page segmentation mode (PSM 6/7/11)
  - Preserves words, line breaks, confidence scores, and bounding boxes.

---

## 5. Document Layout Detection & Region Segmentation

- **Architecture**: Morphological line kernel grouping + horizontal projection profile analysis + mathematical feature detection + Tesseract bounding boxes.
- **Capabilities**:
  - Automatically isolates text blocks, math display formulas, chemical structures, formulas, and tables.
  - Preserves sequential reading order (top-to-bottom, left-to-right).

---

## 6. Multi-Page PDF Processing

- **Tool**: `pdftoppm` (Poppler utilities).
- **License**: GPLv2+.
- **Capabilities**: High-fidelity page-by-page rendering to raster images (200 DPI) for sequential multi-page layout and OCR processing.

---

## Model Comparison & Evaluation Summary

| Modality | Chosen Model | Alternative Evaluated | Why Chosen? |
|---|---|---|---|
| **Mathematics** | `pix2tex` (LaTeX-OCR) | Nougat / TrOCR | Lightweight (~80MB), fast CPU/GPU inference, specialized in LaTeX 2D equation geometry. |
| **Chemistry** | RDKit + CV Graph Extractor | DECIMER / MolScribe | RDKit is robust, fast, runs natively on CPU without 2GB heavy transformer overhead, produces valid chemical graphs and SMILES. |
| **Text** | Tesseract 5.5 | PaddleOCR / EasyOCR | Fully offline, zero cloud calls, established line segmentation, instant execution. |
| **PDF** | Poppler `pdftoppm` | PyMuPDF | Fast native system binary, preserves exact print typography for OCR. |
