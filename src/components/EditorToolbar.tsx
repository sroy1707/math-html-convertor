import React, { useEffect, useRef, useState } from "react";

interface EditorToolbarProps {
  isMobile: boolean;
  activeFormats: string[];
  execFormat: (command: string, value?: string) => void;
  handleFontChange: (e: React.ChangeEvent<HTMLSelectElement>) => void;
  handleSizeChange: (e: React.ChangeEvent<HTMLSelectElement>) => void;
  handleHeadingChange: (e: React.ChangeEvent<HTMLSelectElement>) => void;
  insertLink: () => void;
  insertImage?: () => void;
  handleOpenMathModal: () => void;
  handleOpenOcrModal?: () => void;
  handleOpenImageToLatexModal?: () => void;
  showLatexView: boolean;
  handleShowLatex: () => void;
  isFullscreen: boolean;
  toggleFullscreen: () => void;
}

const CURATED_COLORS = [
  { name: "Black", value: "#09090b" },
  { name: "Slate", value: "#52525b" },
  { name: "Red", value: "#dc2626" },
  { name: "Orange", value: "#ea580c" },
  { name: "Amber", value: "#d97706" },
  { name: "Yellow", value: "#ca8a04" },
  { name: "Green", value: "#16a34a" },
  { name: "Emerald", value: "#059669" },
  { name: "Teal", value: "#0d9488" },
  { name: "Cyan", value: "#0891b2" },
  { name: "Sky", value: "#0284c7" },
  { name: "Blue", value: "#2563eb" },
  { name: "Indigo", value: "#4f46e5" },
  { name: "Violet", value: "#7c3aed" },
  { name: "Purple", value: "#9333ea" },
  { name: "Pink", value: "#db2777" },
];

const CURATED_HIGHLIGHTS = [
  { name: "None", value: "transparent" },
  { name: "Gray", value: "#f4f4f5" },
  { name: "Red", value: "#fee2e2" },
  { name: "Orange", value: "#ffedd5" },
  { name: "Amber", value: "#fef3c7" },
  { name: "Yellow", value: "#fef9c3" },
  { name: "Green", value: "#dcfce7" },
  { name: "Emerald", value: "#d1fae5" },
  { name: "Teal", value: "#ccfbf1" },
  { name: "Cyan", value: "#ecfeff" },
  { name: "Sky", value: "#e0f2fe" },
  { name: "Blue", value: "#dbeafe" },
  { name: "Indigo", value: "#e0e7ff" },
  { name: "Violet", value: "#ede9fe" },
  { name: "Purple", value: "#f3e8ff" },
  { name: "Pink", value: "#fce7f3" },
];

export default function EditorToolbar({
  isMobile,
  activeFormats,
  execFormat,
  handleFontChange,
  handleSizeChange,
  handleHeadingChange,
  insertLink,
  insertImage,
  handleOpenMathModal,
  handleOpenOcrModal,
  handleOpenImageToLatexModal,
  showLatexView,
  handleShowLatex,
  isFullscreen,
  toggleFullscreen,
}: EditorToolbarProps) {
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [showColorPicker, setShowColorPicker] = useState(false);
  const [showHighlightPicker, setShowHighlightPicker] = useState(false);

  // Close color/highlight popovers on outside click or Escape
  useEffect(() => {
    if (!showColorPicker && !showHighlightPicker) return;
    const onPointerDown = (e: MouseEvent) => {
      if (toolbarRef.current && !toolbarRef.current.contains(e.target as Node)) {
        setShowColorPicker(false);
        setShowHighlightPicker(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowColorPicker(false);
        setShowHighlightPicker(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [showColorPicker, showHighlightPicker]);

  // Progressive roving tabindex fallback for browsers without native focusgroup
  useEffect(() => {
    const bar = toolbarRef.current;
    if (!bar) return;
    if ("focusGroup" in HTMLElement.prototype) return;

    const getItems = () =>
      Array.from(bar.querySelectorAll<HTMLElement>("button:not([disabled]), select:not([disabled])"));

    const items = getItems();
    items.forEach((el, i) => {
      el.tabIndex = i === 0 ? 0 : -1;
    });

    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as HTMLElement;
      const list = getItems();
      if (list.includes(target)) {
        list.forEach((el) => {
          el.tabIndex = el === target ? 0 : -1;
        });
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const list = getItems();
      const idx = list.indexOf(document.activeElement as HTMLElement);
      if (idx === -1) return;
      const rtl = getComputedStyle(bar).direction === "rtl";
      let nextIdx: number | null = null;
      if (e.key === "ArrowRight") nextIdx = (idx + (rtl ? -1 : 1) + list.length) % list.length;
      else if (e.key === "ArrowLeft") nextIdx = (idx + (rtl ? 1 : -1) + list.length) % list.length;
      else if (e.key === "Home") nextIdx = 0;
      else if (e.key === "End") nextIdx = list.length - 1;
      if (nextIdx !== null) {
        e.preventDefault();
        list[nextIdx]?.focus();
      }
    };

    bar.addEventListener("focusin", onFocusIn);
    bar.addEventListener("keydown", onKeyDown);
    return () => {
      bar.removeEventListener("focusin", onFocusIn);
      bar.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label="Formatting"
      className="editor-toolbar"
      {...({ focusgroup: "toolbar wrap" } as React.HTMLAttributes<HTMLDivElement>)}
    >
      {/* Typography */}
      <div role="group" aria-label="Typography" className="tb-group">
        <select
          onChange={handleFontChange}
          defaultValue="sans-serif"
          aria-label="Font family"
          className="tb-select"
          style={{ maxWidth: isMobile ? 96 : 124 }}
        >
          <option value="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif">Sans-serif</option>
          <option value="Georgia, serif">Serif</option>
          <option value="'Times New Roman', Times, serif">Times</option>
          <option value="ui-monospace, Menlo, Consolas, monospace">Monospace</option>
        </select>

        <select
          onChange={handleSizeChange}
          defaultValue="3"
          aria-label="Font size"
          className="tb-select"
        >
          <option value="1">Small</option>
          <option value="3">Normal</option>
          <option value="5">Large</option>
          <option value="7">Huge</option>
        </select>

        <select
          onChange={handleHeadingChange}
          defaultValue="p"
          aria-label="Block style"
          className="tb-select"
        >
          <option value="p">Paragraph</option>
          <option value="h1">Heading 1</option>
          <option value="h2">Heading 2</option>
          <option value="h3">Heading 3</option>
          <option value="h4">Heading 4</option>
        </select>
      </div>

      <span role="separator" aria-orientation="vertical" className="tb-sep" />

      {/* Text Style */}
      <div role="group" aria-label="Text style" className="tb-group">
        <button
          type="button"
          className="tb-btn"
          aria-label="Bold"
          title="Bold"
          aria-pressed={activeFormats.includes("bold")}
          onMouseDown={(e) => { e.preventDefault(); execFormat("bold"); }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8" />
          </svg>
        </button>

        <button
          type="button"
          className="tb-btn"
          aria-label="Italic"
          title="Italic"
          aria-pressed={activeFormats.includes("italic")}
          onMouseDown={(e) => { e.preventDefault(); execFormat("italic"); }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="19" y1="4" x2="10" y2="4" />
            <line x1="14" y1="20" x2="5" y2="20" />
            <line x1="15" y1="4" x2="9" y2="20" />
          </svg>
        </button>

        <button
          type="button"
          className="tb-btn"
          aria-label="Underline"
          title="Underline"
          aria-pressed={activeFormats.includes("underline")}
          onMouseDown={(e) => { e.preventDefault(); execFormat("underline"); }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 4v6a6 6 0 0 0 12 0V4" />
            <line x1="4" y1="20" x2="20" y2="20" />
          </svg>
        </button>

        <button
          type="button"
          className="tb-btn"
          aria-label="Strikethrough"
          title="Strikethrough"
          aria-pressed={activeFormats.includes("strike")}
          onMouseDown={(e) => { e.preventDefault(); execFormat("strikeThrough"); }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M16 4H9a3 3 0 0 0-2.83 4" />
            <path d="M14 12a4 4 0 0 1 0 8H6" />
            <line x1="4" y1="12" x2="20" y2="12" />
          </svg>
        </button>

        <button
          type="button"
          className="tb-btn"
          aria-label="Superscript"
          title="Superscript"
          aria-pressed={activeFormats.includes("superscript")}
          onMouseDown={(e) => { e.preventDefault(); execFormat("superscript"); }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m4 19 8-8" />
            <path d="m12 19-8-8" />
            <path d="M20 12h-4c0-1.5.442-2 1.5-2.5S20 8.334 20 7.002c0-.472-.17-.93-.484-1.29a2.105 2.105 0 0 0-2.617-.436c-.42.239-.738.614-.899 1.06" />
          </svg>
        </button>

        <button
          type="button"
          className="tb-btn"
          aria-label="Subscript"
          title="Subscript"
          aria-pressed={activeFormats.includes("subscript")}
          onMouseDown={(e) => { e.preventDefault(); execFormat("subscript"); }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m4 5 8 8" />
            <path d="m12 5-8 8" />
            <path d="M20 19h-4c0-1.5.44-2 1.5-2.5S20 15.33 20 14c0-.47-.17-.93-.48-1.29a2.11 2.11 0 0 0-2.62-.44c-.42.24-.74.62-.9 1.07" />
          </svg>
        </button>
      </div>

      <span role="separator" aria-orientation="vertical" className="tb-sep" />

      {/* Color */}
      <div role="group" aria-label="Color" className="tb-group">
        <div style={{ position: "relative" }}>
          <button
            type="button"
            className="tb-btn"
            aria-label="Text color"
            title="Text color"
            aria-expanded={showColorPicker}
            onClick={() => {
              setShowColorPicker((v) => !v);
              setShowHighlightPicker(false);
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m6 16 6-12 6 12" />
              <path d="M8 12h8" />
              <line x1="4" y1="20" x2="20" y2="20" stroke="#dc2626" strokeWidth="2.5" />
            </svg>
          </button>

          {showColorPicker && (
            <div className="tb-popover" role="group" aria-label="Text color swatches">
              {CURATED_COLORS.map((color) => (
                <button
                  key={color.value}
                  type="button"
                  className="tb-swatch"
                  style={{ backgroundColor: color.value }}
                  title={color.name}
                  aria-label={color.name}
                  onClick={() => {
                    execFormat("foreColor", color.value);
                    setShowColorPicker(false);
                  }}
                />
              ))}
            </div>
          )}
        </div>

        <div style={{ position: "relative" }}>
          <button
            type="button"
            className="tb-btn"
            aria-label="Highlight color"
            title="Highlight color"
            aria-expanded={showHighlightPicker}
            onClick={() => {
              setShowHighlightPicker((v) => !v);
              setShowColorPicker(false);
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m9 11-6 6v3h9l3-3" />
              <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
            </svg>
          </button>

          {showHighlightPicker && (
            <div className="tb-popover" role="group" aria-label="Highlight color swatches">
              {CURATED_HIGHLIGHTS.map((color) => (
                <button
                  key={color.value}
                  type="button"
                  className="tb-swatch"
                  style={{
                    backgroundColor: color.value === "transparent" ? "#ffffff" : color.value,
                    border: color.value === "transparent" ? "1px dashed #dc2626" : "1px solid rgb(0 0 0 / 0.1)",
                    color: "#dc2626",
                    fontSize: "0.75rem",
                    fontWeight: 700,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                  title={color.name}
                  aria-label={color.name}
                  onClick={() => {
                    try {
                      execFormat("hiliteColor", color.value);
                    } catch {
                      execFormat("backColor", color.value);
                    }
                    setShowHighlightPicker(false);
                  }}
                >
                  {color.value === "transparent" ? "×" : null}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <span role="separator" aria-orientation="vertical" className="tb-sep" />

      {/* Alignment */}
      <div role="group" aria-label="Alignment" className="tb-group">
        <button
          type="button"
          className="tb-btn"
          aria-label="Align left"
          title="Align left"
          aria-pressed={activeFormats.includes("left")}
          onMouseDown={(e) => { e.preventDefault(); execFormat("justifyLeft"); }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="21" y1="6" x2="3" y2="6" />
            <line x1="15" y1="12" x2="3" y2="12" />
            <line x1="17" y1="18" x2="3" y2="18" />
          </svg>
        </button>

        <button
          type="button"
          className="tb-btn"
          aria-label="Align center"
          title="Align center"
          aria-pressed={activeFormats.includes("center")}
          onMouseDown={(e) => { e.preventDefault(); execFormat("justifyCenter"); }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="21" y1="6" x2="3" y2="6" />
            <line x1="17" y1="12" x2="7" y2="12" />
            <line x1="19" y1="18" x2="5" y2="18" />
          </svg>
        </button>

        <button
          type="button"
          className="tb-btn"
          aria-label="Align right"
          title="Align right"
          aria-pressed={activeFormats.includes("right")}
          onMouseDown={(e) => { e.preventDefault(); execFormat("justifyRight"); }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="21" y1="6" x2="3" y2="6" />
            <line x1="21" y1="12" x2="9" y2="12" />
            <line x1="21" y1="18" x2="7" y2="18" />
          </svg>
        </button>
      </div>

      <span role="separator" aria-orientation="vertical" className="tb-sep" />

      {/* Lists & Blocks */}
      <div role="group" aria-label="Lists and blocks" className="tb-group">
        <button
          type="button"
          className="tb-btn"
          aria-label="Bulleted list"
          title="Bulleted list"
          aria-pressed={activeFormats.includes("ul")}
          onMouseDown={(e) => { e.preventDefault(); execFormat("insertUnorderedList"); }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="8" y1="6" x2="21" y2="6" />
            <line x1="8" y1="12" x2="21" y2="12" />
            <line x1="8" y1="18" x2="21" y2="18" />
            <circle cx="4" cy="6" r="1" fill="currentColor" />
            <circle cx="4" cy="12" r="1" fill="currentColor" />
            <circle cx="4" cy="18" r="1" fill="currentColor" />
          </svg>
        </button>

        <button
          type="button"
          className="tb-btn"
          aria-label="Numbered list"
          title="Numbered list"
          aria-pressed={activeFormats.includes("ol")}
          onMouseDown={(e) => { e.preventDefault(); execFormat("insertOrderedList"); }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="10" y1="6" x2="21" y2="6" />
            <line x1="10" y1="12" x2="21" y2="12" />
            <line x1="10" y1="18" x2="21" y2="18" />
            <path d="M4 6h1v4" />
            <path d="M4 10h2" />
            <path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1" />
          </svg>
        </button>

        <button
          type="button"
          className="tb-btn"
          aria-label="Decrease indent"
          title="Decrease indent"
          onMouseDown={(e) => { e.preventDefault(); execFormat("outdent"); }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="7 8 3 12 7 16" />
            <line x1="21" y1="12" x2="11" y2="12" />
            <line x1="21" y1="6" x2="11" y2="6" />
            <line x1="21" y1="18" x2="11" y2="18" />
          </svg>
        </button>

        <button
          type="button"
          className="tb-btn"
          aria-label="Increase indent"
          title="Increase indent"
          onMouseDown={(e) => { e.preventDefault(); execFormat("indent"); }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="3 8 7 12 3 16" />
            <line x1="21" y1="12" x2="11" y2="12" />
            <line x1="21" y1="6" x2="11" y2="6" />
            <line x1="21" y1="18" x2="11" y2="18" />
          </svg>
        </button>

        <button
          type="button"
          className="tb-btn"
          aria-label="Quote"
          title="Blockquote"
          onMouseDown={(e) => { e.preventDefault(); execFormat("formatBlock", "<blockquote>"); }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z" />
            <path d="M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z" />
          </svg>
        </button>

        <button
          type="button"
          className="tb-btn"
          aria-label="Code block"
          title="Code block"
          onMouseDown={(e) => { e.preventDefault(); execFormat("formatBlock", "<pre>"); }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="16 18 22 12 16 6" />
            <polyline points="8 6 2 12 8 18" />
          </svg>
        </button>
      </div>

      <span role="separator" aria-orientation="vertical" className="tb-sep" />

      {/* Insert */}
      <div role="group" aria-label="Insert" className="tb-group">
        <button
          type="button"
          className="tb-btn"
          aria-label="Insert link"
          title="Insert link"
          onMouseDown={(e) => { e.preventDefault(); insertLink(); }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
            <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
          </svg>
        </button>

        {insertImage && (
          <button
            type="button"
            className="tb-btn"
            aria-label="Insert image"
            title="Insert image"
            onMouseDown={(e) => { e.preventDefault(); insertImage(); }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="3" width="18" height="18" rx="2" />
              <circle cx="9" cy="9" r="2" />
              <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
            </svg>
          </button>
        )}

        <button
          type="button"
          className="tb-btn tb-btn-labeled"
          onClick={handleOpenMathModal}
          title="Insert LaTeX equation"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M18 4H6l7 8-7 8h12" />
          </svg>
          Equation
        </button>

        {handleOpenImageToLatexModal && (
          <button
            type="button"
            className="tb-btn tb-btn-labeled"
            onClick={handleOpenImageToLatexModal}
            title="Convert image to LaTeX"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="3" width="18" height="18" rx="2" />
              <circle cx="9" cy="9" r="2" />
              <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
            </svg>
            Image to LaTeX
          </button>
        )}

        {handleOpenOcrModal && (
          <button
            type="button"
            className="tb-btn tb-btn-labeled"
            onClick={handleOpenOcrModal}
            title="Scan document to LaTeX"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 7V5a2 2 0 0 1 2-2h2" />
              <path d="M17 3h2a2 2 0 0 1 2 2v2" />
              <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
              <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
              <line x1="7" y1="12" x2="17" y2="12" />
            </svg>
            Scan
          </button>
        )}
      </div>

      {/* Right-aligned View Controls */}
      <div role="group" aria-label="View" className="tb-group" style={{ marginLeft: "auto" }}>
        <div className="tb-segmented" role="group" aria-label="Editor mode">
          <button
            type="button"
            className="tb-btn"
            aria-pressed={!showLatexView}
            onClick={() => {
              if (showLatexView) handleShowLatex();
            }}
          >
            Visual
          </button>
          <button
            type="button"
            className="tb-btn"
            aria-pressed={showLatexView}
            onClick={() => {
              if (!showLatexView) handleShowLatex();
            }}
          >
            Code
          </button>
        </div>

        <button
          type="button"
          className="tb-btn"
          aria-label="Clear formatting"
          title="Clear formatting"
          onMouseDown={(e) => { e.preventDefault(); execFormat("removeFormat"); }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" />
            <path d="M22 21H7" />
            <path d="m5 11 9 9" />
          </svg>
        </button>

        <button
          type="button"
          className="tb-btn"
          aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
          title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
          aria-pressed={isFullscreen}
          onMouseDown={(e) => { e.preventDefault(); toggleFullscreen(); }}
        >
          {isFullscreen ? (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M8 3v3a2 2 0 0 1-2 2H3" />
              <path d="M21 8h-3a2 2 0 0 1-2-2V3" />
              <path d="M3 16h3a2 2 0 0 1 2 2v3" />
              <path d="M16 21v-3a2 2 0 0 1 2-2h3" />
            </svg>
          ) : (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M15 3h6v6" />
              <path d="M9 21H3v-6" />
              <path d="M21 3l-7 7" />
              <path d="M3 21l7-7" />
            </svg>
          )}
        </button>
      </div>
    </div>
  );
}
