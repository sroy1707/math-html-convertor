"use client";

import React, { useState, useRef, useEffect, useCallback, useMemo } from "react";
import katex from "katex";
import { safeRenderKatexToString, latexToMathML } from "@/lib/latexSanitizer";

interface ImageToLatexModalProps {
  isOpen: boolean;
  onClose: () => void;
  onInsertIntoEditor?: (latex: string) => void;
}

const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
const ALLOWED_TYPES = ["image/png", "image/jpeg", "image/jpg", "image/webp"];

// Sample equations for instant one-click testing
const SAMPLE_PRESETS = [
  {
    name: "Quadratic Formula",
    file: "samples/quadratic.png",
    latex: "x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}",
  },
  {
    name: "Matrix Equation",
    file: "samples/matrix.png",
    latex: "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}",
  },
  {
    name: "Gaussian Integral",
    file: "samples/integral.png",
    latex: "\\int_{0}^{\\infty} e^{-x^2} \\, dx = \\frac{\\sqrt{\\pi}}{2}",
  },
];

function renderFormulaOrMixedText(text: string): { html: string; error?: string } {
  if (!text || !text.trim()) return { html: "" };
  const hasDelim = /\$\$[\s\S]*?\$\$|\$[^$]+\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)/.test(text);

  if (!hasDelim) {
    try {
      const html = katex.renderToString(text, { displayMode: true, throwOnError: true });
      return { html };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      const fallback = safeRenderKatexToString(text, { displayMode: true });
      return { html: fallback.html, error: msg };
    }
  }

  let parseError: string | undefined = undefined;
  const html = text.replace(
    /\$\$([\s\S]*?)\$\$|\$([^$]+)\$|\\\[([\s\S]*?)\\\]|\\\(([\s\S]*?)\\\)/g,
    (match, d1, d2, d3, d4) => {
      const isDisplay = Boolean(d1 || d3);
      const inner = (d1 || d2 || d3 || d4).trim();
      try {
        return katex.renderToString(inner, { displayMode: isDisplay, throwOnError: true });
      } catch (err: unknown) {
        if (!parseError) parseError = err instanceof Error ? err.message : String(err);
        return `<span class="katex-error" style="color:#f87171; text-decoration: underline wavy;">${inner}</span>`;
      }
    }
  );

  return { html, error: parseError };
}

export default function ImageToLatexModal({
  isOpen,
  onClose,
  onInsertIntoEditor,
}: ImageToLatexModalProps) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [latex, setLatex] = useState<string>("");
  const [confidence, setConfidence] = useState<number | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [provider, setProvider] = useState<"local" | "vlm">("local");
  const [vlmModel, setVlmModel] = useState<string>("gemini-flash-latest");
  const [vlmApiKey, setVlmApiKey] = useState<string>("");
  const [showKeyInput, setShowKeyInput] = useState<boolean>(false);
  const [activeProviderName, setActiveProviderName] = useState<string>("");

  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState<boolean>(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showExportMenu, setShowExportMenu] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const previewUrlRef = useRef<string | null>(null);

  useEffect(() => {
    previewUrlRef.current = imagePreviewUrl;
  }, [imagePreviewUrl]);

  // Load preferences from localStorage on mount
  useEffect(() => {
    if (typeof window !== "undefined") {
      const savedKey = localStorage.getItem("equawrite_vlm_key");
      if (savedKey) setVlmApiKey(savedKey);
      const savedProv = localStorage.getItem("equawrite_ocr_provider");
      if (savedProv === "vlm" || savedProv === "local") setProvider(savedProv);
      const savedModel = localStorage.getItem("equawrite_vlm_model");
      if (savedModel && savedModel !== "gemini-1.5-flash") setVlmModel(savedModel);
    }
  }, []);

  // Cleanup object URLs on close
  useEffect(() => {
    if (!isOpen) {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
      setSelectedFile(null);
      setImagePreviewUrl(null);
      setLatex("");
      setConfidence(null);
      setWarnings([]);
      setErrorMessage(null);
      setIsLoading(false);
      setShowExportMenu(false);
    }
  }, [isOpen]);

  // KaTeX live rendering calculation
  const { html: renderedKatexHtml, error: katexSyntaxError } = useMemo(() => {
    return renderFormulaOrMixedText(latex);
  }, [latex]);

  // Conversion core execution
  const executeConversion = useCallback(
    async (fileToConvert?: File | null) => {
      const targetFile = fileToConvert || selectedFile;
      if (!targetFile) {
        setErrorMessage("Please select or drop an image first.");
        return;
      }

      setIsLoading(true);
      setErrorMessage(null);
      setWarnings([]);

      try {
        const formData = new FormData();
        formData.append("file", targetFile);
        formData.append("provider", provider);
        formData.append("model", vlmModel);
        if (vlmApiKey) {
          formData.append("api_key", vlmApiKey);
        }

        const res = await fetch("/api/ocr/latex", {
          method: "POST",
          body: formData,
        });

        const data = await res.json();

        if (!res.ok) {
          throw new Error(data.error || data.detail || `Server error (${res.status})`);
        }

        setLatex(data.latex || "");
        setConfidence(typeof data.confidence === "number" ? data.confidence : 0.95);
        setWarnings(Array.isArray(data.warnings) ? data.warnings : []);
        if (data.provider) setActiveProviderName(data.provider);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMessage(msg);
      } finally {
        setIsLoading(false);
      }
    },
    [selectedFile, provider, vlmModel, vlmApiKey]
  );

  // File loading handler
  const handleLoadFile = useCallback(
    (file: File, autoConvert = false) => {
      if (!ALLOWED_TYPES.includes(file.type.toLowerCase())) {
        const ext = file.name.split(".").pop()?.toLowerCase();
        if (!["png", "jpg", "jpeg", "webp"].includes(ext || "")) {
          setErrorMessage("Invalid file format. Please provide a PNG, JPG, or WebP image.");
          return;
        }
      }

      if (file.size > MAX_FILE_SIZE_BYTES) {
        setErrorMessage(`File exceeds 10 MB limit (${(file.size / (1024 * 1024)).toFixed(1)} MB).`);
        return;
      }

      if (file.size === 0) {
        setErrorMessage("File is empty (0 bytes).");
        return;
      }

      setErrorMessage(null);
      setSelectedFile(file);
      if (imagePreviewUrl) URL.revokeObjectURL(imagePreviewUrl);
      const url = URL.createObjectURL(file);
      setImagePreviewUrl(url);

      if (autoConvert) {
        executeConversion(file);
      }
    },
    [imagePreviewUrl, executeConversion]
  );

  // Clipboard paste listener
  useEffect(() => {
    if (!isOpen) return;

    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            handleLoadFile(file, false);
            return;
          }
        }
      }
    };

    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [isOpen, handleLoadFile]);

  // Keyboard shortcut Ctrl/Cmd+Enter to trigger conversion
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        if (selectedFile && !isLoading) {
          executeConversion();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, selectedFile, isLoading, executeConversion]);

  // Drag and Drop handlers
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(true);
  };
  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
  };
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    const files = e.dataTransfer.files;
    if (files && files.length > 0) {
      handleLoadFile(files[0], false);
    }
  };

  const handleSwitchProvider = (newProvider: "local" | "vlm") => {
    setProvider(newProvider);
    if (typeof window !== "undefined") {
      localStorage.setItem("equawrite_ocr_provider", newProvider);
    }
  };

  const handleApiKeyChange = (val: string) => {
    setVlmApiKey(val);
    if (typeof window !== "undefined") {
      localStorage.setItem("equawrite_vlm_key", val);
    }
  };

  const handleModelChange = (val: string) => {
    setVlmModel(val);
    if (typeof window !== "undefined") {
      localStorage.setItem("equawrite_vlm_model", val);
    }
  };

  const handleCopy = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const handleInsert = () => {
    if (!latex.trim() || !onInsertIntoEditor) return;
    onInsertIntoEditor(latex);
    onClose();
  };

  // Export handlers
  const handleExportTex = () => {
    if (!latex.trim()) return;
    const texDocument = `\\documentclass{article}
\\usepackage{amsmath}
\\usepackage{amssymb}
\\usepackage{bm}

\\begin{document}

\\[
${latex}
\\]

\\end{document}
`;
    const blob = new Blob([texDocument], { type: "text/x-tex;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `math_${Date.now()}.tex`;
    a.click();
    URL.revokeObjectURL(url);
    setShowExportMenu(false);
  };

  const handleExportHtml = () => {
    if (!latex.trim()) return;
    const escapedLatex = latex
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
    const htmlDoc = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Rendered Formula</title>
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.8/dist/katex.min.css">
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #f8fafc; padding: 2rem; display: flex; justify-content: center; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 2rem; max-width: 800px; width: 100%; box-shadow: 0 10px 30px rgba(0,0,0,0.5); }
    .math { font-size: 1.5rem; text-align: center; margin: 2rem 0; overflow-x: auto; }
    pre { background: #090d16; padding: 1rem; border-radius: 8px; color: #38bdf8; overflow-x: auto; font-size: 0.95rem; }
  </style>
</head>
<body>
  <div class="card">
    <h2 style="margin-top:0; color:#38bdf8;">Rendered Mathematics</h2>
    <div class="math">${renderedKatexHtml}</div>
    <h3>LaTeX Code</h3>
    <pre><code>${escapedLatex}</code></pre>
  </div>
</body>
</html>`;
    const blob = new Blob([htmlDoc], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `math_${Date.now()}.html`;
    a.click();
    URL.revokeObjectURL(url);
    setShowExportMenu(false);
  };

  // Helper insertion tools into textarea
  const insertSyntax = (prefix: string, suffix: string = "") => {
    const el = textareaRef.current;
    if (!el) {
      setLatex((prev) => `${prefix}${prev}${suffix}`);
      return;
    }
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const val = el.value;
    const selected = val.substring(start, end);
    const replacement = `${prefix}${selected}${suffix}`;
    const nextVal = val.substring(0, start) + replacement + val.substring(end);
    setLatex(nextVal);
    setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + prefix.length, start + prefix.length + selected.length);
    }, 0);
  };

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="image-to-latex-title"
      style={{
        position: "fixed",
        inset: 0,
        backgroundColor: "rgba(24, 24, 27, 0.45)",
        backdropFilter: "blur(3px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 9999,
        padding: "16px",
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          backgroundColor: "#ffffff",
          color: "#18181b",
          borderRadius: "12px",
          border: "1px solid #e4e4e7",
          width: "100%",
          maxWidth: "1060px",
          maxHeight: "92vh",
          display: "flex",
          flexDirection: "column",
          boxShadow: "0 20px 40px -12px rgba(0, 0, 0, 0.16)",
          overflow: "hidden",
        }}
      >
        {/* Header Bar */}
        <div
          style={{
            padding: "14px 20px",
            borderBottom: "1px solid #e4e4e7",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            backgroundColor: "#fafafa",
            gap: "12px",
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <div
              style={{
                width: "32px",
                height: "32px",
                borderRadius: "8px",
                backgroundColor: "#f4f4f5",
                border: "1px solid #e4e4e7",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "#18181b",
                flexShrink: 0,
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 7V4h3" />
                <path d="M20 7V4h-3" />
                <path d="M4 17v3h3" />
                <path d="M20 17v3h-3" />
                <path d="M9 12h6" />
                <path d="M12 9v6" />
              </svg>
            </div>
            <div>
              <h2 id="image-to-latex-title" style={{ fontSize: "0.95rem", fontWeight: 600, margin: 0, color: "#18181b" }}>
                Image to LaTeX
              </h2>
              <p style={{ fontSize: "0.75rem", margin: 0, color: "#71717a" }}>
                Convert printed formulas, handwritten math &amp; screenshots into LaTeX
              </p>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            {/* Provider Toggle */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                backgroundColor: "#f4f4f5",
                borderRadius: "8px",
                padding: "3px",
                border: "1px solid #e4e4e7",
                fontSize: "0.75rem",
              }}
            >
              <button
                type="button"
                onClick={() => handleSwitchProvider("local")}
                style={{
                  padding: "5px 11px",
                  borderRadius: "6px",
                  border: "none",
                  cursor: "pointer",
                  fontWeight: provider === "local" ? 600 : 500,
                  backgroundColor: provider === "local" ? "#ffffff" : "transparent",
                  color: provider === "local" ? "#18181b" : "#71717a",
                  boxShadow: provider === "local" ? "0 1px 2px rgba(0, 0, 0, 0.06)" : "none",
                  transition: "all 0.15s ease",
                }}
              >
                Local AI (Texify - Free)
              </button>
              <button
                type="button"
                onClick={() => handleSwitchProvider("vlm")}
                style={{
                  padding: "5px 11px",
                  borderRadius: "6px",
                  border: "none",
                  cursor: "pointer",
                  fontWeight: provider === "vlm" ? 600 : 500,
                  backgroundColor: provider === "vlm" ? "#ffffff" : "transparent",
                  color: provider === "vlm" ? "#18181b" : "#71717a",
                  boxShadow: provider === "vlm" ? "0 1px 2px rgba(0, 0, 0, 0.06)" : "none",
                  transition: "all 0.15s ease",
                }}
              >
                AI Vision Model
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close modal"
              style={{
                background: "transparent",
                border: "1px solid transparent",
                color: "#71717a",
                cursor: "pointer",
                padding: "6px",
                borderRadius: "6px",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </div>

        {/* Vision Model Config Sub-Bar */}
        {provider === "vlm" && (
          <div
            style={{
              padding: "8px 20px",
              backgroundColor: "#f4f4f5",
              borderBottom: "1px solid #e4e4e7",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              fontSize: "0.75rem",
              color: "#52525b",
              flexWrap: "wrap",
              gap: "10px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              <label htmlFor="vlm-model-select" style={{ fontWeight: 600, color: "#18181b" }}>
                Model
              </label>
              <select
                id="vlm-model-select"
                value={vlmModel}
                onChange={(e) => handleModelChange(e.target.value)}
                style={{
                  backgroundColor: "#ffffff",
                  color: "#18181b",
                  border: "1px solid #d4d4d8",
                  borderRadius: "6px",
                  padding: "4px 8px",
                  fontSize: "0.75rem",
                  outline: "none",
                }}
              >
                <option value="gemini-flash-latest">Google Gemini Flash (Free Tier &amp; Fast)</option>
                <option value="gemini-2.5-flash">Google Gemini 2.5 Flash</option>
                <option value="gpt-4o-mini">OpenAI GPT-4o-mini</option>
                <option value="gpt-4o">OpenAI GPT-4o (High Accuracy)</option>
              </select>

              <span style={{ color: "#d4d4d8" }}>|</span>

              <label htmlFor="vlm-api-key" style={{ fontWeight: 600, color: "#18181b" }}>
                API Key
              </label>
              <input
                id="vlm-api-key"
                type={showKeyInput ? "text" : "password"}
                placeholder="Paste Gemini/OpenAI key (or use .env.local)"
                value={vlmApiKey}
                onChange={(e) => handleApiKeyChange(e.target.value)}
                style={{
                  backgroundColor: "#ffffff",
                  border: "1px solid #d4d4d8",
                  borderRadius: "6px",
                  padding: "4px 8px",
                  color: "#18181b",
                  fontSize: "0.75rem",
                  width: "250px",
                  outline: "none",
                }}
              />
              <button
                type="button"
                onClick={() => setShowKeyInput(!showKeyInput)}
                style={{
                  background: "transparent",
                  border: "none",
                  color: "#2563eb",
                  cursor: "pointer",
                  fontSize: "0.75rem",
                  fontWeight: 500,
                }}
              >
                {showKeyInput ? "Hide" : "Show"}
              </button>
            </div>

            <div style={{ fontSize: "0.72rem", color: "#71717a" }}>
              Leave blank to fall back to local model if no key is configured.
            </div>
          </div>
        )}

        {/* Modal Workspace Body */}
        <div
          style={{
            padding: "18px 20px",
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: "14px",
            flex: 1,
            backgroundColor: "#ffffff",
          }}
        >
          {/* Error Message Alert */}
          {errorMessage && (
            <div
              role="alert"
              style={{
                backgroundColor: "#fef2f2",
                border: "1px solid #fecaca",
                color: "#dc2626",
                padding: "10px 14px",
                borderRadius: "8px",
                fontSize: "0.82rem",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "10px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                  <circle cx="12" cy="12" r="10" />
                  <line x1="12" y1="8" x2="12" y2="12" />
                  <line x1="12" y1="16" x2="12.01" y2="16" />
                </svg>
                <span>{errorMessage}</span>
              </div>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={() => setErrorMessage(null)}
                style={{
                  backgroundColor: "transparent",
                  color: "#dc2626",
                  border: "none",
                  cursor: "pointer",
                  padding: "2px",
                  display: "flex",
                }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>
          )}

          {/* Warnings & Notices */}
          {warnings.length > 0 && (
            <div
              style={{
                backgroundColor: "#fffbeb",
                border: "1px solid #fde68a",
                color: "#b45309",
                padding: "8px 12px",
                borderRadius: "8px",
                fontSize: "0.78rem",
                display: "flex",
                flexDirection: "column",
                gap: "4px",
              }}
            >
              {warnings.map((w, idx) => (
                <div key={idx} style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                    <circle cx="12" cy="12" r="10" />
                    <line x1="12" y1="16" x2="12" y2="12" />
                    <line x1="12" y1="8" x2="12.01" y2="8" />
                  </svg>
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {/* Empty Upload State */}
          {!imagePreviewUrl ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
              <div
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                onClick={() => fileInputRef.current?.click()}
                style={{
                  border: isDragOver ? "1.5px dashed #2563eb" : "1.5px dashed #d4d4d8",
                  backgroundColor: isDragOver ? "#eff6ff" : "#fafafa",
                  borderRadius: "10px",
                  padding: "44px 24px",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                  transition: "all 0.15s ease",
                  minHeight: "230px",
                  textAlign: "center",
                }}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/jpg,image/webp"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    if (e.target.files && e.target.files[0]) {
                      handleLoadFile(e.target.files[0], false);
                    }
                  }}
                />
                <div
                  style={{
                    width: "48px",
                    height: "48px",
                    borderRadius: "10px",
                    backgroundColor: "#ffffff",
                    border: "1px solid #e4e4e7",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    color: "#52525b",
                    marginBottom: "14px",
                  }}
                >
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                    <circle cx="8.5" cy="8.5" r="1.5" />
                    <polyline points="21 15 16 10 5 21" />
                  </svg>
                </div>
                <div style={{ fontSize: "0.95rem", fontWeight: 600, color: "#18181b", marginBottom: "4px" }}>
                  Drop an equation image here, or click to browse
                </div>
                <div style={{ fontSize: "0.82rem", color: "#52525b", marginBottom: "10px" }}>
                  You can also paste a screenshot directly with <kbd style={{ backgroundColor: "#ffffff", border: "1px solid #e4e4e7", borderRadius: "4px", padding: "1px 5px", fontSize: "0.75rem", fontFamily: "inherit" }}>Ctrl+V</kbd>
                </div>
                <div style={{ fontSize: "0.74rem", color: "#71717a" }}>
                  PNG, JPG, WebP up to 10 MB · Printed equations, handwritten math, matrices &amp; systems
                </div>
              </div>

              {/* Instant Test Presets */}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "8px",
                  fontSize: "0.78rem",
                  color: "#52525b",
                  padding: "10px 14px",
                  backgroundColor: "#fafafa",
                  borderRadius: "8px",
                  border: "1px solid #e4e4e7",
                }}
              >
                <span style={{ fontWeight: 600, color: "#18181b", marginRight: "4px" }}>Quick samples:</span>
                {SAMPLE_PRESETS.map((p, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={async () => {
                      try {
                        const res = await fetch(`/${p.file}`);
                        if (!res.ok) {
                          throw new Error(`Sample not found (${res.status})`);
                        }
                        const blob = await res.blob();
                        const file = new File([blob], `${p.name.toLowerCase().replace(/\s+/g, "_")}.png`, {
                          type: "image/png",
                        });
                        handleLoadFile(file, true);
                      } catch {
                        setErrorMessage(`Could not load sample image '${p.name}'. Please upload your own image.`);
                      }
                    }}
                    style={{
                      backgroundColor: "#ffffff",
                      color: "#18181b",
                      border: "1px solid #e4e4e7",
                      padding: "4px 10px",
                      borderRadius: "6px",
                      fontSize: "0.75rem",
                      fontWeight: 500,
                      cursor: "pointer",
                      transition: "all 0.15s ease",
                    }}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            /* Active Workspace: Image Preview | Code Editor & KaTeX Preview */
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1.15fr",
                gap: "16px",
                minHeight: "420px",
                flex: 1,
              }}
            >
              {/* Left Column: Image Preview + Convert Trigger */}
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  backgroundColor: "#ffffff",
                  borderRadius: "10px",
                  border: "1px solid #e4e4e7",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    padding: "9px 14px",
                    borderBottom: "1px solid #e4e4e7",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    fontSize: "0.78rem",
                    color: "#52525b",
                    backgroundColor: "#fafafa",
                  }}
                >
                  <span style={{ fontWeight: 600, color: "#18181b" }}>Input Image</span>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      style={{
                        background: "transparent",
                        border: "none",
                        color: "#2563eb",
                        cursor: "pointer",
                        fontSize: "0.75rem",
                        fontWeight: 500,
                      }}
                    >
                      Change Image
                    </button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/jpg,image/webp"
                      style={{ display: "none" }}
                      onChange={(e) => {
                        if (e.target.files && e.target.files[0]) {
                          handleLoadFile(e.target.files[0], false);
                        }
                      }}
                    />
                    <span style={{ color: "#d4d4d8" }}>|</span>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedFile(null);
                        setImagePreviewUrl(null);
                        setLatex("");
                      }}
                      style={{
                        background: "transparent",
                        border: "none",
                        color: "#dc2626",
                        cursor: "pointer",
                        fontSize: "0.75rem",
                        fontWeight: 500,
                      }}
                    >
                      Clear
                    </button>
                  </div>
                </div>

                {/* Image Display Container */}
                <div
                  style={{
                    flex: 1,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    padding: "16px",
                    backgroundColor: "#f4f4f5",
                    position: "relative",
                    overflow: "hidden",
                    minHeight: "280px",
                  }}
                >
                  {isLoading && (
                    <div
                      style={{
                        position: "absolute",
                        inset: 0,
                        backgroundColor: "rgba(255, 255, 255, 0.85)",
                        backdropFilter: "blur(2px)",
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: "12px",
                        zIndex: 10,
                      }}
                    >
                      <div
                        style={{
                          width: "32px",
                          height: "32px",
                          border: "2.5px solid #e4e4e7",
                          borderTopColor: "#18181b",
                          borderRadius: "50%",
                          animation: "spin 0.8s linear infinite",
                        }}
                      />
                      <span style={{ fontSize: "0.82rem", color: "#18181b", fontWeight: 500 }}>
                        {provider === "vlm"
                          ? `Transcribing math with ${vlmModel}...`
                          : "Recognizing math structure locally..."}
                      </span>
                    </div>
                  )}

                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={imagePreviewUrl}
                    alt="Formula source"
                    style={{
                      maxWidth: "100%",
                      maxHeight: "360px",
                      objectFit: "contain",
                      borderRadius: "6px",
                      backgroundColor: "#ffffff",
                      border: "1px solid #e4e4e7",
                    }}
                  />
                </div>

                {/* Explicit Convert Action Button */}
                <div
                  style={{
                    padding: "10px 14px",
                    borderTop: "1px solid #e4e4e7",
                    backgroundColor: "#fafafa",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <div style={{ fontSize: "0.74rem", color: "#71717a" }}>
                    Press <kbd style={{ background: "#ffffff", border: "1px solid #e4e4e7", padding: "1px 5px", borderRadius: "4px", fontSize: "0.72rem" }}>Ctrl+Enter</kbd>
                  </div>
                  <button
                    type="button"
                    disabled={isLoading}
                    onClick={() => executeConversion()}
                    style={{
                      backgroundColor: isLoading ? "#52525b" : "#18181b",
                      color: "#ffffff",
                      border: "none",
                      padding: "7px 16px",
                      borderRadius: "6px",
                      fontSize: "0.82rem",
                      fontWeight: 600,
                      cursor: isLoading ? "not-allowed" : "pointer",
                      display: "flex",
                      alignItems: "center",
                      gap: "6px",
                      transition: "all 0.15s ease",
                    }}
                  >
                    {isLoading ? "Recognizing..." : "Convert to LaTeX"}
                  </button>
                </div>
              </div>

              {/* Right Column: Code Editor & Live Preview */}
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "12px",
                }}
              >
                {/* LaTeX Editor Box */}
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    backgroundColor: "#ffffff",
                    borderRadius: "10px",
                    border: "1px solid #e4e4e7",
                    overflow: "hidden",
                    flex: 1,
                  }}
                >
                  <div
                    style={{
                      padding: "9px 14px",
                      borderBottom: "1px solid #e4e4e7",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      fontSize: "0.78rem",
                      backgroundColor: "#fafafa",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      <span style={{ fontWeight: 600, color: "#18181b" }}>Generated LaTeX</span>
                      {activeProviderName && (
                        <span style={{ fontSize: "0.72rem", color: "#71717a" }}>({activeProviderName})</span>
                      )}
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      {confidence !== null && (
                        <span
                          style={{
                            backgroundColor: confidence > 0.85 ? "#ecfdf5" : "#fffbeb",
                            color: confidence > 0.85 ? "#059669" : "#b45309",
                            border: confidence > 0.85 ? "1px solid #a7f3d0" : "1px solid #fde68a",
                            padding: "2px 8px",
                            borderRadius: "4px",
                            fontSize: "0.72rem",
                            fontWeight: 600,
                          }}
                        >
                          {Math.round(confidence * 100)}% Confidence
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Formatting Toolbar */}
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "4px",
                      padding: "6px 10px",
                      borderBottom: "1px solid #e4e4e7",
                      backgroundColor: "#fafafa",
                      fontSize: "0.72rem",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => insertSyntax("$$", "$$")}
                      style={{
                        background: "#ffffff",
                        color: "#3f3f46",
                        border: "1px solid #e4e4e7",
                        padding: "2px 7px",
                        borderRadius: "4px",
                        cursor: "pointer",
                        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                      }}
                    >
                      $$ ... $$
                    </button>
                    <button
                      type="button"
                      onClick={() => insertSyntax("\\frac{", "}{}")}
                      style={{
                        background: "#ffffff",
                        color: "#3f3f46",
                        border: "1px solid #e4e4e7",
                        padding: "2px 7px",
                        borderRadius: "4px",
                        cursor: "pointer",
                        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                      }}
                    >
                      \frac
                    </button>
                    <button
                      type="button"
                      onClick={() => insertSyntax("\\sqrt{", "}")}
                      style={{
                        background: "#ffffff",
                        color: "#3f3f46",
                        border: "1px solid #e4e4e7",
                        padding: "2px 7px",
                        borderRadius: "4px",
                        cursor: "pointer",
                        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                      }}
                    >
                      \sqrt
                    </button>
                    <button
                      type="button"
                      onClick={() => insertSyntax("\\begin{aligned}\n", "\n\\end{aligned}")}
                      style={{
                        background: "#ffffff",
                        color: "#3f3f46",
                        border: "1px solid #e4e4e7",
                        padding: "2px 7px",
                        borderRadius: "4px",
                        cursor: "pointer",
                        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                      }}
                    >
                      aligned
                    </button>
                    <button
                      type="button"
                      onClick={() => insertSyntax("\\begin{pmatrix}\n", "\n\\end{pmatrix}")}
                      style={{
                        background: "#ffffff",
                        color: "#3f3f46",
                        border: "1px solid #e4e4e7",
                        padding: "2px 7px",
                        borderRadius: "4px",
                        cursor: "pointer",
                        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                      }}
                    >
                      matrix
                    </button>
                  </div>

                  <textarea
                    ref={textareaRef}
                    value={latex}
                    onChange={(e) => setLatex(e.target.value)}
                    placeholder="LaTeX code will appear here after conversion. You can edit it directly..."
                    style={{
                      flex: 1,
                      minHeight: "120px",
                      backgroundColor: "#ffffff",
                      color: "#18181b",
                      border: "none",
                      padding: "12px",
                      fontSize: "0.85rem",
                      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                      resize: "none",
                      outline: "none",
                      lineHeight: "1.55",
                    }}
                  />
                </div>

                {/* KaTeX Live Rendered Preview */}
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    backgroundColor: "#ffffff",
                    borderRadius: "10px",
                    border: "1px solid #e4e4e7",
                    overflow: "hidden",
                    minHeight: "140px",
                    flex: 1,
                  }}
                >
                  <div
                    style={{
                      padding: "9px 14px",
                      borderBottom: "1px solid #e4e4e7",
                      fontSize: "0.78rem",
                      fontWeight: 600,
                      color: "#18181b",
                      backgroundColor: "#fafafa",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                    }}
                  >
                    <span>Live Preview</span>
                    {latex.trim() && (
                      <span
                        style={{
                          fontSize: "0.72rem",
                          fontWeight: 500,
                          color: katexSyntaxError ? "#dc2626" : "#059669",
                        }}
                      >
                        {katexSyntaxError ? "Syntax Warning" : "Valid KaTeX"}
                      </span>
                    )}
                  </div>
                  <div
                    style={{
                      flex: 1,
                      padding: "16px",
                      overflowY: "auto",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: "#ffffff",
                      minHeight: "100px",
                    }}
                  >
                    {renderedKatexHtml ? (
                      <div
                        style={{ color: "#18181b", fontSize: "1.1rem", textAlign: "center" }}
                        dangerouslySetInnerHTML={{ __html: renderedKatexHtml }}
                      />
                    ) : (
                      <span style={{ color: "#71717a", fontSize: "0.82rem" }}>
                        Click &quot;Convert to LaTeX&quot; or type expressions above to see live rendered preview.
                      </span>
                    )}
                  </div>
                </div>

                {/* Action Buttons: Copy, Export, Insert */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "8px",
                    flexWrap: "wrap",
                  }}
                >
                  {/* Copy Buttons */}
                  <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      disabled={!latex.trim()}
                      onClick={() => handleCopy(latex, "raw")}
                      style={{
                        backgroundColor: copiedKey === "raw" ? "#059669" : "#f4f4f5",
                        color: copiedKey === "raw" ? "#ffffff" : "#18181b",
                        border: copiedKey === "raw" ? "1px solid #059669" : "1px solid #e4e4e7",
                        padding: "6px 11px",
                        borderRadius: "6px",
                        fontSize: "0.75rem",
                        fontWeight: 500,
                        cursor: latex.trim() ? "pointer" : "not-allowed",
                        opacity: latex.trim() ? 1 : 0.5,
                        transition: "all 0.15s ease",
                      }}
                    >
                      {copiedKey === "raw" ? "Copied" : "Copy LaTeX"}
                    </button>
                    <button
                      type="button"
                      disabled={!latex.trim()}
                      onClick={() => {
                        const wrapped = latex.startsWith("$$") && latex.endsWith("$$") ? latex : `$$${latex}$$`;
                        handleCopy(wrapped, "display");
                      }}
                      style={{
                        backgroundColor: copiedKey === "display" ? "#059669" : "#f4f4f5",
                        color: copiedKey === "display" ? "#ffffff" : "#18181b",
                        border: copiedKey === "display" ? "1px solid #059669" : "1px solid #e4e4e7",
                        padding: "6px 11px",
                        borderRadius: "6px",
                        fontSize: "0.75rem",
                        fontWeight: 500,
                        cursor: latex.trim() ? "pointer" : "not-allowed",
                        opacity: latex.trim() ? 1 : 0.5,
                        transition: "all 0.15s ease",
                      }}
                    >
                      {copiedKey === "display" ? "Copied" : "Copy $$LaTeX$$"}
                    </button>
                    <button
                      type="button"
                      disabled={!latex.trim()}
                      onClick={() => {
                        const mml = latexToMathML(latex, true);
                        handleCopy(mml, "mathml");
                      }}
                      style={{
                        backgroundColor: copiedKey === "mathml" ? "#059669" : "#f4f4f5",
                        color: copiedKey === "mathml" ? "#ffffff" : "#18181b",
                        border: copiedKey === "mathml" ? "1px solid #059669" : "1px solid #e4e4e7",
                        padding: "6px 11px",
                        borderRadius: "6px",
                        fontSize: "0.75rem",
                        fontWeight: 500,
                        cursor: latex.trim() ? "pointer" : "not-allowed",
                        opacity: latex.trim() ? 1 : 0.5,
                        transition: "all 0.15s ease",
                      }}
                    >
                      {copiedKey === "mathml" ? "Copied" : "Copy MathML"}
                    </button>
                  </div>

                  {/* Export & Insert Menu */}
                  <div style={{ display: "flex", gap: "8px", position: "relative" }}>
                    <button
                      type="button"
                      disabled={!latex.trim()}
                      onClick={() => setShowExportMenu(!showExportMenu)}
                      style={{
                        backgroundColor: "#ffffff",
                        color: "#18181b",
                        border: "1px solid #e4e4e7",
                        padding: "6px 11px",
                        borderRadius: "6px",
                        fontSize: "0.75rem",
                        fontWeight: 500,
                        cursor: latex.trim() ? "pointer" : "not-allowed",
                        opacity: latex.trim() ? 1 : 0.5,
                        display: "flex",
                        alignItems: "center",
                        gap: "5px",
                      }}
                    >
                      <span>Export</span>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="6 9 12 15 18 9" />
                      </svg>
                    </button>

                    {showExportMenu && (
                      <div
                        style={{
                          position: "absolute",
                          bottom: "100%",
                          right: 0,
                          marginBottom: "6px",
                          backgroundColor: "#ffffff",
                          border: "1px solid #e4e4e7",
                          borderRadius: "8px",
                          boxShadow: "0 10px 25px rgba(0, 0, 0, 0.1)",
                          display: "flex",
                          flexDirection: "column",
                          minWidth: "155px",
                          zIndex: 50,
                          overflow: "hidden",
                        }}
                      >
                        <button
                          type="button"
                          onClick={handleExportTex}
                          style={{
                            padding: "8px 12px",
                            textAlign: "left",
                            background: "transparent",
                            border: "none",
                            color: "#18181b",
                            fontSize: "0.78rem",
                            cursor: "pointer",
                            display: "flex",
                            alignItems: "center",
                            gap: "8px",
                          }}
                          onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = "#f4f4f5")}
                          onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = "transparent")}
                        >
                          Download .tex
                        </button>
                        <button
                          type="button"
                          onClick={handleExportHtml}
                          style={{
                            padding: "8px 12px",
                            textAlign: "left",
                            background: "transparent",
                            border: "none",
                            color: "#18181b",
                            fontSize: "0.78rem",
                            cursor: "pointer",
                            display: "flex",
                            alignItems: "center",
                            gap: "8px",
                          }}
                          onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = "#f4f4f5")}
                          onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = "transparent")}
                        >
                          Download .html
                        </button>
                      </div>
                    )}

                    {onInsertIntoEditor && (
                      <button
                        type="button"
                        disabled={!latex.trim()}
                        onClick={handleInsert}
                        style={{
                          backgroundColor: "#2563eb",
                          color: "#ffffff",
                          border: "none",
                          padding: "6px 14px",
                          borderRadius: "6px",
                          fontSize: "0.78rem",
                          fontWeight: 600,
                          cursor: latex.trim() ? "pointer" : "not-allowed",
                          opacity: latex.trim() ? 1 : 0.5,
                        }}
                      >
                        Insert into Editor
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
      <style jsx global>{`
        @keyframes spin {
          to {
            transform: rotate(360deg);
          }
        }
      `}</style>
    </div>
  );
}
