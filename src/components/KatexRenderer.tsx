"use client";

import { useEffect, useRef, HTMLAttributes } from "react";
import {
  safeRenderKatexToString,
  findClosingLatexDelimiter,
} from "@/lib/latexSanitizer";
import { autoDetectMathInText } from "./MathDetector";

export interface KatexRendererProps extends HTMLAttributes<HTMLDivElement> {
  content: string;
  className?: string;
  displayMode?: boolean;
}

export default function KatexRenderer({
  content,
  className,
  displayMode = false,
  ...props
}: KatexRendererProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  // Auto-inject KaTeX CSS if not already present in document head
  useEffect(() => {
    if (typeof document !== "undefined" && !document.getElementById("equawrite-katex-css")) {
      const link = document.createElement("link");
      link.id = "equawrite-katex-css";
      link.rel = "stylesheet";
      link.href = "https://cdn.jsdelivr.net/npm/katex@0.16.8/dist/katex.min.css";
      document.head.appendChild(link);
    }
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // Clean zero-width spaces (\u200B) often added by rich text editors
    const cleanContent = (content || "").replace(/\u200B/g, "");

    // Render initial HTML into container
    container.innerHTML = cleanContent;

    // 1. Transform any existing editor math containers ([data-latex] or .math-eq-container)
    const mathContainers = container.querySelectorAll(".math-eq-container, [data-latex]");
    mathContainers.forEach((mathSpan) => {
      const rawLatex = mathSpan.getAttribute("data-latex") || "";
      const isBlock =
        mathSpan.classList.contains("math-eq-display") ||
        mathSpan.getAttribute("data-display") === "true";

      const rendered = safeRenderKatexToString(rawLatex, {
        displayMode: isBlock || displayMode,
      });

      const tempSpan = document.createElement("span");
      tempSpan.className = "katex-rendered-math";
      tempSpan.innerHTML = rendered.html;
      mathSpan.parentNode?.replaceChild(tempSpan, mathSpan);
    });

    // 2. Find and replace LaTeX patterns in text nodes: $$, $, \[, \(, {{ }}, or pure formulas
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const textNodes: Text[] = [];
    let node: Node | null;

    while ((node = walker.nextNode())) {
      // Don't process text inside already rendered KaTeX elements
      if (node.parentElement?.closest(".katex, .katex-rendered-math, script, style")) {
        continue;
      }
      textNodes.push(node as Text);
    }

    textNodes.forEach((textNode) => {
      const text = textNode.textContent || "";
      const trimmed = text.trim();
      if (!trimmed) return;

      // Case A: Entire text node is wrapped in standard math delimiters
      if (trimmed.startsWith("$$") && trimmed.endsWith("$$") && trimmed.length >= 4) {
        const raw = trimmed.slice(2, -2).trim();
        const rendered = safeRenderKatexToString(raw, { displayMode: true });
        const mathSpan = document.createElement("span");
        mathSpan.className = "katex-rendered-math";
        mathSpan.innerHTML = rendered.html;
        textNode.parentNode?.replaceChild(mathSpan, textNode);
        return;
      }

      if (trimmed.startsWith("\\[") && trimmed.endsWith("\\]") && trimmed.length >= 4) {
        const raw = trimmed.slice(2, -2).trim();
        const rendered = safeRenderKatexToString(raw, { displayMode: true });
        const mathSpan = document.createElement("span");
        mathSpan.className = "katex-rendered-math";
        mathSpan.innerHTML = rendered.html;
        textNode.parentNode?.replaceChild(mathSpan, textNode);
        return;
      }

      if (trimmed.startsWith("{{") && trimmed.endsWith("}}") && trimmed.length >= 4) {
        const raw = trimmed.slice(2, -2).trim();
        const rendered = safeRenderKatexToString(raw, { displayMode });
        const mathSpan = document.createElement("span");
        mathSpan.className = "katex-rendered-math";
        mathSpan.innerHTML = rendered.html;
        textNode.parentNode?.replaceChild(mathSpan, textNode);
        return;
      }

      if (trimmed.startsWith("$") && trimmed.endsWith("$") && trimmed.length >= 2 && !/^\$\d+(\.\d+)?\$$/.test(trimmed)) {
        const raw = trimmed.slice(1, -1).trim();
        const rendered = safeRenderKatexToString(raw, { displayMode: false });
        const mathSpan = document.createElement("span");
        mathSpan.className = "katex-rendered-math";
        mathSpan.innerHTML = rendered.html;
        textNode.parentNode?.replaceChild(mathSpan, textNode);
        return;
      }

      // Case B: Entire text node is a raw LaTeX expression or equation
      const words = trimmed.split(/\s+/);
      const isProse = words.some((w) => w.length >= 4 && /^[a-zA-Z]+$/.test(w) && !/^(frac|sqrt|left|right|begin|alpha|beta|gamma|theta|lambda|pi|sigma|omega|times|cdot|partial|nabla|int|sum|prod|lim|infty|mathbf|mathrm|text)$/i.test(w));
      const hasMathIndicators =
        (trimmed.startsWith("\\") && /\\[a-zA-Z]+/.test(trimmed)) ||
        trimmed.includes("\\frac") ||
        trimmed.includes("\\sqrt") ||
        trimmed.includes("\\sum") ||
        trimmed.includes("\\int") ||
        trimmed.includes("\\lim") ||
        trimmed.includes("^{") ||
        trimmed.includes("_{") ||
        /^[a-zA-Z0-9\^_]+(\([a-zA-Z0-9, ]+\))?\s*=\s*[\s\S]+/.test(trimmed);

      if (!isProse && hasMathIndicators && !text.includes("{{") && !text.includes("$$")) {
        const rendered = safeRenderKatexToString(trimmed, { displayMode });
        const mathElement = document.createElement("span");
        mathElement.className = "katex-rendered-math";
        mathElement.innerHTML = rendered.html;
        textNode.parentNode?.replaceChild(mathElement, textNode);
        return;
      }

      // Case C: Mixed text containing embedded delimiters: {{ ... }}, $$ ... $$, or $ ... $
      let workingText = text;
      const hasDelimiters = workingText.includes("{{") || workingText.includes("$$") || workingText.includes("\\[") || (workingText.includes("$") && !/^\s*\$\d+/.test(workingText));
      if (!hasDelimiters) {
        if (/\\[a-zA-Z]+/.test(workingText) || /[\^_]/.test(workingText)) {
          const autoWrapped = autoDetectMathInText(workingText);
          if (autoWrapped !== workingText && autoWrapped.includes("{{")) {
            workingText = autoWrapped;
          } else {
            return;
          }
        } else {
          return;
        }
      }

      const fragment = document.createDocumentFragment();
      let position = 0;

      while (position < workingText.length) {
        // Look for the nearest opening delimiter
        const idxDoubleBrace = workingText.indexOf("{{", position);
        const idxDoubleDollar = workingText.indexOf("$$", position);
        const idxSlashBracket = workingText.indexOf("\\[", position);
        const idxSingleDollar = workingText.indexOf("$", position);

        const candidates: { idx: number; type: "doubleBrace" | "doubleDollar" | "slashBracket" | "singleDollar" }[] = [];
        if (idxDoubleBrace !== -1) candidates.push({ idx: idxDoubleBrace, type: "doubleBrace" });
        if (idxDoubleDollar !== -1) candidates.push({ idx: idxDoubleDollar, type: "doubleDollar" });
        if (idxSlashBracket !== -1) candidates.push({ idx: idxSlashBracket, type: "slashBracket" });
        if (idxSingleDollar !== -1 && idxSingleDollar !== idxDoubleDollar) {
          // Avoid matching currency like $10 or $20.99
          const nextChar = workingText[idxSingleDollar + 1] || "";
          if (!/\d|\s/.test(nextChar)) {
            candidates.push({ idx: idxSingleDollar, type: "singleDollar" });
          }
        }

        if (candidates.length === 0) {
          fragment.appendChild(document.createTextNode(workingText.slice(position)));
          break;
        }

        candidates.sort((a, b) => a.idx - b.idx);
        const nextMatch = candidates[0];

        // Text preceding equation
        if (nextMatch.idx > position) {
          fragment.appendChild(document.createTextNode(workingText.slice(position, nextMatch.idx)));
        }

        let mathLatex = "";
        let isDisplay = displayMode;
        let nextPos = nextMatch.idx;

        if (nextMatch.type === "doubleBrace") {
          const end = findClosingLatexDelimiter(workingText, nextMatch.idx);
          if (end === -1) {
            fragment.appendChild(document.createTextNode(workingText.slice(nextMatch.idx)));
            break;
          }
          mathLatex = workingText.slice(nextMatch.idx + 2, end).trim();
          nextPos = end + 2;
        } else if (nextMatch.type === "doubleDollar") {
          const end = workingText.indexOf("$$", nextMatch.idx + 2);
          if (end === -1) {
            fragment.appendChild(document.createTextNode(workingText.slice(nextMatch.idx)));
            break;
          }
          mathLatex = workingText.slice(nextMatch.idx + 2, end).trim();
          isDisplay = true;
          nextPos = end + 2;
        } else if (nextMatch.type === "slashBracket") {
          const end = workingText.indexOf("\\]", nextMatch.idx + 2);
          if (end === -1) {
            fragment.appendChild(document.createTextNode(workingText.slice(nextMatch.idx)));
            break;
          }
          mathLatex = workingText.slice(nextMatch.idx + 2, end).trim();
          isDisplay = true;
          nextPos = end + 2;
        } else if (nextMatch.type === "singleDollar") {
          const end = workingText.indexOf("$", nextMatch.idx + 1);
          if (end === -1) {
            fragment.appendChild(document.createTextNode(workingText.slice(nextMatch.idx)));
            break;
          }
          mathLatex = workingText.slice(nextMatch.idx + 1, end).trim();
          isDisplay = false;
          nextPos = end + 1;
        }

        const rendered = safeRenderKatexToString(mathLatex, { displayMode: isDisplay });
        const mathSpan = document.createElement("span");
        mathSpan.className = "katex-rendered-math";
        mathSpan.innerHTML = rendered.html;
        fragment.appendChild(mathSpan);

        position = nextPos;
      }

      textNode.parentNode?.replaceChild(fragment, textNode);
    });
  }, [content, displayMode]);

  return <div ref={containerRef} className={className} {...props} />;
}
