"use client";

import { useEffect, useRef, useState } from "react";
import EquationEditorModal from "./EquationEditorModal";
import EquationOcrModal from "./EquationOcrModal";
import { latexToMathML } from "./MathParser";
import { clipboardMathToLatexText, convertMathMLToLatex } from "./PasteMath";
import { autoDetectMathInText } from "./MathDetector";
import LinkModal from "./LinkModal";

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
  font-size: 1.15em;
  line-height: normal;
  vertical-align: middle;
}

.large-op {
  font-size: 1.45em;
  padding-right: 0.1em;
}

/* Display (block) equation paragraph - centered on its own line */
.math-eq-display {
  text-align: center !important;
  margin: 0.5em 0 !important;
}

.math-eq-display .math-eq-container {
  font-size: 1.15em;
}

/* Math Equation Editable Element */
.math-eq-container {
  position: relative;
  display: inline;
  cursor: pointer;
  user-select: none;
}

.math-eq-container math {
  vertical-align: middle;
}

/* Equation LaTeX Tooltip */
.math-eq-container::after {
  content: "Formula: " attr(data-latex);
  position: absolute;
  bottom: 130%;
  left: 50%;
  transform: translateX(-50%);
  padding: 6px 10px;
  border-radius: 6px;
  font-size: 0.725rem;
  font-family: Consolas, monospace;
  white-space: nowrap;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.15s ease-in-out, transform 0.15s ease-in-out;
  background-color: #0f172a;
  color: #ffffff;
  z-index: 9999;
}

.math-eq-container:hover::after {
  opacity: 1;
  transform: translateX(-50%) translateY(-2px);
}

/* Math Placeholder style */
.math-placeholder {
  color: #94a3b8;
  font-weight: normal;
  font-family: inherit;
  opacity: 0.6;
  padding: 0 2px;
  display: inline-block;
}

/* Rich Text Formatting Defaults Inside ContentEditable */
[contenteditable="true"] h1 {
  font-size: 2rem;
  font-weight: 700;
  margin-top: 1.2em;
  margin-bottom: 0.4em;
  color: #0f172a;
  line-height: 1.25;
}

[contenteditable="true"] h2 {
  font-size: 1.5rem;
  font-weight: 600;
  margin-top: 1.2em;
  margin-bottom: 0.4em;
  color: #1e293b;
  line-height: 1.3;
}

[contenteditable="true"] h3 {
  font-size: 1.25rem;
  font-weight: 600;
  margin-top: 1.2em;
  margin-bottom: 0.4em;
  color: #334155;
  line-height: 1.35;
}

[contenteditable="true"] p {
  margin-bottom: 1em;
  font-size: 1rem;
  color: #334155;
}

[contenteditable="true"] ul {
  list-style-type: disc !important;
  list-style-position: outside !important;
  padding-left: 24px !important;
  margin-bottom: 1em;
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
  margin-bottom: 1em;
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
  border-left: 4px solid #3b82f6;
  padding-left: 16px;
  margin: 1.5em 0;
  color: #475569;
  font-style: italic;
}

[contenteditable="true"] pre {
  background-color: #f1f5f9;
  padding: 14px 18px;
  border-radius: 8px;
  font-family: Consolas, Monaco, "Andale Mono", "Ubuntu Mono", monospace;
  font-size: 0.9rem;
  overflow-x: auto;
  margin: 1.5em 0;
  border: 1px solid #e2e8f0;
}

[contenteditable="true"] code {
  background-color: #f1f5f9;
  padding: 2px 5px;
  border-radius: 4px;
  font-family: Consolas, Monaco, monospace;
  font-size: 0.9em;
  color: #ef4444;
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
`;

interface RichTextEditorProps {
  initialContent: string;
  onContentChange: (html: string, cleanLatexHtml: string) => void;
  onStatsChange?: (stats: { words: number; chars: number; readTime: number }) => void;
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

  // Math modal states
  const [isMathModalOpen, setIsMathModalOpen] = useState(false);
  const [mathInitialLatex, setMathInitialLatex] = useState("");
  const [editingMathElement, setEditingMathElement] = useState<HTMLElement | null>(null);
  const [isOcrModalOpen, setIsOcrModalOpen] = useState(false);

  // Link modal states
  const [isLinkModalOpen, setIsLinkModalOpen] = useState(false);
  const [linkText, setLinkText] = useState("ABC");
  const [linkUrl, setLinkUrl] = useState("https://abc.com");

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
    if (typeof document !== "undefined" && !document.getElementById("equawrite-styles")) {
      const style = document.createElement("style");
      style.id = "equawrite-styles";
      style.innerHTML = EDITOR_STYLES;
      document.head.appendChild(style);
    }
  }, []);

  const isMobile = windowWidth < 768;
  // Set initial content when the component mounts or initialContent changes
  useEffect(() => {
    if (editorRef.current && initialContent !== editorRef.current.innerHTML) {
      editorRef.current.innerHTML = initialContent;
    }
    // TODO: We will later parse initialContent into our documentModel here.
    updateStatsAndHTML();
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


  // Convert raw editor HTML to clean {{latex}} format for the export panel
  const getCleanLatexHtml = (rawHtml: string): string => {
    // Use a temporary DOM element to parse and transform
    const tempDiv = document.createElement("div");
    tempDiv.innerHTML = rawHtml;

    // Replace each math-eq-container span with {{latex}} notation
    const mathSpans = tempDiv.querySelectorAll(".math-eq-container");
    mathSpans.forEach((span) => {
      const latex = span.getAttribute("data-latex") || "";
      const replacement = document.createTextNode(`{{${latex}}}`);
      span.parentNode?.replaceChild(replacement, span);
    });

    // Remove zero-width spaces (\u200B) and convert non-breaking spaces (&nbsp; / \u00A0) into normal spaces
    const cleanHtml = tempDiv.innerHTML
      .replace(/\u200B/g, "")
      .replace(/&nbsp;/gi, " ")
      .replace(/\u00A0/g, " ");
    return cleanHtml;
  };

  // Sync editor innerHTML with HTML output & document saving
  const updateStatsAndHTML = () => {
    if (!editorRef.current) return;
    const content = editorRef.current.innerHTML;
    const cleanLatex = getCleanLatexHtml(content);
    setCleanLatexHtml(cleanLatex);
    onContentChange(content, cleanLatex);

    // Compute stats
    const text = editorRef.current.innerText || "";
    const cleanText = text.trim();
    const chars = cleanText.length;
    const words = cleanText === "" ? 0 : cleanText.split(/\s+/).length;
    const readTime = Math.max(1, Math.ceil(words / 200)); // Average 200 WPM
    // setStats({ words, chars, readTime });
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
          const caretOffset = rect.top - editorRect.top + editorRef.current.scrollTop;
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

    // --- Refactored "bold" command ---
    if (command === "bold") {
      // This is a placeholder for a real implementation.
      // A real implementation would:
      // 1. Get the current selection range.
      // 2. Find the corresponding segments in our `documentModel`.
      // 3. Toggle the `bold: true` attribute on those segments.
      // 4. Re-render the document model to the DOM.
      console.log("Applying bold format to the document model (not implemented yet).");
    } else {
      // Fallback to the old method for other commands
      document.execCommand(command, false, value);
    }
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
    const selectedText = savedRangeRef.current ? savedRangeRef.current.toString().trim() : "";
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
    const url = prompt("Enter Image URL:");
    if (url) {
      restoreSelection();
      // Use escapeHtml to prevent XSS from the URL attribute
      const imageHtml = `<img src="${escapeHtml(url)}" alt="" style="max-width: 100%; height: auto;" />`;
      insertHtmlAtCursor(imageHtml);
      updateStatsAndHTML();
    }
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
      if (editorRef.current.contains(savedRangeRef.current.commonAncestorContainer)) {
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

  // Parse pasted plain-text that may contain {{latex}} notation
  // and convert it into editor-compatible HTML with rendered equations.
  const parsePastedLatexText = (text: string): string => {
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);

    const processLine = (line: string): string => {
      let position = 0;
      let resultHtml = "";

      while (position < line.length) {
        const start = line.indexOf("{{", position);
        if (start === -1) {
          resultHtml += escapeHtml(line.slice(position));
          break;
        }

        if (start > position) {
          resultHtml += escapeHtml(line.slice(position, start));
        }

        // Find closing }} using brace-depth counting
        let end = -1;
        let braceDepth = 0;
        let p = start + 2;

        while (p < line.length) {
          const char = line[p];
          const prevChar = p > 0 ? line[p - 1] : "";
          const isEscaped = prevChar === "\\" && (p < 2 || line[p - 2] !== "\\");

          if (!isEscaped) {
            if (char === "{") {
              braceDepth++;
            } else if (char === "}") {
              if (braceDepth > 0) {
                braceDepth--;
              } else if (p + 1 < line.length && line[p + 1] === "}") {
                end = p;
                break;
              }
            }
          }
          p++;
        }

        if (end === -1) {
          resultHtml += escapeHtml(line.slice(start));
          break;
        }

        const latex = line.slice(start + 2, end).trim();
        const mathml = latexToMathML(latex);
        const escapedLatex = escapeHtml(latex);
        resultHtml += `<span class="math-eq-container" data-latex="${escapedLatex}" contenteditable="false">${mathml}</span>`;

        position = end + 2;
      }

      return resultHtml;
    };

    if (lines.length === 1) {
      const processed = processLine(lines[0]);
      return processed.startsWith("<") ? processed : `<p>${processed}</p>`;
    }

    const htmlLines: string[] = [];
    for (const line of lines) {
      const numberMatch = line.match(/^\s*([\d\u0966-\u096F]+|[\p{L}\u0900-\u097F])[.)]\s*(.+)$/u);
      if (numberMatch) {
        const numberLabel = `${numberMatch[1]}.`;
        const rest = numberMatch[2];
        const processed = processLine(rest);
        htmlLines.push(`<p>${numberLabel} ${processed || "<br>"}</p>`);
        continue;
      }

      const processed = processLine(line);
      htmlLines.push(`<p>${processed || "<br>"}</p>`);
    }

    return htmlLines.join("");
  };

  // Convert text written in LaTeX Mode into rich visual HTML with rendered MathML equations
  const parseLatexModeTextToHtml = (text: string): string => {
    if (!text) return "";

    // Auto-detect math if explicit {{...}} blocks are not present yet
    const autoDetected = text.includes("{{") ? text : autoDetectMathInText(text);

    const processContent = (input: string): string => {
      return input.replace(/\{\{([\s\S]*?)\}\}/g, (_, latex) => {
        try {
          const trimmedLatex = latex.trim();
          const mathml = latexToMathML(trimmedLatex);
          const escapedLatex = escapeHtml(trimmedLatex);
          return `<span class="math-eq-container" data-latex="${escapedLatex}" contenteditable="false">${mathml}</span>`;
        } catch {
          return `{{${latex}}}`;
        }
      });
    };

    if (/<[a-z][\s\S]*>/i.test(autoDetected)) {
      return processContent(autoDetected);
    }

    return parsePastedLatexText(autoDetected);
  };

  // Sync content typed in LaTeX mode back into the visual editor DOM and update stats
  const syncLatexToVisualEditor = (latexText: string) => {
    if (!editorRef.current) return;
    const parsedHtml = parseLatexModeTextToHtml(latexText);
    editorRef.current.innerHTML = parsedHtml;

    onContentChange(parsedHtml, latexText);

    // Compute stats
    const text = editorRef.current.innerText || "";
    const cleanText = text.trim();
    const chars = cleanText.length;
    const words = cleanText === "" ? 0 : cleanText.split(/\s+/).length;
    const readTime = Math.max(1, Math.ceil(words / 200));
    onStatsChange?.({ words, chars, readTime });
  };

  const handleLatexTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setCleanLatexHtml(val);
    syncLatexToVisualEditor(val);
  };

  // Handle paste to intercept and process equations, symbols, and formatting
  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    saveSelection();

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
    console.log("clipboardMathToLatexText result (first 500):", mathText?.slice(0, 500));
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

  // Intercept single-click on formula inside editor to edit it
  const handleEditorClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const mathContainer = target.closest(".math-eq-container") as HTMLElement | null;
    if (mathContainer) {
      e.preventDefault();
      e.stopPropagation();
      const latexVal = mathContainer.getAttribute("data-latex") || "";
      setEditingMathElement(mathContainer);
      setMathInitialLatex(latexVal);
      setIsMathModalOpen(true);
    }
  };

  // Intercept double-click on formula inside editor to edit it (keep for backward compat)
  const handleEditorDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const mathContainer = target.closest(".math-eq-container") as HTMLElement | null;
    if (mathContainer) {
      e.preventDefault();
    }
  };

  const handleSaveMath = (latex: string, mathml: string) => {
    if (editingMathElement) {
      // Edit mode: replace MathML
      editingMathElement.setAttribute("data-latex", latex);
      editingMathElement.innerHTML = mathml;
      setEditingMathElement(null);
    } else {
      // Insert mode
      restoreSelection();
      const escapedLatex = escapeHtml(latex);
      const mathHtml = `<span class="math-eq-container" data-latex="${escapedLatex}" contenteditable="false">${mathml}</span>&#x200B;`;
      insertHtmlAtCursor(mathHtml);
    }
    updateStatsAndHTML();
  };

  const handleShowLatex = () => {
    setShowLatexView((prev) => {
      const nextState = !prev;
      if (!nextState) {
        // Switching back from LaTeX view to Visual view
        syncLatexToVisualEditor(cleanLatexHtml);
      } else {
        // Switching to LaTeX view
        if (editorRef.current) {
          const content = editorRef.current.innerHTML;
          const cleanLatex = getCleanLatexHtml(content);
          setCleanLatexHtml(cleanLatex);
        }
      }
      return nextState;
    });
  };

  const toggleFullscreen = () => {
    if (!containerRef.current) return;

    if (!document.fullscreenElement) {
      containerRef.current.requestFullscreen().catch((err) => {
        alert(`Error attempting to enable full-screen mode: ${err.message} (${err.name})`);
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
      }}>
      <div style={{ flex: 1, display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
        {/* EDITOR AND TOOLBAR COLUMN */}
        {/* This column is always visible unless in 'html' only mode */}
        <div style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          height: '100%',
          minWidth: 0,
        }}>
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
            showLatexView={showLatexView}
            handleShowLatex={handleShowLatex}
            saveSelection={saveSelection}
            setIsOcrModalOpen={setIsOcrModalOpen}
            isFullscreen={isFullscreen}
            toggleFullscreen={toggleFullscreen}
          />

          {/* EDITOR AREA (SHEET LAYOUT) */}
          <div
            className="editor-content-area"
            style={{
              display: "block",
              flex: 1,
              backgroundColor: "#fff",
              overflowY: "auto",
              overflowX: "hidden",
              minHeight: 0,
            }}
          >
            {/* LaTeX View */}
            <div
              key="latex-editor-view"
              style={{
                backgroundColor: "#ffffff",
                height: "100%",
                display: showLatexView ? "block" : "none",
              }}
            >
              <textarea
                value={cleanLatexHtml}
                onChange={handleLatexTextareaChange}
                placeholder="Type or paste text and formulas directly (e.g. {{x^2 + y^2 = z^2}} or \frac{a}{b} = 2)..."
                style={{
                  margin: 0,
                  width: "100%",
                  height: "100%",
                  minHeight: "400px",
                  outline: "none",
                  border: "none",
                  resize: "none",
                  color: "#0f172a",
                  fontSize: "0.95rem",
                  fontFamily: "Consolas, Monaco, 'Courier New', monospace",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  lineHeight: "1.6",
                  padding: "1.5em",
                  boxSizing: "border-box",
                  background: "#fff",
                }}
              />
            </div>

            {/* Visual Editor View */}
            <div
              key="visual-editor-view"
              ref={editorRef}
              suppressContentEditableWarning={true}
              contentEditable
              onInput={updateStatsAndHTML}
              onSelect={checkSelectionFormats}
              onKeyUp={checkSelectionFormats}
              onMouseUp={checkSelectionFormats}
              onClick={handleEditorClick}
              onCopy={handleCopy}
              onDoubleClick={handleEditorDoubleClick}
              onKeyDown={handleEditorKeyDown}
              onPaste={handlePaste}
              style={{
                minHeight: "100%",
                border: "none",
                borderRadius: 0,
                boxShadow: "none",
                padding: "1.5em",
                outline: "none",
                fontSize: "1rem",
                color: "#1e293b",
                lineHeight: "1.65",
                cursor: "text",
                display: showLatexView ? "none" : "block",
              }}
            />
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

      {/* Image Equation Scanner Modal */}
      <EquationOcrModal
        isOpen={isOcrModalOpen}
        onClose={() => setIsOcrModalOpen(false)}
        onInsert={handleSaveMath}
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
    </div>
  );
}