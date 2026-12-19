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
      style={{
        position: "fixed",
        inset: 0,
        backgroundColor: "rgba(15, 23, 42, 0.85)",
        backdropFilter: "blur(6px)",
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
          backgroundColor: "#1e293b",
          color: "#f8fafc",
          borderRadius: "14px",
          border: "1px solid #334155",
          width: "100%",
          maxWidth: "1100px",
          maxHeight: "94vh",
          display: "flex",
          flexDirection: "column",
          boxShadow: "0 25px 50px -12px rgba(0, 0, 0, 0.6)",
          overflow: "hidden",
        }}
      >
        {/* Header Bar */}
        <div
          style={{
            padding: "12px 20px",
            borderBottom: "1px solid #334155",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            backgroundColor: "#0f172a",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <span style={{ fontSize: "1.3rem" }}>✨</span>
            <div>
              <h2 style={{ fontSize: "1.05rem", fontWeight: 700, margin: 0, color: "#38bdf8" }}>
                AI Mathematical Expression to LaTeX Converter
              </h2>
              <p style={{ fontSize: "0.72rem", margin: 0, color: "#94a3b8" }}>
                Convert printed formulas, handwritten math & screenshots into clean LaTeX
              </p>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            {/* Provider Toggle */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                backgroundColor: "#1e293b",
                borderRadius: "8px",
                padding: "2px",
                border: "1px solid #334155",
                fontSize: "0.78rem",
              }}
            >
              <button
                type="button"
                onClick={() => handleSwitchProvider("local")}
                style={{
                  padding: "5px 12px",
                  borderRadius: "6px",
                  border: "none",
                  cursor: "pointer",
                  fontWeight: provider === "local" ? 700 : 500,
                  backgroundColor: provider === "local" ? "#0284c7" : "transparent",
                  color: provider === "local" ? "#ffffff" : "#94a3b8",
                  transition: "all 0.15s ease",
                }}
              >
                Local AI (Texify - Free)
              </button>
              <button
                type="button"
                onClick={() => handleSwitchProvider("vlm")}
                style={{
                  padding: "5px 12px",
                  borderRadius: "6px",
                  border: "none",
                  cursor: "pointer",
                  fontWeight: provider === "vlm" ? 700 : 500,
                  backgroundColor: provider === "vlm" ? "#0284c7" : "transparent",
                  color: provider === "vlm" ? "#ffffff" : "#94a3b8",
                  transition: "all 0.15s ease",
                }}
              >
                AI Vision Model (Mathpix Quality)
              </button>
            </div>

            <button
              onClick={onClose}
              style={{
                background: "transparent",
                border: "none",
                color: "#94a3b8",
                fontSize: "1.3rem",
                cursor: "pointer",
                padding: "4px 8px",
                borderRadius: "6px",
              }}
            >
              ✕
            </button>
          </div>
        </div>

        {/* Vision Model Config Sub-Bar */}
        {provider === "vlm" && (
          <div
            style={{
              padding: "8px 20px",
              backgroundColor: "#111827",
              borderBottom: "1px solid #1f2937",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              fontSize: "0.78rem",
              color: "#94a3b8",
              flexWrap: "wrap",
              gap: "10px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <span style={{ fontWeight: 600, color: "#cbd5e1" }}>AI Model:</span>
              <select
                value={vlmModel}
                onChange={(e) => handleModelChange(e.target.value)}
                style={{
                  backgroundColor: "#1f2937",
                  color: "#f8fafc",
                  border: "1px solid #374151",
                  borderRadius: "4px",
                  padding: "3px 8px",
                  fontSize: "0.78rem",
                  outline: "none",
                }}
              >
                <option value="gemini-flash-latest">Google Gemini Flash (Free Tier & Fast)</option>
                <option value="gemini-2.5-flash">Google Gemini 2.5 Flash</option>
                <option value="gpt-4o-mini">OpenAI GPT-4o-mini</option>
                <option value="gpt-4o">OpenAI GPT-4o (High Accuracy)</option>
              </select>

              <span style={{ margin: "0 4px", color: "#475569" }}>|</span>

              <span>API Key:</span>
              <input
                type={showKeyInput ? "text" : "password"}
                placeholder="Paste Gemini/OpenAI API key (or set in .env.local)"
                value={vlmApiKey}
                onChange={(e) => handleApiKeyChange(e.target.value)}
                style={{
                  backgroundColor: "#1f2937",
                  border: "1px solid #374151",
                  borderRadius: "4px",
                  padding: "3px 8px",
                  color: "#f8fafc",
                  fontSize: "0.78rem",
                  width: "260px",
                  outline: "none",
                }}
              />
              <button
                type="button"
                onClick={() => setShowKeyInput(!showKeyInput)}
                style={{
                  background: "transparent",
                  border: "none",
                  color: "#38bdf8",
                  cursor: "pointer",
                  fontSize: "0.75rem",
                }}
              >
                {showKeyInput ? "Hide" : "Show"}
              </button>
            </div>

            <div style={{ fontSize: "0.72rem", color: "#64748b" }}>
              Leave blank to auto-fallback to local model if key isn&apos;t set in environment.
            </div>
          </div>
        )}

        {/* Modal Workspace Body */}
        <div
          style={{
            padding: "16px 20px",
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: "14px",
            flex: 1,
          }}
        >
          {/* Error Message Alert */}
          {errorMessage && (
            <div
              style={{
                backgroundColor: "rgba(239, 68, 68, 0.15)",
                border: "1px solid #ef4444",
                color: "#fca5a5",
                padding: "10px 14px",
                borderRadius: "8px",
                fontSize: "0.85rem",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "10px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span>⚠️</span>
                <span>{errorMessage}</span>
              </div>
              <button
                onClick={() => setErrorMessage(null)}
                style={{
                  backgroundColor: "transparent",
                  color: "#fca5a5",
                  border: "none",
                  cursor: "pointer",
                }}
              >
                ✕
              </button>
            </div>
          )}

          {/* Warnings & Notices */}
          {warnings.length > 0 && (
            <div
              style={{
                backgroundColor: "rgba(245, 158, 11, 0.12)",
                border: "1px solid rgba(245, 158, 11, 0.3)",
                color: "#fcd34d",
                padding: "8px 12px",
                borderRadius: "6px",
                fontSize: "0.8rem",
              }}
            >
              {warnings.map((w, idx) => (
                <div key={idx} style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                  <span>ℹ️</span> {w}
                </div>
              ))}
            </div>
          )}

          {/* Empty Upload State */}
          {!imagePreviewUrl ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
              <div
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                onClick={() => fileInputRef.current?.click()}
                style={{
                  border: isDragOver ? "2px dashed #38bdf8" : "2px dashed #475569",
                  backgroundColor: isDragOver ? "rgba(56, 189, 248, 0.08)" : "#0f172a",
                  borderRadius: "12px",
                  padding: "48px 24px",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                  transition: "all 0.2s ease",
                  minHeight: "240px",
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
                <div style={{ fontSize: "3rem", marginBottom: "12px" }}>📸</div>
                <div style={{ fontSize: "1.1rem", fontWeight: 700, color: "#f8fafc", marginBottom: "6px" }}>
                  Drag & drop mathematical expression image here
                </div>
                <div style={{ fontSize: "0.85rem", color: "#94a3b8", marginBottom: "12px" }}>
                  or click to browse from files, or paste screenshot anywhere (Ctrl+V)
                </div>
                <div style={{ fontSize: "0.78rem", color: "#64748b" }}>
                  PNG, JPG, WebP up to 10 MB. Supports handwritten math, printed equations, matrices & systems.
                </div>
              </div>

              {/* Instant Test Presets */}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "10px",
                  fontSize: "0.8rem",
                  color: "#94a3b8",
                  padding: "8px 12px",
                  backgroundColor: "#0f172a",
                  borderRadius: "8px",
                  border: "1px solid #334155",
                }}
              >
                <span style={{ fontWeight: 600, color: "#cbd5e1" }}>Quick Test Samples:</span>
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
                      backgroundColor: "#1e293b",
                      color: "#38bdf8",
                      border: "1px solid #334155",
                      padding: "4px 10px",
                      borderRadius: "6px",
                      fontSize: "0.75rem",
                      cursor: "pointer",
                      transition: "all 0.15s ease",
                    }}
                  >
                    ⚡ {p.name}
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
                  backgroundColor: "#0f172a",
                  borderRadius: "10px",
                  border: "1px solid #334155",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    padding: "8px 14px",
                    borderBottom: "1px solid #334155",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    fontSize: "0.8rem",
                    color: "#94a3b8",
                    backgroundColor: "#0b1120",
                  }}
                >
                  <span style={{ fontWeight: 600, color: "#cbd5e1" }}>Input Image</span>
                  <div style={{ display: "flex", gap: "8px" }}>
                    <button
                      onClick={() => fileInputRef.current?.click()}
                      style={{
                        background: "transparent",
                        border: "none",
                        color: "#38bdf8",
                        cursor: "pointer",
                        fontSize: "0.75rem",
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
                    <span style={{ color: "#475569" }}>•</span>
                    <button
                      onClick={() => {
                        setSelectedFile(null);
                        setImagePreviewUrl(null);
                        setLatex("");
                      }}
                      style={{
                        background: "transparent",
                        border: "none",
                        color: "#f87171",
                        cursor: "pointer",
                        fontSize: "0.75rem",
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
                    backgroundColor: "#030712",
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
                        backgroundColor: "rgba(15, 23, 42, 0.8)",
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
                          width: "40px",
                          height: "40px",
                          border: "3px solid #38bdf8",
                          borderTopColor: "transparent",
                          borderRadius: "50%",
                          animation: "spin 1s linear infinite",
                        }}
                      />
                      <span style={{ fontSize: "0.85rem", color: "#38bdf8", fontWeight: 600 }}>
                        {provider === "vlm"
                          ? `Transcribing math with ${vlmModel}...`
                          : "Recognizing math structure locally..."}
                      </span>
                    </div>
                  )}

                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={imagePreviewUrl}
                    alt="Formula Source"
                    style={{
                      maxWidth: "100%",
                      maxHeight: "360px",
                      objectFit: "contain",
                      borderRadius: "6px",
                    }}
                  />
                </div>

                {/* Explicit Convert Action Button */}
                <div
                  style={{
                    padding: "12px 16px",
                    borderTop: "1px solid #334155",
                    backgroundColor: "#0f172a",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <div style={{ fontSize: "0.75rem", color: "#94a3b8" }}>
                    Press <kbd style={{ background: "#1e293b", padding: "2px 5px", borderRadius: "4px" }}>Ctrl+Enter</kbd>
                  </div>
                  <button
                    type="button"
                    disabled={isLoading}
                    onClick={() => executeConversion()}
                    style={{
                      backgroundColor: isLoading ? "#0369a1" : "#0284c7",
                      color: "#ffffff",
                      border: "none",
                      padding: "8px 18px",
                      borderRadius: "8px",
                      fontSize: "0.85rem",
                      fontWeight: 700,
                      cursor: isLoading ? "not-allowed" : "pointer",
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                      boxShadow: "0 4px 6px -1px rgba(2, 132, 199, 0.4)",
                      transition: "all 0.15s ease",
                    }}
                  >
                    <span>⚡</span>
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
                    backgroundColor: "#0f172a",
                    borderRadius: "10px",
                    border: "1px solid #334155",
                    overflow: "hidden",
                    flex: 1,
                  }}
                >
                  <div
                    style={{
                      padding: "8px 14px",
                      borderBottom: "1px solid #334155",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      fontSize: "0.8rem",
                      backgroundColor: "#0b1120",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      <span style={{ fontWeight: 600, color: "#cbd5e1" }}>Generated LaTeX</span>
                      {activeProviderName && (
                        <span style={{ fontSize: "0.72rem", color: "#64748b" }}>({activeProviderName})</span>
                      )}
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                      {confidence !== null && (
                        <span
                          style={{
                            backgroundColor:
                              confidence > 0.85 ? "rgba(16, 185, 129, 0.2)" : "rgba(245, 158, 11, 0.2)",
                            color: confidence > 0.85 ? "#34d399" : "#fbbf24",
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
                      padding: "4px 8px",
                      borderBottom: "1px solid #1e293b",
                      backgroundColor: "#070c18",
                      fontSize: "0.72rem",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => insertSyntax("$$", "$$")}
                      style={{
                        background: "#1e293b",
                        color: "#94a3b8",
                        border: "none",
                        padding: "2px 6px",
                        borderRadius: "4px",
                        cursor: "pointer",
                      }}
                    >
                      $$ ... $$
                    </button>
                    <button
                      type="button"
                      onClick={() => insertSyntax("\\frac{", "}{}")}
                      style={{
                        background: "#1e293b",
                        color: "#94a3b8",
                        border: "none",
                        padding: "2px 6px",
                        borderRadius: "4px",
                        cursor: "pointer",
                      }}
                    >
                      \frac
                    </button>
                    <button
                      type="button"
                      onClick={() => insertSyntax("\\sqrt{", "}")}
                      style={{
                        background: "#1e293b",
                        color: "#94a3b8",
                        border: "none",
                        padding: "2px 6px",
                        borderRadius: "4px",
                        cursor: "pointer",
                      }}
                    >
                      \sqrt
                    </button>
                    <button
                      type="button"
                      onClick={() => insertSyntax("\\begin{aligned}\n", "\n\\end{aligned}")}
                      style={{
                        background: "#1e293b",
                        color: "#94a3b8",
                        border: "none",
                        padding: "2px 6px",
                        borderRadius: "4px",
                        cursor: "pointer",
                      }}
                    >
                      aligned
                    </button>
                    <button
                      type="button"
                      onClick={() => insertSyntax("\\begin{pmatrix}\n", "\n\\end{pmatrix}")}
                      style={{
                        background: "#1e293b",
                        color: "#94a3b8",
                        border: "none",
                        padding: "2px 6px",
                        borderRadius: "4px",
                        cursor: "pointer",
                      }}
                    >
                      matrix
                    </button>
                  </div>

                  <textarea
                    ref={textareaRef}
                    value={latex}
                    onChange={(e) => setLatex(e.target.value)}
                    placeholder="LaTeX code will appear here after conversion. You can freely edit and correct syntax..."
                    style={{
                      flex: 1,
                      minHeight: "120px",
                      backgroundColor: "transparent",
                      color: "#f8fafc",
                      border: "none",
                      padding: "12px",
                      fontSize: "0.88rem",
                      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                      resize: "none",
                      outline: "none",
                      lineHeight: "1.5",
                    }}
                  />
                </div>

                {/* KaTeX Live Rendered Preview */}
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    backgroundColor: "#0f172a",
                    borderRadius: "10px",
                    border: "1px solid #334155",
                    overflow: "hidden",
                    minHeight: "140px",
                    flex: 1,
                  }}
                >
                  <div
                    style={{
                      padding: "8px 14px",
                      borderBottom: "1px solid #334155",
                      fontSize: "0.8rem",
                      fontWeight: 600,
                      color: "#cbd5e1",
                      backgroundColor: "#0b1120",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                    }}
                  >
                    <span>Live Mathematical Rendering Preview</span>
                    {latex.trim() && (
                      <span
                        style={{
                          fontSize: "0.72rem",
                          color: katexSyntaxError ? "#f87171" : "#34d399",
                        }}
                      >
                        {katexSyntaxError ? "⚠️ Syntax Warning" : "✓ Valid KaTeX"}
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
                      backgroundColor: "#090d16",
                      minHeight: "100px",
                    }}
                  >
                    {renderedKatexHtml ? (
                      <div
                        style={{ color: "#ffffff", fontSize: "1.15rem", textAlign: "center" }}
                        dangerouslySetInnerHTML={{ __html: renderedKatexHtml }}
                      />
                    ) : (
                      <span style={{ color: "#64748b", fontSize: "0.85rem", fontStyle: "italic" }}>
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
                  <div style={{ display: "flex", gap: "6px" }}>
                    <button
                      type="button"
                      disabled={!latex.trim()}
                      onClick={() => handleCopy(latex, "raw")}
                      style={{
                        backgroundColor: copiedKey === "raw" ? "#10b981" : "#334155",
                        color: "#ffffff",
                        border: "none",
                        padding: "6px 12px",
                        borderRadius: "6px",
                        fontSize: "0.78rem",
                        fontWeight: 600,
                        cursor: latex.trim() ? "pointer" : "not-allowed",
                        opacity: latex.trim() ? 1 : 0.5,
                        transition: "all 0.15s ease",
                      }}
                    >
                      {copiedKey === "raw" ? "✓ Copied!" : "Copy LaTeX"}
                    </button>
                    <button
                      type="button"
                      disabled={!latex.trim()}
                      onClick={() => {
                        const wrapped = latex.startsWith("$$") && latex.endsWith("$$") ? latex : `$$${latex}$$`;
                        handleCopy(wrapped, "display");
                      }}
                      style={{
                        backgroundColor: copiedKey === "display" ? "#10b981" : "#334155",
                        color: "#ffffff",
                        border: "none",
                        padding: "6px 12px",
                        borderRadius: "6px",
                        fontSize: "0.78rem",
                        fontWeight: 600,
                        cursor: latex.trim() ? "pointer" : "not-allowed",
                        opacity: latex.trim() ? 1 : 0.5,
                        transition: "all 0.15s ease",
                      }}
                    >
                      {copiedKey === "display" ? "✓ Copied!" : "Copy $$LaTeX$$"}
                    </button>
                    <button
                      type="button"
                      disabled={!latex.trim()}
                      onClick={() => {
                        const mml = latexToMathML(latex, true);
                        handleCopy(mml, "mathml");
                      }}
                      style={{
                        backgroundColor: copiedKey === "mathml" ? "#10b981" : "#334155",
                        color: "#ffffff",
                        border: "none",
                        padding: "6px 12px",
                        borderRadius: "6px",
                        fontSize: "0.78rem",
                        fontWeight: 600,
                        cursor: latex.trim() ? "pointer" : "not-allowed",
                        opacity: latex.trim() ? 1 : 0.5,
                        transition: "all 0.15s ease",
                      }}
                    >
                      {copiedKey === "mathml" ? "✓ Copied!" : "Copy MathML"}
                    </button>
                  </div>

                  {/* Export & Insert Menu */}
                  <div style={{ display: "flex", gap: "8px", position: "relative" }}>
                    <button
                      type="button"
                      disabled={!latex.trim()}
                      onClick={() => setShowExportMenu(!showExportMenu)}
                      style={{
                        backgroundColor: "#1e293b",
                        color: "#38bdf8",
                        border: "1px solid #334155",
                        padding: "6px 12px",
                        borderRadius: "6px",
                        fontSize: "0.78rem",
                        fontWeight: 600,
                        cursor: latex.trim() ? "pointer" : "not-allowed",
                        opacity: latex.trim() ? 1 : 0.5,
                        display: "flex",
                        alignItems: "center",
                        gap: "6px",
                      }}
                    >
                      <span>📥</span> Export ▼
                    </button>

                    {showExportMenu && (
                      <div
                        style={{
                          position: "absolute",
                          bottom: "100%",
                          right: 0,
                          marginBottom: "6px",
                          backgroundColor: "#1e293b",
                          border: "1px solid #334155",
                          borderRadius: "8px",
                          boxShadow: "0 10px 25px rgba(0,0,0,0.5)",
                          display: "flex",
                          flexDirection: "column",
                          minWidth: "160px",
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
                            color: "#f8fafc",
                            fontSize: "0.8rem",
                            cursor: "pointer",
                            display: "flex",
                            alignItems: "center",
                            gap: "8px",
                          }}
                          onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = "#334155")}
                          onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = "transparent")}
                        >
                          <span>📄</span> Download .tex File
                        </button>
                        <button
                          type="button"
                          onClick={handleExportHtml}
                          style={{
                            padding: "8px 12px",
                            textAlign: "left",
                            background: "transparent",
                            border: "none",
                            color: "#f8fafc",
                            fontSize: "0.8rem",
                            cursor: "pointer",
                            display: "flex",
                            alignItems: "center",
                            gap: "8px",
                          }}
                          onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = "#334155")}
                          onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = "transparent")}
                        >
                          <span>🌐</span> Download HTML
                        </button>
                      </div>
                    )}

                    {onInsertIntoEditor && (
                      <button
                        type="button"
                        disabled={!latex.trim()}
                        onClick={handleInsert}
                        style={{
                          backgroundColor: "#0284c7",
                          color: "#ffffff",
                          border: "none",
                          padding: "6px 14px",
                          borderRadius: "6px",
                          fontSize: "0.82rem",
                          fontWeight: 700,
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
