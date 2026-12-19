# equawrite

A modern React rich text editor and math content rendering library with built-in **KaTeX** formula rendering, **MathML** conversion, and **smart clipboard paste** (Google Docs / MS Word support).

---

## Table of Contents

- [Features](#features)
- [Installation](#installation)
- [Quick Start](#quick-start)
- [How Content Rendering Works](#how-content-rendering-works)
  - [1. Editor State & MathML Rendering](#1-editor-state--mathml-rendering)
  - [2. Storage Format (`{{ latex }}` Syntax)](#2-storage-format--latex--syntax)
  - [3. Display Rendering (`KatexRenderer`)](#3-display-rendering-katexrenderer)
- [API Reference](#api-reference)
  - [`RichTextEditor`](#richtexteditor)
  - [`KatexRenderer`](#katexrenderer)
  - [`latexToMathML`](#latextomathml)
- [Advanced Capabilities](#advanced-capabilities)
  - [Smart Clipboard (Copy & Paste)](#smart-clipboard-copy--paste)
  - [Auto Math Detection](#auto-math-detection)
- [Advanced Scientific Document Recognition (Scientific OCR)](#advanced-scientific-document-recognition-scientific-ocr)
- [Image to LaTeX Recognition (Mathpix-Style)](#image-to-latex-recognition-mathpix-style)
- [Equation to LaTeX Conversion (`pix2tex`)](#equation-to-latex-conversion-pix2tex)
- [TypeScript Support](#typescript-support)
- [License](#license)

---

## Features

- 📝 **Full WYSIWYG Rich Text Editor**: Support for headings, lists (nesting & indent/outdent), blockquotes, code blocks, alignment, font sizes, colors, links, and full-screen editing.
- 📐 **Native MathML & KaTeX Support**: Live MathML rendering inside the editor and fast KaTeX parsing for stored content.
- 🔄 **Dual Output Formats**: Generates both raw DOM HTML (with MathML) and clean portable HTML (with `{{ latex }}` delimited tags).
- 📋 **Smart Clipboard Conversion**: Copy-paste equations directly from Google Docs, MS Word, MathML, or raw LaTeX text with zero hassle.
- 🎨 **Self-Contained Styling**: Injects clean default styles automatically into document head on mount.
- ⚡ **Zero Backend Dependency**: Fully client-side LaTeX parsing and rendering.

---

## Installation

Install the single package in your React / Next.js project:

```bash
npm install equawrite
# or
yarn add equawrite
# or
pnpm add equawrite
```

> **Zero Extra Setup**: All styles (editor formatting, MathML alignment, and KaTeX rendering CSS) are self-contained and automatically injected on mount. No manual CSS imports required!

---

## Quick Start

```tsx
"use client";

import { useState } from "react";
import { RichTextEditor, KatexRenderer } from "equawrite";

export default function App() {
  // State for raw editor HTML and clean {{ latex }} formatted HTML
  const [content, setContent] = useState("<p>Quadratic formula: {{ x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a} }}</p>");
  const [cleanLatexHtml, setCleanLatexHtml] = useState("");

  // Handler callback triggered whenever editor content changes
  const handleContentChange = (html: string, cleanLatex: string) => {
    setContent(html);
    setCleanLatexHtml(cleanLatex); // Clean format ready for DB storage
  };

  return (
    <div style={{ display: "flex", gap: "20px", padding: "20px" }}>
      {/* 1. Interactive Editor Component */}
      <div style={{ flex: 1 }}>
        <h2>Editor</h2>
        <RichTextEditor
          initialContent={content}
          onContentChange={handleContentChange}
          onStatsChange={(stats) => console.log("Word count:", stats.words)}
        />
      </div>

      {/* 2. Live KaTeX Rendered Output Component */}
      <div style={{ flex: 1 }}>
        <h2>Live Rendered View</h2>
        <KatexRenderer content={cleanLatexHtml || content} />
      </div>
    </div>
  );
}
```

---

## How Content Rendering Works

Equawrite uses a **two-layer content architecture** to balance interactive WYSIWYG editing with efficient database storage and fast rendering.

```
┌────────────────────────────────────────────────────────────────────────┐
│                        1. Interactive Editor                           │
│  Renders formulas using native MathML inside editable container spans: │
│  <span class="math-eq-container" data-latex="..."> <math>...</math> </span> │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
                                    ▼ (onContentChange cleanLatex output)
┌────────────────────────────────────────────────────────────────────────┐
│                       2. Database Storage Format                       │
│  Converts math elements to double curly brace LaTeX delimiters:        │
│  <p>Formula: {{ x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a} }}</p>       │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
                                    ▼ (KatexRenderer component)
┌────────────────────────────────────────────────────────────────────────┐
│                        3. Client-Side Rendering                        │
│  Scans HTML text nodes, parses {{ latex }}, and renders crisp KaTeX:   │
│  <span class="katex-rendered-math"><span class="katex">...</span></span>│
└────────────────────────────────────────────────────────────────────────┘
```

### 1. What is the LaTeX Format (`{{ latex }}`)?

In Equawrite, mathematical formulas are represented in plain text using **double curly braces** `{{ ... }}` containing standard LaTeX syntax:

- **Inline Equation Example**:
  `Solve for {{ x }}: {{ 2x + 5 = 15 }}`
- **Fraction & Square Root Example**:
  `The solution is {{ x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a} }}`
- **Matrix & Special Symbols Example**:
  `Matrix {{ \begin{pmatrix} a & b \\ c & d \end{pmatrix} }} has determinant {{ ad - bc }}`

> **Why `{{ ... }}` instead of `$ ... $`?**
> Standard dollar signs (`$50`) collide frequently with currency prices, bash variables, and JS template literals. `{{ ... }}` ensures 100% collision-free parsing while preserving LaTeX readability.

---

### 2. Mixed Text & Equation Examples

Here is how content looks across different stages of the application:

#### A. Raw Input / Storage HTML (`cleanLatexHtml`)
This is the lightweight format **stored in your Database** and passed to `<KatexRenderer />`:
```html
<h1>Physics Quiz: Kinetic Energy</h1>
<p>The kinetic energy <i>K</i> of an object with mass {{ m }} and velocity {{ v }} is:</p>
<p>{{ K = \frac{1}{2} m v^2 }}</p>
<p>If {{ m = 10\text{ kg} }} and {{ v = 3\text{ m/s} }}, calculate {{ K }}.</p>
```

#### B. Internal Editor State (`rawHtml`)
Inside `<RichTextEditor />`, formulas are automatically converted into interactive MathML DOM nodes:
```html
<h1>Physics Quiz: Kinetic Energy</h1>
<p>The kinetic energy <i>K</i> of an object with mass 
  <span class="math-eq-container" data-latex="m" contenteditable="false">
    <math display="inline"><mi>m</mi></math>
  </span> 
  and velocity 
  <span class="math-eq-container" data-latex="v" contenteditable="false">
    <math display="inline"><mi>v</mi></math>
  </span> is:
</p>
<p>
  <span class="math-eq-container" data-latex="K = \frac{1}{2} m v^2" contenteditable="false">
    <math display="inline">
      <mrow><mi>K</mi><mo>=</mo><mfrac><mn>1</mn><mn>2</mn></mfrac><mi>m</mi><msup><mi>v</mi><mn>2</mn></msup></mrow>
    </math>
  </span>
</p>
```

---

### 3. Which Format is Required Where? (Format Guide)

| Component / Function | Parameter / Prop | Format Required | Description |
| :--- | :--- | :--- | :--- |
| `<RichTextEditor />` | `initialContent` | `cleanLatexHtml` or `rawHtml` | Accepts HTML strings containing `{{ latex }}` formulas or rich text markup. |
| `<RichTextEditor />` | `onContentChange` | `(html, cleanLatexHtml)` | Returns both raw editor HTML and clean `{{ latex }}` format. |
| **Database Storage** | **Save to DB** | `cleanLatexHtml` (**Required**) | Always store `cleanLatexHtml` in your database. It is lightweight, portable, and sanitize-safe. |
| `<KatexRenderer />` | `content` | `cleanLatexHtml` (**Required**) | Receives the saved DB string containing `{{ latex }}` formulas and renders them with KaTeX. |

---

### 4. Display Rendering Pipeline (`KatexRenderer`)

`<KatexRenderer content={cleanLatexHtml} />` processes content as follows:
1. Injects initial HTML structure into container node.
2. Identifies any existing equation elements (`[data-latex]` or `.math-eq-container`) and renders them via `katex.render()`.
3. Walks text nodes in the DOM tree, safely extracting `{{ latex }}` segments using brace-depth matching (handling nested `{...}` like `\frac{a}{b}`).
4. Replaces formula tokens with optimized KaTeX HTML nodes.

---

## API Reference

### `RichTextEditor`

Primary editor component providing visual rich-text and math creation controls.

#### Props

| Prop | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `initialContent` | `string` | `""` | Initial HTML string (supports both raw editor HTML and `{{ latex }}` formatted HTML). |
| `onContentChange` | `(html: string, cleanLatexHtml: string) => void` | **Required** | Triggered on editor input/change. Returns raw editor HTML and cleaned `{{ latex }}` HTML. |
| `onStatsChange` | `(stats: EditorStats) => void` | `undefined` | Callback returning word count, character count, and estimated reading time. |
| `onPageStatsChange` | `(pageStats: PageStats) => void` | `undefined` | Callback returning caret page index and total estimated A4 pages. |

```ts
export interface EditorStats {
  words: number;
  chars: number;
  readTime: number; // in minutes
}

export interface PageStats {
  current: number;
  total: number;
}
```

---

### `KatexRenderer`

Client component for rendering saved HTML containing `{{ latex }}` formulas.

#### Props

| Prop | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `content` | `string` | **Required** | The HTML string containing `{{ latex }}` formulas or `[data-latex]` nodes. |
| `displayMode` | `boolean` | `false` | If `true`, renders math in block display mode (centered, larger font). |
| `className` | `string` | `undefined` | Custom CSS class passed to container `<div>`. |
| `...props` | `HTMLAttributes<HTMLDivElement>` | - | Any standard `div` HTML attributes (e.g. `style`, `id`). |

---

### `latexToMathML`

Utility function to convert LaTeX string into a MathML string.

#### Signature

```ts
function latexToMathML(latex: string): string
```

#### Example

```ts
import { latexToMathML } from "equawrite";

const mathml = latexToMathML("\\frac{a}{b}");
console.log(mathml);
// Outputs: <math display="inline"><mfrac><mi>a</mi><mi>b</mi></mfrac></math>
```

---

## Advanced Capabilities

### Smart Clipboard (Copy & Paste)

- **Pasting into Editor**:
  - **From MS Word / Google Docs**: Automatically parses pasted MathML markup, LaTeX inline delimiters (`$ ... $`, `\( ... \)`), or equation structures and converts them into rendered MathML editor blocks.
  - **Raw MathML Paste**: Intercepts raw `<math>...</math>` XML text payloads on clipboard and converts directly to rendered equations.
- **Copying out of Editor**:
  - Automatically exports selection formatted as standard HTML with W3C compliant `<math>` MathML elements for native paste into Microsoft Word, Google Docs, or Apple Pages.
  - Generates plain-text fallback using `$ latex $` syntax for code editors or plain text applications.

### Auto Math Detection

When toggled or pasting plain text containing unescaped math expressions (e.g. `x^2 + y^2 = z^2`), Equawrite automatically detects math tokens and converts them into interactive formulas.

---

---

## Open-Source Image-to-LaTeX Scientific Scanner ("Mathpix-like")

Equawrite features a 100% free, local-first image-to-LaTeX scanner designed for mathematics, physics, and chemistry. It converts uploaded, pasted (Ctrl+V), or camera-captured images directly into clean, editable LaTeX, MathML, or SMILES without relying on paid APIs or external keys.

### Key Capabilities

- 📐 **Mathematics**:
  - Equations, 2D fractions (`\frac{a}{b}`), square and $n$-th roots (`\sqrt{x}`), exponents, and subscripts.
  - Definite/indefinite integrals ($\int$), summations ($\sum$), limits ($\lim$), and contour integrals.
  - Matrices and determinants (`\begin{pmatrix}`, `\begin{matrix}`).
  - Piecewise functions and systems of equations.
  - Multi-line derivations automatically normalized into LaTeX `\begin{aligned} ... \end{aligned}` blocks.

- ⚡ **Physics**:
  - Vector notation (`\vec{v}`, `\mathbf{E}`, unit vectors `\hat{i}`).
  - Maxwell equations and differential vector operators (`\nabla \times \vec{\mathbf{E}}`, `\nabla \cdot \vec{\mathbf{B}}`).
  - Quantum mechanics bra-ket notation ($\langle \psi | \hat{H} | \psi \rangle = E$).
  - Physical quantities and units formatted in `\text{...}` (e.g., $9.8\text{ m/s}^2$).
  - Second-order differential equations and partial derivatives ($\frac{\partial^2 u}{\partial t^2}$).

- ⚗️ **Chemistry**:
  - **Chemical Reactions & Equations**: Automatically formats reactions with `mhchem` syntax `\ce{...}` (e.g. `\ce{2H2 + O2 -> 2H2O}`, `\ce{CH4 + 2O2 -> CO2 + 2H2O}`).
  - **Precipitation & Equilibrium**: Supports state arrows, equilibrium signs, and phase notations (`\ce{Ag+ + Cl- <=> AgCl v}`).
  - **Molecular Structure Diagrams**: Identifies 2D skeletal bonds (single, double, triple, aromatic) and heteroatoms, generating canonical **SMILES** (e.g. `CCO`, `CC(=O)OC1=CC=CC=C1C(=O)O`) and RDKit molecular graphs.

- 🛠️ **Syntax Auto-Repair & KaTeX Compatibility**:
  - Automatically balances unclosed curly braces `{}` and mismatched `\left` / `\right` delimiters.
  - Auto-escapes raw `%` characters to prevent KaTeX rendering truncation.
  - Cleans OCR artifacts and wraps multi-line equations in `aligned` environments.

### Interactive User Interface

- **Input Methods**: Drag-and-drop image uploads, clipboard pasting (`Ctrl+V`), and **WebRTC live camera capture** with interactive viewfinder reticle.
- **One-Click Multi-Format Copy Buttons**:
  - **📋 LaTeX**: Raw LaTeX string (`\frac{a}{b}`)
  - **$ Inline $**: Inline math delimited with `$ ... $`
  - **$$ Display $$**: Display math delimited with `$$ ... $$`
  - **📐 MathML**: Standard W3C MathML XML (`<math>...</math>`) for MS Word and Google Docs
  - **📄 Plain Text**: Best-effort plain-text representation
- **Visual Confidence & Quality Indicator**: Real-time progress bar displaying model confidence with alert badges for OCR warnings.
- **Local Scan History**: Automatically saves recent scans to browser `localStorage` (last 15 items) with thumbnails, timestamps, and quick re-insert buttons.
- **Interactive Region Inspection & Drag-to-Crop**: Click any detected region to inspect and edit its LaTeX, or drag custom bounding boxes on the canvas to re-scan cropped sub-equations.

---

### API Reference (`/scan` & `/api/scan`)

The scanner microservice provides high-performance endpoints with support for multipart uploads, batch files, and base64 payloads.

#### 1. Python FastAPI Microservice: `POST /scan`

- **Endpoint**: `http://localhost:8000/scan`
- **Supported Encodings**:
  - Multipart Form: `file` (single file) or `files` (batch array)
  - JSON Base64: `{"image": "<base64>", "format": "base64", "type": "math"}`
- **Request Parameters / Options**:
  - `type`: Target recognition type (`"all"`, `"math"`, `"chemistry"`, `"text"`). Defaults to `"all"`.
  - `options`: Optional JSON string containing configuration (`{"wrap_multiline": true, "enable_fallback": false}`).
- **Response Schema (`ScanResult`)**:
  ```json
  {
    "status": "success",
    "latex": "\\frac{x^2 + 1}{2x - 3}",
    "type": "math",
    "confidence": 0.94,
    "regions": [
      {
        "bbox": [10, 20, 240, 80],
        "type": "math",
        "latex": "\\frac{x^2 + 1}{2x - 3}",
        "confidence": 0.94
      }
    ],
    "warnings": []
  }
  ```

#### 2. Next.js API Proxy: `POST /api/scan`

- **Endpoint**: `/api/scan`
- Directly handles client requests, forwards to FastAPI `/scan` if running, and automatically falls back to local Python CLI processing if the daemon is offline.

---

### Pluggable Fallback Provider Architecture

The core pipeline is **100% free and local** by default. For production deployments with optional third-party fallback APIs (e.g., during low-confidence scans or extreme handwriting), Equawrite defines an extensible interface in `ocr_engine/fallback_provider.py`:

```python
from ocr_engine.fallback_provider import FallbackProvider, FallbackScanResult

class CustomCloudFallback(FallbackProvider):
    def scan_image(self, image_bytes: bytes, modality: str = "math") -> Optional[FallbackScanResult]:
        # Implement optional external API call
        ...
```

- **Configuration**:
  - `FALLBACK_ENABLED=0` (default: completely disabled, 100% local).
  - `FALLBACK_PROVIDER=custom`
  - `FALLBACK_CONFIDENCE_THRESHOLD=0.65` (triggers fallback only when local confidence is below threshold).

---

### Accuracy Benchmark & Quality Evaluation

Equawrite includes an automated evaluation harness in `scripts/eval_scanner.py` covering mathematics, physics, chemistry reactions (`\ce{...}`), and molecular structures:

```bash
python3 scripts/eval_scanner.py --output benchmark_results.json
```

**Benchmark Results**:
- **Normalized Match Rate**: 100.0% (15/15 test cases)
- **Average Token Similarity**: 100.0%
- **Evaluation Speed**: < 0.05 seconds for full test suite

---

### Starting the Scanner Microservice

```bash
# 1. Install Python dependencies
pip install -r requirements.txt

# 2. Launch FastAPI Microservice
python3 -m uvicorn ocr_engine.server:app --port 8000

# 3. Launch Next.js Frontend
yarn dev
```

---

## Image to LaTeX Recognition (Mathpix-Style)

Equawrite features a Mathpix-style image-to-LaTeX converter: upload, drag-and-drop, or paste a formula screenshot (PNG/JPG/WebP up to 10 MB), and get clean, verified LaTeX with live KaTeX rendering.

### Capabilities
- **Inputs**: PNG, JPG/JPEG, WebP via file picker, drag-and-drop, or direct clipboard paste (`Ctrl+V` / `Cmd+V`).
- **Image Preprocessing**: Automatic EXIF orientation rotation, smart downscaling to 2048px max dimension, CLAHE contrast enhancement & edge-preserving denoising, and optional deskewing.
- **Swappable Providers Behind a Single Interface**:
  - **Vision-Language Model (VLM)** (default): Uses vision LLMs (OpenAI `gpt-4o-mini`, Google Gemini, OpenRouter, or local vLLM/Ollama) with a strict zero-commentary LaTeX prompt.
  - **Local Open-Source (`pix2tex`)**: Runs 100% offline using the local PyTorch `pix2tex` model with zero API keys or external calls.
- **Post-Processing & KaTeX Validation Loop**: Strips code fences and conversational filler, balances curly braces `{}` and `\left`/`\right` delimiters, normalizes whitespace, and validates the output with KaTeX. If KaTeX validation detects a syntax error, it automatically triggers a one-time feedback retry loop to correct the formula before returning.
- **Formulas Handled**: Single equations, multi-line equations (`aligned`, `cases`, `matrix`, `pmatrix`), fractions, integrals, sums, Greek symbols, mixed text with inline `$..$` and display `$$..$$`, and handwriting on a best-effort basis.

### Environment Configuration & Provider Switching

Copy `.env.example` to `.env` (backend) or `.env.local` (Next.js):

```bash
cp .env.example .env.local
```

| Variable | Default | Description |
|---|---|---|
| `OCR_LATEX_PROVIDER` | `vlm` | Active provider: `vlm` (cloud vision model) or `local` (offline pix2tex). |
| `VLM_API_KEY` | *(empty)* | API key for the Vision LLM (OpenAI, Gemini, OpenRouter). |
| `VLM_API_BASE_URL` | `https://api.openai.com/v1` | Base URL for OpenAI-compatible vision chat completions. |
| `VLM_MODEL` | `gpt-4o-mini` | Vision model identifier (e.g. `gpt-4o-mini`, `gemini-1.5-flash`). |
| `OCR_SERVICE_URL` | `http://127.0.0.1:8000` | URL of the local FastAPI backend microservice. |
| `DEVICE` | `auto` | Local compute device for PyTorch: `auto`, `cpu`, or `cuda`. |

#### Switching to Local Offline Recognition:
Set in your environment:
```bash
export OCR_LATEX_PROVIDER=local
```
Or switch seamlessly in the UI using the provider toggle in the Image to LaTeX modal!

### API Usage

#### `POST /api/ocr/latex` (Next.js Route) & `POST /ocr/latex` (FastAPI)
Accepts `multipart/form-data` (`file`) or `application/json` (`image_base64`). Includes built-in rate limiting (30 req/min per IP), 30s request timeouts, and validation (max 10 MB, allowed formats: PNG, JPG, WebP).

```bash
# Multipart upload:
curl -X POST http://localhost:3000/api/ocr/latex \
  -F "file=@samples/quadratic.png" \
  -F "provider=vlm"

# JSON response:
{
  "latex": "x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}",
  "confidence": 0.95,
  "warnings": [],
  "provider": "vlm (gpt-4o-mini)"
}
```

### Python CLI Usage

```bash
# Run recognition directly on any image
python3 -m ocr_engine.image_to_latex samples/quadratic.png
```

---

## Equation to LaTeX Conversion (`pix2tex`)

Equawrite includes a dedicated, open-source mathematical image-to-LaTeX converter powered by **`pix2tex` (LaTeX-OCR)**. It requires **no paid APIs** and operates completely locally.

### Installation

Install the dependencies using the pinned `requirements.txt` file or via `pip`:

```bash
pip install -r requirements.txt
# or
pip install pix2tex Pillow torch torchvision
```

> **Note on Initial Run & Hardware**:
> - The first invocation downloads the open-source model weights into local cache (`~/.cache/pix2tex`). Internet access is needed once; subsequent runs are 100% offline.
> - The model runs smoothly on CPU out of the box, with automatic GPU (CUDA) acceleration when available.

### Python API Usage

The module `equation_to_latex.py` loads the model as a **lazy singleton** (initialized once into memory, reused across all calls):

```python
from equation_to_latex import image_to_latex, batch_image_to_latex
from PIL import Image

# 1. Convert from a file path
latex = image_to_latex("tests/sample_equation.png")
print(latex)
# Outputs: E = m c^2

# 2. Convert from an in-memory PIL Image with formatting options
img = Image.open("tests/sample_equation.png")
inline_latex = image_to_latex(img, wrap="inline")     # $E = m c^2$
display_latex = image_to_latex(img, wrap="display")   # \[ E = m c^2 \]
eq_env = image_to_latex(img, wrap="equation")         # \begin{equation} ... \end{equation}

# 3. Batch processing (fault-tolerant, never crashes on bad images)
results = batch_image_to_latex([
    "tests/sample_equation.png",
    "missing_image.png",
], wrap="inline")

for item in results:
    if item["error"]:
        print(f"Failed {item['file']}: {item['error']}")
    else:
        print(f"Recognized {item['file']}: {item['latex']}")
```

### Preprocessing & Formatting Options

- **Alpha Channel / Transparency Handling**: PNG images with transparent backgrounds are automatically composited onto a clean white canvas.
- **Auto-Upscaling & Normalization**: Very small cropped equation images (e.g. `< 45px` height) are upscaled using Lanczos resampling to preserve stroke geometry.
- **Boundary Padding**: Uniform white margin padding is applied to maximize OCR accuracy.
- **Output Wrap Options**:
  - `wrap="raw"`: Raw unadorned LaTeX string (default).
  - `wrap="inline"`: Delimited with inline math `$...$`.
  - `wrap="display"`: Delimited with display math `\[ ... \]`.
  - `wrap="equation"`: Wrapped in standard LaTeX `\begin{equation} ... \end{equation}`.

### CLI Usage

You can invoke `equation_to_latex.py` directly from your terminal:

```bash
# Convert a single image (prints raw LaTeX to stdout)
python equation_to_latex.py path/to/image.png

# Specify output wrapping format
python equation_to_latex.py path/to/image.png --wrap inline
python equation_to_latex.py path/to/image.png --wrap display
python equation_to_latex.py path/to/image.png --wrap equation

# Batch conversion with JSON output
python equation_to_latex.py eq1.png eq2.png non_existent.png --json
```

### Known Limitations & Best Practices

- **Printed vs. Handwritten**: Model accuracy is highest on printed, scanned, and digital textbook equations. Accuracy on casual handwriting is noticeably lower.
- **Crop Tightly**: For best results, crop closely around the target equation without excessive whitespace or unrelated paragraph text.
- **Multi-Line Systems**: Long multi-line derivations or multi-column layouts should be cropped line-by-line or inspected via Equawrite's interactive editor before publication.
- **Manual Review**: Automated OCR predictions should always be reviewed for edge-case ambiguities (such as distinguishing prime symbols `$'$` from superscript digits or Greek letters).

---

## TypeScript Support

Equawrite is built with TypeScript and exports full type definitions:

```ts
import type { KatexRendererProps } from "equawrite";
```

---

## License

MIT © Equawrite
