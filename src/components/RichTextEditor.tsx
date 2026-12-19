"use client";

import { useEffect, useRef, useState } from "react";
import EquationEditorModal from "./EquationEditorModal";
import { latexToMathML } from "./MathParser";
import { clipboardMathToLatexText, convertMathMLToLatex } from "./PasteMath";
import { autoDetectMathInText, containsProseWords } from "./MathDetector";
import LinkModal from "./LinkModal";
import Modal from "./Modal";
import ImageInsertModal from "./ImageInsertModal";
import ScientificOcrModal from "./ScientificOcrModal";
import ImageToLatexModal from "./ImageToLatexModal";
import { findClosingLatexDelimiter, cleanLatex } from "@/lib/latexSanitizer";
import { scanAndConvertImageNode } from "@/app/editor-dom";

import {
  escapeHtml,
  getCaretCharacterOffsetWithin,
  setCaretCharacterOffsetWithin,
  indentListItem,
  outdentListItem,
} from "./EditorHelpers";
import EditorToolbar from "./EditorToolbar";

const EDITOR_STYLES = `
/* Native MathML Styles */
math {
  font-family: Cambria Math, Latin Modern Math, STIX Two Math, Times New Roman, serif;
  font-size: 1.12em;
  line-height: normal;
  vertical-align: middle;
}

.large-op {
  font-size: 1.45em;
  padding-right: 0.1em;
}

/* Display (block) equation paragraph - left-aligned on its own line */
.math-eq-display {
  text-align: left !important;
  margin: 0.55em 0 !important;
}

.math-eq-display .math-eq-container {
  font-size: 1.12em;
}

/* Math Equation Editable Element */
.math-eq-container {
  position: relative;
  display: inline-block;
  padding: 1px 3px;
  border-radius: 4px;
  cursor: pointer;
  user-select: none;
  border: 1px solid transparent;
}

.math-eq-container:hover {
  background-color: #eff6ff;
  border-color: #bfdbfe;
}

.math-eq-container math {
  vertical-align: middle;
}

/* Equation LaTeX Tooltip */
.math-eq-container::after {
  content: attr(data-latex);
  position: absolute;
  bottom: calc(100% + 6px);
  left: 0;
  padding: 4px 8px;
  border-radius: 6px;
  font-size: 0.72rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  white-space: nowrap;
  max-width: 420px;
  overflow: hidden;
  text-overflow: ellipsis;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.14s ease;
  background-color: #18181b;
  color: #fafafa;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.18);
  z-index: 9999;
}

.math-eq-container:hover::after {
  opacity: 1;
}

/* Math Placeholder style */
.math-placeholder {
  color: #a1a1aa;
  font-weight: normal;
  font-family: inherit;
  opacity: 0.7;
  padding: 0 2px;
  display: inline-block;
}

/* Rich Text Formatting Defaults Inside ContentEditable */
[contenteditable="true"] h1 {
  font-size: 1.875rem;
  font-weight: 700;
  letter-spacing: -0.025em;
  margin-top: 1em;
  margin-bottom: 0.4em;
  color: #09090b;
  line-height: 1.25;
}

[contenteditable="true"] h2 {
  font-size: 1.4rem;
  font-weight: 600;
  letter-spacing: -0.015em;
  margin-top: 1em;
  margin-bottom: 0.4em;
  color: #18181b;
  line-height: 1.3;
}

[contenteditable="true"] h3 {
  font-size: 1.15rem;
  font-weight: 600;
  margin-top: 1em;
  margin-bottom: 0.35em;
  color: #27272a;
  line-height: 1.35;
}

[contenteditable="true"] p {
  margin-bottom: 0.85em;
  font-size: 0.98rem;
  color: #27272a;
}

[contenteditable="true"] ul {
  list-style-type: disc !important;
  list-style-position: outside !important;
  padding-left: 24px !important;
  margin-bottom: 0.9em;
}

[contenteditable="true"] ul ul {
  list-style-type: circle !important;
  list-style-position: outside !important;
  padding-left: 24px !important;
  margin-top: 0.25em;
  margin-bottom: 0;
}

[contenteditable="true"] ul ul ul {
  list-style-type: square !important;
  list-style-position: outside !important;
  padding-left: 24px !important;
}

[contenteditable="true"] ol {
  list-style-type: decimal !important;
  list-style-position: outside !important;
  padding-left: 24px !important;
  margin-bottom: 0.9em;
}

[contenteditable="true"] ol ol {
  list-style-type: lower-alpha !important;
  list-style-position: outside !important;
  padding-left: 24px !important;
  margin-top: 0.25em;
  margin-bottom: 0;
}

[contenteditable="true"] ol ol ol {
  list-style-type: lower-roman !important;
  list-style-position: outside !important;
  padding-left: 24px !important;
}

[contenteditable="true"] li {
  margin-bottom: 0.25em;
}

[contenteditable="true"] blockquote {
  border-left: 3px solid #d4d4d8;
  padding-left: 16px;
  margin: 1.2em 0;
  color: #52525b;
  font-style: italic;
}

[contenteditable="true"] pre {
  background-color: #fafafa;
  padding: 14px 16px;
  border-radius: 8px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.875rem;
  overflow-x: auto;
  margin: 1.2em 0;
  border: 1px solid #e4e4e7;
}

[contenteditable="true"] code {
  background-color: #f4f4f5;
  padding: 2px 5px;
  border-radius: 4px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.875em;
  color: #be123c;
}

[contenteditable="true"] sup,
sup {
  vertical-align: super !important;
  font-size: 0.75em !important;
  line-height: 0 !important;
}

[contenteditable="true"] sub,
sub {
  vertical-align: sub !important;
  font-size: 0.75em !important;
  line-height: 0 !important;
}

@keyframes equawrite-spin {
  to { transform: rotate(360deg); }
}
`;

interface RichTextEditorProps {
  initialContent: string;
  onContentChange: (html: string, cleanLatexHtml: string) => void;
  onStatsChange?: (stats: {
    words: number;
    chars: number;
    readTime: number;
  }) => void;
  onPageStatsChange?: (pageStats: { current: number; total: number }) => void;
}

// --- Quill-like Document Model ---
interface _TextSegment {
  text: string;
  formats?: {
    bold?: boolean;
    italic?: boolean;
    // ... other formats
  };
}

export default function RichTextEditor({
  initialContent,
  onContentChange,
  onStatsChange,
  onPageStatsChange,
}: RichTextEditorProps) {
  const editorRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const savedRangeRef = useRef<Range | null>(null);
  const lastEmittedHtmlRef = useRef<string | null>(null);
  // Math modal states
  const [isMathModalOpen, setIsMathModalOpen] = useState(false);
  const [mathInitialLatex, setMathInitialLatex] = useState("");
  const [editingMathElement, setEditingMathElement] =
    useState<HTMLElement | null>(null);

  // Link modal states
  const [isLinkModalOpen, setIsLinkModalOpen] = useState(false);
  const [linkText, setLinkText] = useState("ABC");
  const [linkUrl, setLinkUrl] = useState("https://abc.com");

  // Image insert & convert modal states
  const [isImageInsertModalOpen, setIsImageInsertModalOpen] = useState(false);
  const [pendingScanImageEl, setPendingScanImageEl] = useState<HTMLImageElement | null>(null);

  // Scientific Document OCR & Image-to-LaTeX modal states
  const [isOcrModalOpen, setIsOcrModalOpen] = useState(false);
  const [ocrInitialFile, setOcrInitialFile] = useState<File | null>(null);
  const [isImageToLatexOpen, setIsImageToLatexOpen] = useState(false);

  // Editor configuration states
  const [activeFormats, setActiveFormats] = useState<string[]>([]);
  const [cleanLatexHtml, setCleanLatexHtml] = useState("");
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showLatexView, setShowLatexView] = useState(false);

  // Window width tracking for responsiveness
  const [windowWidth, setWindowWidth] = useState<number>(1200);

  useEffect(() => {
    setWindowWidth(window.innerWidth);
    const handleResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  // Dynamically inject self-contained editor styles into document head on mount
  useEffect(() => {
    if (
      typeof document !== "undefined" &&
      !document.getElementById("equawrite-styles")
    ) {
      const style = document.createElement("style");
      style.id = "equawrite-styles";
      style.innerHTML = EDITOR_STYLES;
      document.head.appendChild(style);
    }
  }, []);

  const isMobile = windowWidth < 768;
  // Set initial content when the component mounts or initialContent changes externally
  useEffect(() => {
    if (
      editorRef.current &&
      initialContent !== lastEmittedHtmlRef.current &&
      initialContent !== editorRef.current.innerHTML
    ) {
      const parsed = parsePastedLatexText(initialContent);
      editorRef.current.innerHTML = parsed;
      lastEmittedHtmlRef.current = editorRef.current.innerHTML;
      const nextCleanLatex = getCleanLatexHtml(editorRef.current.innerHTML);
      setCleanLatexHtml(nextCleanLatex);
      onContentChange(editorRef.current.innerHTML, nextCleanLatex);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialContent]);

  useEffect(() => {
    const handleFullscreenChange = () => {
      if (!document.fullscreenElement) {
        setIsFullscreen(false);
      }
    };

    document.addEventListener("fullscreenchange", handleFullscreenChange);

    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
    };
  }, []);

  // Convert raw editor HTML to clean {{latex}} format for the export panel and LaTeX Mode
  const getCleanLatexHtml = (rawHtml: string): string => {
    const tempDiv = document.createElement("div");
    tempDiv.innerHTML = rawHtml;

    // Replace each math-eq-container span with {{latex}} notation
    const mathSpans = tempDiv.querySelectorAll(".math-eq-container");
    mathSpans.forEach((span) => {
      const latex = span.getAttribute("data-latex") || "";
      const replacement = document.createTextNode(`{{${latex}}}`);
      span.parentNode?.replaceChild(replacement, span);
    });

    let plainText = "";
    const buildText = (node: Node) => {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as HTMLElement;
        const tag = el.tagName.toLowerCase();
        if (tag === "br") {
          plainText += "\n";
          return;
        }
        Array.from(el.childNodes).forEach(buildText);
        if (
          tag === "p" ||
          tag === "div" ||
          tag === "h1" ||
          tag === "h2" ||
          tag === "h3" ||
          tag === "li"
        ) {
          plainText += "\n";
        }
      } else if (node.nodeType === Node.TEXT_NODE) {
        plainText += node.textContent ?? "";
      }
    };
    buildText(tempDiv);

    return plainText
      .trim()
      .replace(/\u200B/g, "")
      .replace(/&nbsp;/gi, " ")
      .replace(/\u00A0/g, " ");
  };

  // Automatically transforms typed {{formula}}, $$formula$$, or \[formula\] in contenteditable text nodes into rendered KaTeX equations
  const checkAndRenderTypedMathInEditor = () => {
    if (!editorRef.current) return;
    const html = editorRef.current.innerHTML;
    if (!html.includes("{{") && !html.includes("$$") && !html.includes("\\["))
      return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;

    const walker = document.createTreeWalker(
      editorRef.current,
      NodeFilter.SHOW_TEXT,
    );
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const text = node.textContent || "";
      let start = -1;
      let end = -1;
      const prefixLen = 2;
      const suffixLen = 2;
      if (text.includes("{{") && text.includes("}}")) {
        start = text.indexOf("{{");
        end = findClosingLatexDelimiter(text, start);
      } else if (text.includes("$$")) {
        start = text.indexOf("$$");
        const nextIdx = text.indexOf("$$", start + 2);
        if (nextIdx !== -1) {
          end = nextIdx;
        }
      } else if (text.includes("\\[") && text.includes("\\]")) {
        start = text.indexOf("\\[");
        const nextIdx = text.indexOf("\\]", start + 2);
        if (nextIdx !== -1) {
          end = nextIdx;
        }
      }

      if (start !== -1 && end > start) {
        const rawLatex = text.slice(start + prefixLen, end).trim();
        if (rawLatex) {
          const cleanedLatex = cleanLatex(rawLatex);
          const mathml = latexToMathML(cleanedLatex);
          const escapedLatex = escapeHtml(cleanedLatex);
          const span = document.createElement("span");
          span.className = "math-eq-container";
          span.setAttribute("data-latex", escapedLatex);
          span.setAttribute("contenteditable", "false");
          span.innerHTML = mathml;

          const beforeText = document.createTextNode(text.slice(0, start));
          const afterText = document.createTextNode(
            text.slice(end + suffixLen),
          );
          const spacer = document.createTextNode("\u200B");

          const parent = node.parentNode;
          if (parent) {
            parent.insertBefore(beforeText, node);
            parent.insertBefore(span, node);
            parent.insertBefore(spacer, node);
            parent.insertBefore(afterText, node);
            parent.removeChild(node);

            // Position caret right after spacer
            const newRange = document.createRange();
            newRange.setStart(spacer, spacer.length);
            newRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(newRange);
            savedRangeRef.current = newRange.cloneRange();
            break;
          }
        }
      }
    }
  };

  // Sync editor innerHTML with HTML output & document saving
  const updateStatsAndHTML = () => {
    if (!editorRef.current) return;
    checkAndRenderTypedMathInEditor();
    const content = editorRef.current.innerHTML;
    lastEmittedHtmlRef.current = content;
    const cleanLatex = getCleanLatexHtml(content);
    setCleanLatexHtml(cleanLatex);
    onContentChange(content, cleanLatex);

    // Compute stats
    const text = editorRef.current.innerText || "";
    const cleanText = text.trim();
    const chars = cleanText.length;
    const words = cleanText === "" ? 0 : cleanText.split(/\s+/).length;
    const readTime = Math.max(1, Math.ceil(words / 200)); // Average 200 WPM
    onStatsChange?.({ words, chars, readTime });

    // Page stats based on A4 scroll height
    const total = Math.ceil(editorRef.current.scrollHeight / 1056) || 1;
    let current = 1;
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      try {
        const range = selection.getRangeAt(0).cloneRange();
        range.collapse(true);
        const rect = range.getBoundingClientRect();
        const editorRect = editorRef.current.getBoundingClientRect();
        if (rect && editorRect) {
          const caretOffset =
            rect.top - editorRect.top + editorRef.current.scrollTop;
          current = Math.ceil(caretOffset / 1056) || 1;
        }
      } catch {
        // Fallback
      }
    }
    onPageStatsChange?.({ current, total });
  };

  // Selection utilities
  const saveSelection = () => {
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      savedRangeRef.current = selection.getRangeAt(0).cloneRange();
    }
  };

  const restoreSelection = () => {
    if (savedRangeRef.current) {
      const selection = window.getSelection();
      if (selection) {
        selection.removeAllRanges();
        selection.addRange(savedRangeRef.current);
      }
    }
  };

  const checkSelectionFormats = () => {
    saveSelection();
    const formats: string[] = [];
    if (document.queryCommandState("bold")) formats.push("bold");
    if (document.queryCommandState("italic")) formats.push("italic");
    if (document.queryCommandState("underline")) formats.push("underline");
    if (document.queryCommandState("strikeThrough")) formats.push("strike");
    if (document.queryCommandState("insertUnorderedList")) formats.push("ul");
    if (document.queryCommandState("insertOrderedList")) formats.push("ol");
    if (document.queryCommandState("superscript")) formats.push("superscript");
    if (document.queryCommandState("subscript")) formats.push("subscript");

    // Check alignment
    if (document.queryCommandState("justifyLeft")) formats.push("left");
    if (document.queryCommandState("justifyCenter")) formats.push("center");
    if (document.queryCommandState("justifyRight")) formats.push("right");
    if (document.queryCommandState("justifyFull")) formats.push("justify");

    setActiveFormats(formats);
  };

  // Document formatting commands
  const execFormat = (command: string, value: string = "") => {
    restoreSelection();
    document.execCommand(command, false, value);
    checkSelectionFormats();
    updateStatsAndHTML();
    if (editorRef.current) editorRef.current.focus();
  };

  const handleHeadingChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    execFormat("formatBlock", `<${val}>`);
  };

  const handleSizeChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value; // Map to sizes 1 to 7
    execFormat("fontSize", val);
  };

  const handleFontChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    execFormat("fontName", val);
  };

  const insertLink = () => {
    saveSelection();
    const selectedText = savedRangeRef.current
      ? savedRangeRef.current.toString().trim()
      : "";
    setLinkText(selectedText);
    setLinkUrl("");
    setIsLinkModalOpen(true);
  };

  const handleSaveLink = () => {
    restoreSelection();
    const linkHtml = `<a href="${escapeHtml(linkUrl)}" target="_blank" rel="noopener noreferrer" style="color: #2563eb; text-decoration: underline;">${escapeHtml(linkText || linkUrl)}</a>`;
    insertHtmlAtCursor(linkHtml);
    updateStatsAndHTML();
    setIsLinkModalOpen(false);
  };

  const insertImage = () => {
    saveSelection();
    setIsImageInsertModalOpen(true);
  };

  const handleInsertImageUrl = (url: string) => {
    restoreSelection();
    const imageHtml = `<p><img src="${escapeHtml(url)}" alt="" style="max-width: 100%; height: auto; border-radius: 6px; margin: 8px 0;" /></p>`;
    insertHtmlAtCursor(imageHtml);
    updateStatsAndHTML();
  };

  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Tab") {
      const selection = window.getSelection();
      if (selection && selection.rangeCount > 0) {
        const range = selection.getRangeAt(0);
        let node = range.commonAncestorContainer;

        let targetLi: HTMLElement | null = null;
        while (node && node !== editorRef.current) {
          if (node.nodeName === "LI") {
            targetLi = node as HTMLElement;
            break;
          }
          node = node.parentNode as Node;
        }

        if (targetLi) {
          e.preventDefault();
          const offset = getCaretCharacterOffsetWithin(targetLi);
          let finalElement: HTMLElement;
          if (e.shiftKey) {
            finalElement = outdentListItem(targetLi);
          } else {
            indentListItem(targetLi);
            finalElement = targetLi;
          }
          setCaretCharacterOffsetWithin(finalElement, offset);
          updateStatsAndHTML();
        } else if (!e.shiftKey) {
          e.preventDefault();
          insertHtmlAtCursor("&nbsp;&nbsp;&nbsp;&nbsp;");
          updateStatsAndHTML();
        }
      }
    }
  };

  // Custom Inline HTML insertion at cursor
  const insertHtmlAtCursor = (html: string) => {
    if (!editorRef.current) return;
    editorRef.current.focus();

    const selection = window.getSelection();
    let range: Range | null = null;

    if (selection && selection.rangeCount > 0) {
      range = selection.getRangeAt(0);
      if (!editorRef.current.contains(range.commonAncestorContainer)) {
        range = null;
      }
    }

    if (!range && savedRangeRef.current) {
      if (
        editorRef.current.contains(
          savedRangeRef.current.commonAncestorContainer,
        )
      ) {
        range = savedRangeRef.current.cloneRange();
      }
    }

    if (!range) {
      range = document.createRange();
      range.selectNodeContents(editorRef.current);
      range.collapse(false);
    }

    range.deleteContents();

    const div = document.createElement("div");
    div.innerHTML = html;

    const fragment = document.createDocumentFragment();
    let node;
    let lastNode;
    while ((node = div.firstChild)) {
      lastNode = fragment.appendChild(node);
    }

    range.insertNode(fragment);

    // Reposition cursor immediately after inserted element
    if (lastNode) {
      const newRange = range.cloneRange();
      newRange.setStartAfter(lastNode);
      newRange.collapse(true);
      if (selection) {
        selection.removeAllRanges();
        selection.addRange(newRange);
      }
      savedRangeRef.current = newRange.cloneRange();
    }
  };

  // Auto-balance opening and closing LaTeX curly braces
  const balanceLatexBraces = (latex: string): string => {
    let openCount = 0;
    let clean = latex.trim();
    for (let i = 0; i < clean.length; i++) {
      const char = clean[i];
      const prevChar = i > 0 ? clean[i - 1] : "";
      const isEscaped = prevChar === "\\" && (i < 2 || clean[i - 2] !== "\\");
      if (!isEscaped) {
        if (char === "{") openCount++;
        else if (char === "}") {
          if (openCount > 0) openCount--;
        }
      }
    }
    if (openCount > 0) {
      clean += "}".repeat(openCount);
    }
    return clean;
  };

  // Parse pasted plain-text that may contain {{latex}} notation
  // and convert it into editor-compatible HTML with rendered equations.
  const parsePastedLatexText = (text: string): string => {
    if (!text) return "";

    // If input already contains structured HTML markup (e.g. from OCR modal, clipboard, or rich content)
    if (
      /<[a-z][\s\S]*>/i.test(text) &&
      !text.startsWith('<span class="math-eq-container"')
    ) {
      if (typeof document !== "undefined") {
        const doc = new DOMParser().parseFromString(text, "text/html");
        const walker = document.createTreeWalker(
          doc.body,
          NodeFilter.SHOW_TEXT,
        );
        const textNodes: Text[] = [];
        let n: Node | null;
        while ((n = walker.nextNode())) {
          if (!n.parentElement?.closest(".math-eq-container")) {
            textNodes.push(n as Text);
          }
        }

        for (const tn of textNodes) {
          let nodeText = tn.textContent || "";
          if (
            !nodeText.includes("{{") &&
            (nodeText.includes("$") ||
              /\\[a-zA-Z]+/.test(nodeText) ||
              /[\^_]/.test(nodeText))
          ) {
            nodeText = autoDetectMathInText(nodeText);
          }
          if (nodeText.includes("{{")) {
            const spanContainer = document.createElement("span");
            let pos = 0;
            while (pos < nodeText.length) {
              const start = nodeText.indexOf("{{", pos);
              if (start === -1) {
                spanContainer.appendChild(
                  document.createTextNode(nodeText.slice(pos)),
                );
                break;
              }
              if (start > pos) {
                spanContainer.appendChild(
                  document.createTextNode(nodeText.slice(pos, start)),
                );
              }
              const end = findClosingLatexDelimiter(nodeText, start);
              if (end === -1) {
                spanContainer.appendChild(
                  document.createTextNode(nodeText.slice(start)),
                );
                break;
              }
              const rawFormula = nodeText.slice(start + 2, end).trim();
              const cleanedFormula = cleanLatex(rawFormula);
              try {
                const mathml = latexToMathML(cleanedFormula);
                const escapedLatex = escapeHtml(cleanedFormula);
                const eqSpan = document.createElement("span");
                eqSpan.className = "math-eq-container";
                eqSpan.setAttribute("data-latex", escapedLatex);
                eqSpan.setAttribute("contenteditable", "false");
                eqSpan.innerHTML = mathml;
                spanContainer.appendChild(eqSpan);
              } catch {
                const escapedLatex = escapeHtml(cleanedFormula);
                const eqSpan = document.createElement("span");
                eqSpan.className = "math-eq-container";
                eqSpan.setAttribute("data-latex", escapedLatex);
                eqSpan.setAttribute("contenteditable", "false");
                eqSpan.innerHTML = latexToMathML(cleanedFormula);
                spanContainer.appendChild(eqSpan);
              }
              pos = end + 2;
            }
            const parent = tn.parentNode;
            if (parent) {
              while (spanContainer.firstChild) {
                parent.insertBefore(spanContainer.firstChild, tn);
              }
              parent.removeChild(tn);
            }
          }
        }
        return doc.body.innerHTML;
      }
    }

    // Plain text branch: auto-detect math expressions and delimiters
    let formattedText = text;
    if (
      !formattedText.includes("{{") &&
      (formattedText.includes("$") ||
        /\\[a-zA-Z]+/.test(formattedText) ||
        /[\^_]/.test(formattedText))
    ) {
      formattedText = autoDetectMathInText(formattedText);
    }

    const cleanText = formattedText
      .replace(/<p[^>]*>/gi, "\n")
      .replace(/<\/p>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<div[^>]*>/gi, "\n")
      .replace(/<\/div>/gi, "\n");

    // Extract delimited math blocks BEFORE splitting lines so multi-line LaTeX
    // (pmatrix, bmatrix, cases, align, aligned, etc.) survives round-trips intact.
    const extractedMath: Array<{ latex: string; isDisplay: boolean }> = [];
    const placeholderPrefix = "__EQUAWRITE_MATH_BLOCK_";
    let tokenizedText = "";
    let scanPos = 0;

    while (scanPos < cleanText.length) {
      const idxDoubleBrace = cleanText.indexOf("{{", scanPos);
      const idxDoubleDollar = cleanText.indexOf("$$", scanPos);
      const idxSlashBracket = cleanText.indexOf("\\[", scanPos);

      const candidates: Array<{
        idx: number;
        kind: "brace" | "dollar" | "bracket";
      }> = [];
      if (idxDoubleBrace !== -1)
        candidates.push({ idx: idxDoubleBrace, kind: "brace" });
      if (idxDoubleDollar !== -1)
        candidates.push({ idx: idxDoubleDollar, kind: "dollar" });
      if (idxSlashBracket !== -1)
        candidates.push({ idx: idxSlashBracket, kind: "bracket" });

      if (candidates.length === 0) {
        tokenizedText += cleanText.slice(scanPos);
        break;
      }

      candidates.sort((a, b) => a.idx - b.idx);
      const next = candidates[0];
      if (next.idx > scanPos) {
        tokenizedText += cleanText.slice(scanPos, next.idx);
      }

      let endIdx = -1;
      let isDisplay = false;
      if (next.kind === "brace") {
        endIdx = findClosingLatexDelimiter(cleanText, next.idx);
      } else if (next.kind === "dollar") {
        endIdx = cleanText.indexOf("$$", next.idx + 2);
        isDisplay = true;
      } else if (next.kind === "bracket") {
        endIdx = cleanText.indexOf("\\]", next.idx + 2);
        isDisplay = true;
      }

      if (endIdx === -1) {
        const rawFallback = cleanText
          .slice(next.idx + 2)
          .replace(/\}\}+$/, "")
          .trim();
        if (next.kind === "brace" && rawFallback) {
          const id = extractedMath.length;
          extractedMath.push({
            latex: balanceLatexBraces(rawFallback),
            isDisplay: false,
          });
          tokenizedText += `${placeholderPrefix}${id}__`;
          break;
        }
        tokenizedText += cleanText.slice(next.idx, next.idx + 2);
        scanPos = next.idx + 2;
        continue;
      }

      const rawFormula = cleanText.slice(next.idx + 2, endIdx).trim();
      const id = extractedMath.length;
      extractedMath.push({ latex: rawFormula, isDisplay });
      tokenizedText += `${placeholderPrefix}${id}__`;
      scanPos =
        endIdx +
        (next.kind === "brace" && cleanText[endIdx + 1] !== "}" ? 1 : 2);
    }

    const lines = tokenizedText
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);
    const placeholderRegex = new RegExp(`${placeholderPrefix}(\\d+)__`, "g");

    const processLine = (
      line: string,
    ): { html: string; isOnlyDisplayMath: boolean } => {
      let resultHtml = "";
      let lastIdx = 0;
      let match: RegExpExecArray | null;
      placeholderRegex.lastIndex = 0;

      while ((match = placeholderRegex.exec(line)) !== null) {
        if (match.index > lastIdx) {
          resultHtml += escapeHtml(line.slice(lastIdx, match.index));
        }
        const entry = extractedMath[Number(match[1])];
        if (entry) {
          const cleanedLatex = cleanLatex(entry.latex);
          const mathml = latexToMathML(cleanedLatex);
          const escapedLatex = escapeHtml(cleanedLatex);
          const displayAttr = entry.isDisplay ? ` data-display="true"` : "";
          resultHtml += `<span class="math-eq-container" data-latex="${escapedLatex}"${displayAttr} contenteditable="false">${mathml}</span>`;
        }
        lastIdx = match.index + match[0].length;
      }

      if (lastIdx < line.length) {
        resultHtml += escapeHtml(line.slice(lastIdx));
      }

      const soloMatch = line
        .trim()
        .match(new RegExp(`^${placeholderPrefix}(\\d+)__$`));
      const isOnlyDisplayMath = Boolean(
        soloMatch && extractedMath[Number(soloMatch[1])]?.isDisplay,
      );
      return { html: resultHtml, isOnlyDisplayMath };
    };

    if (lines.length === 1) {
      const processed = processLine(lines[0]);
      if (processed.html.startsWith("<p")) return processed.html;
      return processed.isOnlyDisplayMath
        ? `<p class="math-eq-display">${processed.html}</p>`
        : `<p>${processed.html}</p>`;
    }

    const htmlLines: string[] = [];
    for (const line of lines) {
      const numberMatch = line.match(
        /^\s*([\d\u0966-\u096F]+|[\p{L}\u0900-\u097F])[.)]\s*(.+)$/u,
      );
      if (numberMatch) {
        const numberLabel = `${numberMatch[1]}.`;
        const rest = numberMatch[2];
        const processed = processLine(rest);
        htmlLines.push(`<p>${numberLabel} ${processed.html || "<br>"}</p>`);
        continue;
      }

      const processed = processLine(line);
      htmlLines.push(
        processed.isOnlyDisplayMath
          ? `<p class="math-eq-display">${processed.html}</p>`
          : `<p>${processed.html || "<br>"}</p>`,
      );
    }

    return htmlLines.join("");
  };

  // Convert text written in LaTeX Mode into rich visual HTML with rendered MathML equations
  const parseLatexModeTextToHtml = (text: string): string => {
    if (!text) return "";
    return parsePastedLatexText(text);
  };

  // Sync content typed in LaTeX mode back into the visual editor DOM and update stats
  const syncLatexToVisualEditor = (latexText: string) => {
    if (!editorRef.current) return;
    const parsedHtml = parseLatexModeTextToHtml(latexText);
    editorRef.current.innerHTML = parsedHtml;
    lastEmittedHtmlRef.current = parsedHtml;

    onContentChange(parsedHtml, latexText);

    // Compute stats
    const text = editorRef.current.innerText || "";
    const cleanText = text.trim();
    const chars = cleanText.length;
    const words = cleanText === "" ? 0 : cleanText.split(/\s+/).length;
    const readTime = Math.max(1, Math.ceil(words / 200));
    onStatsChange?.({ words, chars, readTime });
  };

  const handleLatexTextareaChange = (
    e: React.ChangeEvent<HTMLTextAreaElement>,
  ) => {
    const val = e.target.value;
    setCleanLatexHtml(val);
    syncLatexToVisualEditor(val);
  };

  // Handle paste to intercept and process equations, symbols, and formatting
  const scanAndInsertImageFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = async (uploadEvent) => {
      const base64Url = uploadEvent.target?.result as string;
      if (!base64Url) return;

      restoreSelection();
      const placeholderId = `scan_latex_${Date.now()}_${Math.random().toString(36).substring(7)}`;
      const placeholderHtml = `<span id="${placeholderId}" class="math-scan-badge" style="display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; background-color: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 6px; color: #166534; font-size: 0.85rem; font-weight: 500;"><span>⏳</span> Scanning image equation to proper LaTeX...</span>`;
      insertHtmlAtCursor(placeholderHtml);
      updateStatsAndHTML();

      try {
        const res = await fetch("/api/ocr", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ image: base64Url, target_type: "math" }),
        });

        const placeholderEl = editorRef.current?.querySelector(
          `#${placeholderId}`,
        );

        if (res.ok) {
          const data = await res.json();
          let docHtml = "";

          if (Array.isArray(data.blocks) && data.blocks.length > 0) {
            for (const b of data.blocks) {
              if (b.type === "math" && (b.latex || b.content)) {
                const cleaned = cleanLatex(b.latex || b.content);
                docHtml += `<p class="math-eq-display">{{ ${cleaned} }}</p>`;
              } else if (b.content) {
                const formatted = autoDetectMathInText(b.content);
                docHtml += `<p>${formatted.replace(/\r?\n/g, "<br>")}</p>`;
              } else if (b.latex) {
                const cleaned = cleanLatex(b.latex);
                docHtml += `<p class="math-eq-display">{{ ${cleaned} }}</p>`;
              }
            }
          } else if (
            data.latex &&
            typeof data.latex === "string" &&
            data.latex.trim().length > 0
          ) {
            const raw = data.latex.trim();
            if (
              raw.includes("$$") ||
              raw.includes("$") ||
              containsProseWords(raw)
            ) {
              docHtml = autoDetectMathInText(raw)
                .split(/\r?\n\r?\n/)
                .map((p) => `<p>${p.replace(/\r?\n/g, "<br>")}</p>`)
                .join("");
            } else {
              const cleaned = cleanLatex(raw);
              docHtml = `<p class="math-eq-display">{{ ${cleaned} }}</p>`;
            }
          } else if (
            data.plain_text &&
            typeof data.plain_text === "string" &&
            data.plain_text.trim().length > 0
          ) {
            const formatted = autoDetectMathInText(data.plain_text.trim());
            docHtml = `<p>${formatted.replace(/\r?\n/g, "<br>")}</p>`;
          }

          if (docHtml.trim()) {
            const parsed = parsePastedLatexText(docHtml);
            if (placeholderEl && placeholderEl.parentNode) {
              const temp = document.createElement("div");
              temp.innerHTML = parsed;
              const parentP = placeholderEl.parentElement;
              if (
                parentP &&
                parentP.tagName === "P" &&
                parentP.childNodes.length === 1
              ) {
                const fragment = document.createDocumentFragment();
                while (temp.firstChild) {
                  fragment.appendChild(temp.firstChild);
                }
                parentP.parentNode?.replaceChild(fragment, parentP);
              } else {
                const newNodes = Array.from(temp.childNodes);
                newNodes.forEach((node) =>
                  placeholderEl.parentNode?.insertBefore(node, placeholderEl),
                );
                placeholderEl.parentNode.removeChild(placeholderEl);
              }
            } else {
              insertHtmlAtCursor(parsed);
            }
            updateStatsAndHTML();
            return;
          }
        }

        // Fallback: If not recognized as math or failed, keep as image
        const imgHtml = `<p><img src="${escapeHtml(base64Url)}" alt="Pasted Image" style="max-width: 100%; height: auto; border-radius: 6px; margin: 8px 0;" /></p>`;
        if (placeholderEl && placeholderEl.parentNode) {
          const temp = document.createElement("div");
          temp.innerHTML = imgHtml;
          placeholderEl.parentNode.replaceChild(
            temp.firstElementChild || temp,
            placeholderEl,
          );
        } else {
          insertHtmlAtCursor(imgHtml);
        }
        updateStatsAndHTML();
      } catch (err) {
        console.error("Auto math scan error:", err);
        const placeholderEl = editorRef.current?.querySelector(
          `#${placeholderId}`,
        );
        const imgHtml = `<p><img src="${escapeHtml(base64Url)}" alt="Pasted Image" style="max-width: 100%; height: auto; border-radius: 6px; margin: 8px 0;" /></p>`;
        if (placeholderEl && placeholderEl.parentNode) {
          const temp = document.createElement("div");
          temp.innerHTML = imgHtml;
          placeholderEl.parentNode.replaceChild(
            temp.firstElementChild || temp,
            placeholderEl,
          );
        } else {
          insertHtmlAtCursor(imgHtml);
        }
        updateStatsAndHTML();
      }
    };
    reader.readAsDataURL(file);
  };

  const handleEditorDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (e.dataTransfer.types.includes("Files")) {
      e.preventDefault();
    }
  };

  const handleEditorDrop = (e: React.DragEvent<HTMLDivElement>) => {
    const imageFiles = Array.from(e.dataTransfer.files || []).filter((f) =>
      f.type.startsWith("image/"),
    );
    if (imageFiles.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      imageFiles.forEach((file) => scanAndInsertImageFile(file));
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    saveSelection();

    // Handle pasted image files (e.g. screenshots, copied multiple image files) - Auto scan into LaTeX
    if (e.clipboardData.files && e.clipboardData.files.length > 0) {
      const imageFiles = Array.from(e.clipboardData.files).filter((f) =>
        f.type.startsWith("image/"),
      );
      if (imageFiles.length > 0) {
        e.preventDefault();
        imageFiles.forEach((file) => scanAndInsertImageFile(file));
        return;
      }
    }

    const html = e.clipboardData.getData("text/html");
    const plainText = e.clipboardData.getData("text/plain");

    // ──── DEBUG LOGGING ─────────────────────────────────────────────────────
    console.group("📋 PASTE DEBUG");
    console.log("MIME types:", Array.from(e.clipboardData.types));
    console.log("Plain text (first 500):", plainText.slice(0, 500));
    console.log("HTML (first 1000):", html.slice(0, 1000));
    // ────────────────────────────────────────────────────────────────────────

    // Check for raw MathML string in plain text payload first
    const mathmlLatex = convertMathMLToLatex(plainText);
    if (mathmlLatex) {
      console.log("✅ MathML detected in plainText, latex:", mathmlLatex);
      console.groupEnd();
      e.preventDefault();
      const parsed = parsePastedLatexText(`{{${mathmlLatex}}}`);
      insertHtmlAtCursor(parsed);
      updateStatsAndHTML();
      return;
    }

    // Process Google Docs / MS Word HTML or plain text payload
    const mathText = clipboardMathToLatexText(html, plainText);
    console.log(
      "clipboardMathToLatexText result (first 500):",
      mathText?.slice(0, 500),
    );
    console.groupEnd();

    if (mathText !== null && mathText.trim() !== "") {
      e.preventDefault();
      const parsed = parsePastedLatexText(mathText);
      insertHtmlAtCursor(parsed);
      updateStatsAndHTML();
    }
  };

  // Handle copy: convert math-eq-container spans to proper <math> MathML for Google Docs / MS Word
  const handleCopy = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return;

    const range = selection.getRangeAt(0);
    const fragment = range.cloneContents();

    // Create a temporary container to manipulate cloned DOM
    const tempDiv = document.createElement("div");
    tempDiv.appendChild(fragment);

    // Build plain-text version (with LaTeX notation for equations)
    let plainText = "";
    const buildPlainText = (node: Node) => {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as HTMLElement;
        if (el.classList && el.classList.contains("math-eq-container")) {
          const latex = el.getAttribute("data-latex") || "";
          plainText += `$${latex}$`;
          return;
        }
        const tag = el.tagName.toLowerCase();
        if (tag === "br" || tag === "p" || tag === "div") {
          plainText += "\n";
        }
        Array.from(el.childNodes).forEach(buildPlainText);
        if (tag === "p" || tag === "div") plainText += "\n";
      } else if (node.nodeType === Node.TEXT_NODE) {
        plainText += node.textContent ?? "";
      }
    };
    buildPlainText(tempDiv);

    // Build HTML version: replace math-eq-container spans with proper <math> MathML
    const mathSpans = tempDiv.querySelectorAll(".math-eq-container");
    mathSpans.forEach((span) => {
      const latex = span.getAttribute("data-latex") || "";
      if (!latex) return;
      try {
        const mathml = latexToMathML(latex);
        const wrapper = document.createElement("span");
        wrapper.innerHTML = mathml;
        span.parentNode?.replaceChild(wrapper, span);
      } catch {
        // Fallback: keep LaTeX inline text
        const text = document.createTextNode(`$${latex}$`);
        span.parentNode?.replaceChild(text, span);
      }
    });

    const htmlContent = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body>${tempDiv.innerHTML}</body></html>`;

    e.preventDefault();
    e.clipboardData.setData("text/html", htmlContent);
    e.clipboardData.setData("text/plain", plainText.trim());
  };

  // Open math modal
  const handleOpenMathModal = () => {
    saveSelection();
    setEditingMathElement(null);
    setMathInitialLatex("");
    setIsMathModalOpen(true);
  };

  // Intercept single-click on formula or image inside editor
  const handleEditorClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const mathContainer = target.closest(
      ".math-eq-container",
    ) as HTMLElement | null;
    if (mathContainer) {
      e.preventDefault();
      e.stopPropagation();
      const latexVal = mathContainer.getAttribute("data-latex") || "";
      setEditingMathElement(mathContainer);
      setMathInitialLatex(latexVal);
      setIsMathModalOpen(true);
      return;
    }

    // If an <img> is clicked, open confirmation modal to scan & convert to LaTeX
    if (target.nodeName === "IMG") {
      setPendingScanImageEl(target as HTMLImageElement);
    }
  };

  // Intercept double-click on formula inside editor to edit it (keep for backward compat)
  const handleEditorDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const mathContainer = target.closest(
      ".math-eq-container",
    ) as HTMLElement | null;
    if (mathContainer) {
      e.preventDefault();
    }
  };

  const handleSaveMath = (latex: string, mathml: string) => {
    const trimmedLatex = latex.trim();
    if (!trimmedLatex) return;

    if (editingMathElement) {
      // Edit mode: replace MathML
      const rawLatex = trimmedLatex
        .replace(/^\{\{\s*/, "")
        .replace(/\s*\}\}$/, "");
      let cleanMathml = mathml;
      if (!cleanMathml) {
        try {
          cleanMathml = latexToMathML(rawLatex);
        } catch {
          cleanMathml = "";
        }
      }
      editingMathElement.setAttribute("data-latex", rawLatex);
      editingMathElement.innerHTML = cleanMathml;
      setEditingMathElement(null);
    } else {
      // Insert mode
      restoreSelection();

      // Check if text already has {{ ... }} or is a pure formula
      let formattedLatexText: string;
      if (trimmedLatex.includes("{{")) {
        formattedLatexText = trimmedLatex;
      } else {
        const lines = trimmedLatex
          .split(/\r?\n/)
          .filter((l) => l.trim().length > 0);
        formattedLatexText = lines
          .map((l) => {
            const tr = l.trim();
            if (tr.includes("{{")) return tr;
            if (
              !containsProseWords(tr) &&
              (tr.startsWith("\\") ||
                /\\[a-zA-Z]+/.test(tr) ||
                !containsProseWords(tr))
            ) {
              return `{{${tr}}}`;
            }
            return autoDetectMathInText(tr);
          })
          .join("\n\n");
      }

      const parsedHtml = parsePastedLatexText(formattedLatexText);
      insertHtmlAtCursor(parsedHtml);
    }
    updateStatsAndHTML();
  };

  const handleShowLatex = () => {
    const nextState = !showLatexView;
    if (!nextState) {
      // Switching back from LaTeX view to Visual view
      syncLatexToVisualEditor(cleanLatexHtml);
    } else if (editorRef.current) {
      // Switching to LaTeX view
      const content = editorRef.current.innerHTML;
      const cleanLatex = getCleanLatexHtml(content);
      setCleanLatexHtml(cleanLatex);
    }
    setShowLatexView(nextState);
  };

  const toggleFullscreen = () => {
    if (!containerRef.current) return;

    if (!document.fullscreenElement) {
      containerRef.current.requestFullscreen().catch((err) => {
        alert(
          `Error attempting to enable full-screen mode: ${err.message} (${err.name})`,
        );
      });
      setIsFullscreen(true);
    } else {
      document.exitFullscreen();
      setIsFullscreen(false);
    }
  };

  return (
    <div
      ref={containerRef}
      style={{
        display: "flex",
        height: isFullscreen ? "100vh" : "100%",
        width: isFullscreen ? "100vw" : "100%",
        position: isFullscreen ? "fixed" : "relative",
        top: isFullscreen ? 0 : "auto",
        left: isFullscreen ? 0 : "auto",
        zIndex: isFullscreen ? 9999 : "auto",
        backgroundColor: "#f8fafc",
        minHeight: 0,
        boxSizing: "border-box",
        padding: 0,
      }}
    >
      <div
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          height: "100%",
          minHeight: 0,
        }}
      >
        {/* EDITOR AND TOOLBAR COLUMN */}
        {/* This column is always visible unless in 'html' only mode */}
        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            height: "100%",
            minWidth: 0,
          }}
        >
          {/* RICH TEXT TOOLBAR */}
          <EditorToolbar
            isMobile={isMobile}
            activeFormats={activeFormats}
            execFormat={execFormat}
            handleFontChange={handleFontChange}
            handleSizeChange={handleSizeChange}
            handleHeadingChange={handleHeadingChange}
            insertLink={insertLink}
            insertImage={insertImage}
            handleOpenMathModal={handleOpenMathModal}
            handleOpenOcrModal={() => setIsOcrModalOpen(true)}
            handleOpenImageToLatexModal={() => setIsImageToLatexOpen(true)}
            showLatexView={showLatexView}
            handleShowLatex={handleShowLatex}
            isFullscreen={isFullscreen}
            toggleFullscreen={toggleFullscreen}
          />

          {/* EDITOR AREA (100% WIDTH/HEIGHT SCROLLABLE) */}
          <div className="editor-well">
            <div className="editor-sheet">
              {/* LaTeX Code View */}
              <div
                key="latex-editor-view"
                style={{
                  backgroundColor: "#ffffff",
                  flex: 1,
                  width: "100%",
                  height: "100%",
                  display: showLatexView ? "flex" : "none",
                  flexDirection: "column",
                }}
              >
                <textarea
                  value={cleanLatexHtml}
                  onChange={handleLatexTextareaChange}
                  aria-label="LaTeX source editor"
                  placeholder="Type or paste text and formulas directly (e.g. {{x^2 + y^2 = z^2}} or \frac{a}{b} = 2)..."
                  style={{
                    margin: 0,
                    width: "100%",
                    height: "100%",
                    flex: 1,
                    outline: "none",
                    border: "none",
                    resize: "none",
                    overflowY: "auto",
                    color: "#18181b",
                    fontSize: "0.9rem",
                    fontFamily: "var(--font-mono)",
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    lineHeight: "1.7",
                    padding: "24px 32px",
                    boxSizing: "border-box",
                    background: "#ffffff",
                  }}
                />
              </div>

              {/* Visual Editor View */}
              <div
                key="visual-editor-view"
                ref={editorRef}
                suppressContentEditableWarning={true}
                contentEditable
                aria-label="Document editor content"
                onInput={updateStatsAndHTML}
                onSelect={checkSelectionFormats}
                onKeyUp={checkSelectionFormats}
                onMouseUp={checkSelectionFormats}
                onClick={handleEditorClick}
                onCopy={handleCopy}
                onDoubleClick={handleEditorDoubleClick}
                onKeyDown={handleEditorKeyDown}
                onPaste={handlePaste}
                onDragOver={handleEditorDragOver}
                onDrop={handleEditorDrop}
                style={{
                  width: "100%",
                  flex: 1,
                  minHeight: "100%",
                  border: "none",
                  borderRadius: 0,
                  boxShadow: "none",
                  padding: "24px 32px",
                  outline: "none",
                  fontSize: "0.98rem",
                  color: "#18181b",
                  lineHeight: "1.7",
                  cursor: "text",
                  display: showLatexView ? "none" : "block",
                }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Visual Equation Editor Popover Modal */}
      <EquationEditorModal
        isOpen={isMathModalOpen}
        initialLatex={mathInitialLatex}
        onClose={() => {
          setIsMathModalOpen(false);
          setEditingMathElement(null);
        }}
        onSave={handleSaveMath}
      />

      {/* Custom Link Editor Modal */}
      <LinkModal
        isOpen={isLinkModalOpen}
        onClose={() => setIsLinkModalOpen(false)}
        linkText={linkText}
        setLinkText={setLinkText}
        linkUrl={linkUrl}
        setLinkUrl={setLinkUrl}
        onSave={handleSaveLink}
      />

      {/* Custom Image Insert Modal */}
      <ImageInsertModal
        isOpen={isImageInsertModalOpen}
        onClose={() => setIsImageInsertModalOpen(false)}
        onInsertUrl={handleInsertImageUrl}
      />

      {/* Convert Inline Image to LaTeX Modal */}
      <Modal
        isOpen={pendingScanImageEl !== null}
        onClose={() => setPendingScanImageEl(null)}
        title="Convert Image to LaTeX"
        maxWidth="400px"
      >
        <div style={{ padding: "20px 24px" }}>
          <p style={{ margin: "0 0 18px", fontSize: "0.9rem", color: "#52525b", lineHeight: 1.5 }}>
            Scan this image and convert any mathematical expressions into editable LaTeX?
          </p>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px" }}>
            <button
              type="button"
              onClick={() => setPendingScanImageEl(null)}
              style={{
                padding: "8px 14px",
                fontSize: "0.85rem",
                fontWeight: 500,
                color: "#52525b",
                backgroundColor: "#f4f4f5",
                border: "1px solid #e4e4e7",
                borderRadius: "6px",
                cursor: "pointer",
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                const img = pendingScanImageEl;
                setPendingScanImageEl(null);
                if (img) {
                  scanAndConvertImageNode(img).then((converted) => {
                    if (converted) updateStatsAndHTML();
                  });
                }
              }}
              style={{
                padding: "8px 16px",
                fontSize: "0.85rem",
                fontWeight: 500,
                color: "#ffffff",
                backgroundColor: "#18181b",
                border: "none",
                borderRadius: "6px",
                cursor: "pointer",
              }}
            >
              Convert to LaTeX
            </button>
          </div>
        </div>
      </Modal>

      {/* Scientific Document OCR Modal */}
      <ScientificOcrModal
        isOpen={isOcrModalOpen}
        initialFile={ocrInitialFile}
        onClose={() => {
          setIsOcrModalOpen(false);
          setOcrInitialFile(null);
        }}
        onInsertIntoEditor={(htmlToInsert) => {
          if (!editorRef.current) return;
          editorRef.current.focus();
          const parsed = parsePastedLatexText(htmlToInsert);
          insertHtmlAtCursor(parsed);
          updateStatsAndHTML();
        }}
      />

      {/* Image to LaTeX Modal */}
      <ImageToLatexModal
        isOpen={isImageToLatexOpen}
        onClose={() => setIsImageToLatexOpen(false)}
        onInsertIntoEditor={(ltx) => {
          if (!editorRef.current) return;
          const trimmed = ltx.trim();
          if (!trimmed) return;
          editorRef.current.focus();
          let normalized = trimmed;
          let htmlToInsert = "";
          if (
            (normalized.startsWith("$$") &&
              normalized.endsWith("$$") &&
              normalized.length >= 4 &&
              normalized.indexOf("$$", 2) === normalized.length - 2) ||
            (normalized.startsWith("\\[") &&
              normalized.endsWith("\\]") &&
              normalized.length >= 4 &&
              normalized.indexOf("\\]", 2) === normalized.length - 2) ||
            (normalized.startsWith("{{") &&
              normalized.endsWith("}}") &&
              normalized.length >= 4 &&
              normalized.indexOf("}}", 2) === normalized.length - 2)
          ) {
            normalized = normalized.slice(2, -2).trim();
            htmlToInsert = `<p class="math-eq-display">{{ ${normalized} }}</p>`;
          } else if (
            normalized.startsWith("$") &&
            normalized.endsWith("$") &&
            normalized.length >= 2 &&
            normalized.indexOf("$", 1) === normalized.length - 1
          ) {
            normalized = normalized.slice(1, -1).trim();
            htmlToInsert = `<p class="math-eq-display">{{ ${normalized} }}</p>`;
          } else if (/\$\$[\s\S]+?\$\$|\$[^$]+\$|\\\[[\s\S]+?\\\]|\{\{[\s\S]+?\}\}/.test(normalized)) {
            htmlToInsert = `<p>${normalized}</p>`;
          } else {
            htmlToInsert = `<p class="math-eq-display">{{ ${normalized} }}</p>`;
          }
          const parsed = parsePastedLatexText(htmlToInsert);
          insertHtmlAtCursor(parsed);
          updateStatsAndHTML();
        }}
      />
    </div>
  );
}
