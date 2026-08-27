# equawrite

A modern React rich text editor and math content rendering library with built-in **KaTeX** formula rendering, **MathML** conversion, **OCR equation recognition**, and **smart clipboard paste** (Google Docs / MS Word support).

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
  - [OCR Math Recognition](#ocr-math-recognition)
  - [Auto Math Detection](#auto-math-detection)
- [TypeScript Support](#typescript-support)
- [License](#license)

---

## Features

- 📝 **Full WYSIWYG Rich Text Editor**: Support for headings, lists (nesting & indent/outdent), blockquotes, code blocks, alignment, font sizes, colors, links, images, and full-screen editing.
- 📐 **Native MathML & KaTeX Support**: Live MathML rendering inside the editor and fast KaTeX parsing for stored content.
- 🔄 **Dual Output Formats**: Generates both raw DOM HTML (with MathML) and clean portable HTML (with `{{ latex }}` delimited tags).
- 📋 **Smart Clipboard Conversion**: Copy-paste equations directly from Google Docs, MS Word, MathML, or raw LaTeX text with zero hassle.
- 🔍 **OCR Formula Extraction**: Recognizes equations from pasted or uploaded images using Tesseract OCR.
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

### OCR Math Recognition

Clicking the **OCR** button on the toolbar opens an equation scanner modal:
- Paste an image from clipboard (`Ctrl+V` / `Cmd+V`) or upload an image file.
- Uses **Tesseract OCR** to analyze image content and extract LaTeX code.
- Automatically inserts the recognized LaTeX expression directly into your document at the current caret position.

### Auto Math Detection

When toggled or pasting plain text containing unescaped math expressions (e.g. `x^2 + y^2 = z^2`), Equawrite automatically detects math tokens and converts them into interactive formulas.

---

## TypeScript Support

Equawrite is built with TypeScript and exports full type definitions:

```ts
import type { KatexRendererProps } from "equawrite";
```

---

## License

MIT © Equawrite
