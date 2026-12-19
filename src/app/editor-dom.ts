/**
 * Utility functions for Rich Text Editor DOM manipulation,
 * image scanning, and proper LaTeX node management.
 */

import { cleanLatex } from "@/lib/latexSanitizer";
import { latexToMathML } from "@/components/MathParser";
import { escapeHtml } from "@/components/EditorHelpers";

/**
 * Creates an interactive editor-compatible LaTeX equation DOM element.
 * Properly wraps KaTeX rendered math in a .math-eq-container with data-latex attribute.
 */
export function createLatexElement(
  latex: string,
  isDisplay: boolean = true,
): HTMLElement {
  const sanitized = cleanLatex(latex.trim());
  const mathml = latexToMathML(sanitized);
  const escaped = escapeHtml(sanitized);

  const span = document.createElement("span");
  span.className = "math-eq-container";
  span.setAttribute("data-latex", escaped);
  span.setAttribute("contenteditable", "false");
  if (isDisplay) {
    span.setAttribute("data-display", "true");
  }
  span.innerHTML = mathml;

  if (isDisplay) {
    const p = document.createElement("p");
    p.className = "math-eq-display";
    p.appendChild(span);
    return p;
  }

  return span;
}

/**
 * Inserts a formatted LaTeX equation into the editor content at current cursor position
 * or appends to the editor if no selection exists.
 */
export function insertLatexAtCursor(
  latex: string,
  editor: HTMLElement,
  isDisplay: boolean = true,
): HTMLElement {
  const node = createLatexElement(latex, isDisplay);

  const selection = window.getSelection();
  if (
    selection &&
    selection.rangeCount > 0 &&
    editor.contains(selection.anchorNode)
  ) {
    const range = selection.getRangeAt(0);
    range.deleteContents();
    range.insertNode(node);

    // Add zero-width spacer for smooth caret positioning
    const spacer = document.createTextNode("\u200B");
    if (node.nextSibling) {
      node.parentNode?.insertBefore(spacer, node.nextSibling);
    } else {
      node.parentNode?.appendChild(spacer);
    }

    // Position cursor after the inserted element
    range.setStartAfter(spacer);
    range.setEndAfter(spacer);
    selection.removeAllRanges();
    selection.addRange(range);
  } else {
    editor.appendChild(node);
  }

  // Trigger input event to synchronize editor state
  editor.dispatchEvent(new Event("input", { bubbles: true }));

  return node;
}

/**
 * Replaces an existing <img> node in the DOM with a proper LaTeX formula block.
 */
export function convertImageNodeToLatex(
  imgElement: HTMLImageElement,
  latex: string,
  isDisplay: boolean = true,
): HTMLElement {
  const node = createLatexElement(latex, isDisplay);

  const parent = imgElement.parentNode;
  if (parent) {
    // If the <img> is alone inside a <p>, replace the <p> or put the node inside
    if (parent.nodeName === "P" && parent.childNodes.length === 1) {
      if (isDisplay) {
        parent.parentNode?.replaceChild(node, parent);
      } else {
        parent.replaceChild(node, imgElement);
      }
    } else {
      parent.replaceChild(node, imgElement);
    }

    const editorRoot = node.closest(
      "[contenteditable='true']",
    ) as HTMLElement | null;
    if (editorRoot) {
      editorRoot.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }

  return node;
}

/**
 * Scans an HTMLImageElement using the scientific OCR endpoint and converts it to LaTeX.
 */
export async function scanImageElementToLatex(
  imgElement: HTMLImageElement,
): Promise<{ latex: string; confidence: number } | null> {
  let imagePayload = imgElement.src;
  if (!imagePayload) return null;

  // Convert blob: or DOM-loaded images to base64 Data URL so backend receives real image bytes
  if (!imagePayload.startsWith("data:image/")) {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = imgElement.naturalWidth || imgElement.width || 400;
      canvas.height = imgElement.naturalHeight || imgElement.height || 300;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(imgElement, 0, 0);
        imagePayload = canvas.toDataURL("image/png");
      }
    } catch {
      // In case of tainted canvas, keep original
    }
  }

  try {
    const res = await fetch("/api/ocr", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: imagePayload, target_type: "math" }),
    });

    if (!res.ok) return null;
    const data = await res.json();

    if (data.latex && data.latex.trim().length > 0) {
      const sanitized = cleanLatex(data.latex.trim());
      return {
        latex: sanitized,
        confidence: data.confidence || 0.95,
      };
    }

    if (Array.isArray(data.blocks) && data.blocks.length > 0) {
      const texts = data.blocks
        .map((b: { type?: string; latex?: string; content?: string }) => {
          if (b.type === "math" && (b.latex || b.content))
            return `$$${cleanLatex(b.latex || b.content || "")}$$`;
          return b.content || b.latex || "";
        })
        .filter((t: string) => t.trim().length > 0);
      if (texts.length > 0) {
        return {
          latex: texts.join("\n\n"),
          confidence: data.confidence || 0.95,
        };
      }
    }

    if (data.plain_text || data.content) {
      const sanitized = cleanLatex(data.plain_text || data.content || "");
      if (sanitized) {
        return {
          latex: sanitized,
          confidence: data.confidence || 0.85,
        };
      }
    }

    return null;
  } catch (err) {
    console.error("Error scanning image element to LaTeX:", err);
    return null;
  }
}

/**
 * Performs full in-place scanning and conversion of an image element in the DOM to proper LaTeX.
 * Displays a temporary loading indicator while the OCR request is being processed.
 */
export async function scanAndConvertImageNode(
  imgElement: HTMLImageElement,
): Promise<HTMLElement | null> {
  const parent = imgElement.parentNode;
  if (!parent) return null;

  // Insert temporary scanning badge
  const badge = document.createElement("span");
  badge.className = "math-scan-badge";
  badge.style.display = "inline-flex";
  badge.style.alignItems = "center";
  badge.style.gap = "6px";
  badge.style.padding = "4px 10px";
  badge.style.backgroundColor = "#f0fdf4";
  badge.style.border = "1px solid #bbf7d0";
  badge.style.borderRadius = "6px";
  badge.style.color = "#166534";
  badge.style.fontSize = "0.85rem";
  badge.style.fontWeight = "500";
  badge.innerHTML =
    "<span>⏳</span> Scanning image equation to proper LaTeX...";

  parent.insertBefore(badge, imgElement);
  imgElement.style.display = "none";

  const result = await scanImageElementToLatex(imgElement);

  if (result && result.latex) {
    badge.remove();
    return convertImageNodeToLatex(imgElement, result.latex, true);
  } else {
    // Restore image on failure
    badge.remove();
    imgElement.style.display = "";
    return null;
  }
}
