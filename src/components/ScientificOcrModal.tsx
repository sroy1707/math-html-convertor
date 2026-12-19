"use client";

import React, { useState, useRef, useEffect, useMemo, useCallback } from "react";
import KatexRenderer from "./KatexRenderer";
import { cleanLatex, latexToMathML } from "@/lib/latexSanitizer";
import { autoDetectMathInText } from "./MathDetector";

export interface RecognizedBlock {
  type: "text" | "math" | "chem_formula" | "chem_structure" | "table" | "diagram" | "unknown";
  content?: string;
  latex?: string;
  smiles?: string;
  mol_graph?: {
    atoms?: Array<{ id: number; element: string; x?: number; y?: number }>;
    bonds?: Array<{ from: number; to: number; order: number; type?: string }>;
  };
  mol_block?: string;
  confidence: number;
  bbox?: [number, number, number, number];
  status?: string;
  message?: string;
  raw_crop_base64?: string;
}

export interface OcrDocumentResult {
  page_number: number;
  total_pages: number;
  blocks: RecognizedBlock[];
  markdown: string;
  latex: string;
  plain_text: string;
  regions?: RecognizedBlock[];
  pages?: OcrDocumentResult[];
  warnings?: string[];
  type?: string;
  confidence?: number;
}

export interface ScanHistoryItem {
  id: string;
  timestamp: number;
  thumbnail: string;
  latex: string;
  type: string;
  confidence: number;
}


interface CropOcrResponse {
  latex?: string;
  blocks?: Array<{ latex?: string }>;
  content?: string;
  smiles?: string;
  mol_graph?: {
    atoms?: Array<{ id: number; element: string; x?: number; y?: number }>;
    bonds?: Array<{ from: number; to: number; order: number; type?: string }>;
  };
  confidence?: number;
}

interface ScientificOcrModalProps {
  isOpen: boolean;
  onClose: () => void;
  onInsertIntoEditor?: (htmlToInsert: string) => void;
  initialFile?: File | null;
  initialFiles?: File[] | null;
}

const REGION_COLORS: Record<string, { stroke: string; bg: string; badge: string; text: string }> = {
  math: { stroke: "#f59e0b", bg: "rgba(245, 158, 11, 0.15)", badge: "#fef3c7", text: "#b45309" },
  chem_structure: { stroke: "#a855f7", bg: "rgba(168, 85, 247, 0.15)", badge: "#f3e8ff", text: "#7e22ce" },
  chem_formula: { stroke: "#10b981", bg: "rgba(16, 185, 129, 0.15)", badge: "#d1fae5", text: "#047857" },
  text: { stroke: "#3b82f6", bg: "rgba(59, 130, 246, 0.15)", badge: "#dbeafe", text: "#1d4ed8" },
  table: { stroke: "#06b6d4", bg: "rgba(6, 182, 212, 0.15)", badge: "#cffafe", text: "#0e7490" },
  diagram: { stroke: "#64748b", bg: "rgba(100, 116, 139, 0.15)", badge: "#f1f5f9", text: "#334155" },
  unknown: { stroke: "#94a3b8", bg: "rgba(148, 163, 184, 0.15)", badge: "#f8fafc", text: "#475569" },
};

interface CopyButtonGroupProps {
  latex: string;
  plainText?: string;
  idPrefix: string;
  copiedStatus: string | null;
  onCopy: (text: string, label: string) => void;
}

function CopyButtonGroup({
  latex,
  plainText,
  idPrefix,
  copiedStatus,
  onCopy,
}: CopyButtonGroupProps) {
  const handleCopyRaw = () => onCopy(latex, `${idPrefix}_raw`);
  const handleCopyInline = () => onCopy(`$${latex}$`, `${idPrefix}_inline`);
  const handleCopyDisplay = () => onCopy(`$$${latex}$$`, `${idPrefix}_display`);
  const handleCopyMathML = () => {
    const mathml = latexToMathML(latex, true);
    onCopy(mathml, `${idPrefix}_mathml`);
  };
  const handleCopyPlainText = () => {
    const text =
      plainText ||
      latex
        .replace(/\\(frac|dfrac)\{([^{}]+)\}\{([^{}]+)\}/g, "($2)/($3)")
        .replace(/\\(sqrt)\{([^{}]+)\}/g, "sqrt($2)")
        .replace(/\\(vec|mathbf|boldsymbol)\{([^{}]+)\}/g, "$2")
        .replace(/\\(text|mathrm|ce)\{([^{}]+)\}/g, "$2")
        .replace(/\\[a-zA-Z]+/g, "")
        .replace(/[{}]/g, "")
        .replace(/_/g, "")
        .replace(/\^/g, "^")
        .replace(/\s+/g, " ")
        .trim();
    onCopy(text, `${idPrefix}_plain`);
  };

  const btnStyle = (active: boolean) => ({
    backgroundColor: active ? "#0284c7" : "#334155",
    color: active ? "#ffffff" : "#e2e8f0",
    border: "1px solid #475569",
    padding: "3px 8px",
    borderRadius: "4px",
    fontSize: "0.72rem",
    fontWeight: 600,
    cursor: "pointer",
    transition: "all 0.15s ease",
  });

  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "4px", alignItems: "center" }}>
      <button onClick={handleCopyRaw} style={btnStyle(copiedStatus === `${idPrefix}_raw`)} title="Copy raw LaTeX">
        {copiedStatus === `${idPrefix}_raw` ? "✓ Copied" : "📋 LaTeX"}
      </button>
      <button onClick={handleCopyInline} style={btnStyle(copiedStatus === `${idPrefix}_inline`)} title="Copy as inline math: $...$">
        {copiedStatus === `${idPrefix}_inline` ? "✓ Copied" : "$ Inline $"}
      </button>
      <button onClick={handleCopyDisplay} style={btnStyle(copiedStatus === `${idPrefix}_display`)} title="Copy as display math: $$...$$">
        {copiedStatus === `${idPrefix}_display` ? "✓ Copied" : "$$ Display $$"}
      </button>
      <button onClick={handleCopyMathML} style={btnStyle(copiedStatus === `${idPrefix}_mathml`)} title="Copy as MathML XML">
        {copiedStatus === `${idPrefix}_mathml` ? "✓ Copied" : "📐 MathML"}
      </button>
      <button onClick={handleCopyPlainText} style={btnStyle(copiedStatus === `${idPrefix}_plain`)} title="Copy plain text approximation">
        {copiedStatus === `${idPrefix}_plain` ? "✓ Copied" : "📄 Plain"}
      </button>
    </div>
  );
}

export default function ScientificOcrModal({
  isOpen,
  onClose,
  onInsertIntoEditor,
  initialFile,
  initialFiles,
}: ScientificOcrModalProps) {
  const [_selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [imagePreviewUrls, setImagePreviewUrls] = useState<string[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isRescanning, setIsRescanning] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  // Result state
  const [docResult, setDocResult] = useState<OcrDocumentResult | null>(null);
  const [currentPage, setCurrentPage] = useState<number>(0);
  const [selectedBlockIndex, setSelectedBlockIndex] = useState<number | null>(null);

  // Active image preview for the currently viewed page
  const imagePreviewUrl = imagePreviewUrls[currentPage] || imagePreviewUrls[0] || null;

  // Active export view
  const [activeExportTab, setActiveExportTab] = useState<"document" | "markdown" | "latex" | "json" | "chemistry">("document");
  const [copiedStatus, setCopiedStatus] = useState<string | null>(null);

  // Canvas & Image Dimensions
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Manual Drag-to-Crop State
  const [customSelection, setCustomSelection] = useState<[number, number, number, number] | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);

  // WebRTC Camera State
  const [isCameraActive, setIsCameraActive] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // Local Scan History State
  const [scanHistory, setScanHistory] = useState<ScanHistoryItem[]>([]);
  const [showHistoryModal, setShowHistoryModal] = useState(false);

  // Editable Composite LaTeX
  const [compositeLatex, setCompositeLatex] = useState<string>("");

  // Load history from localStorage
  useEffect(() => {
    try {
      const stored = localStorage.getItem("equawrite_scan_history");
      if (stored) {
        setScanHistory(JSON.parse(stored));
      }
    } catch {
      // Ignore
    }
  }, []);

  const saveScanToHistory = useCallback((item: ScanHistoryItem) => {
    try {
      const existing = localStorage.getItem("equawrite_scan_history");
      const list: ScanHistoryItem[] = existing ? JSON.parse(existing) : [];
      const updated = [item, ...list.filter((x) => x.id !== item.id && x.latex !== item.latex)].slice(0, 15);
      localStorage.setItem("equawrite_scan_history", JSON.stringify(updated));
      setScanHistory(updated);
    } catch {
      // Ignore
    }
  }, []);

  const clearScanHistory = () => {
    try {
      localStorage.removeItem("equawrite_scan_history");
      setScanHistory([]);
    } catch {
      // Ignore
    }
  };

  const startCamera = async () => {
    try {
      setIsCameraActive(true);
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play();
      }
    } catch (err) {
      console.error("Camera access error:", err);
      setErrorMessage("Unable to access camera. Please verify device camera permissions.");
      setIsCameraActive(false);
    }
  };

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setIsCameraActive(false);
  };

  const captureCameraPhoto = () => {
    if (!videoRef.current) return;
    const video = videoRef.current;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (blob) {
        const file = new File([blob], `camera_${Date.now()}.png`, { type: "image/png" });
        stopCamera();
        handleFileUpload(file);
      }
    }, "image/png");
  };

  // Reset state when closed
  useEffect(() => {
    if (!isOpen) {
      setErrorMessage(null);
      setCopiedStatus(null);
      setCustomSelection(null);
      setIsDragOver(false);
      setShowHistoryModal(false);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      setIsCameraActive(false);
    }
  }, [isOpen]);


  // Reset selection on page change
  useEffect(() => {
    setSelectedBlockIndex(null);
    setCustomSelection(null);
  }, [currentPage]);

  // Automatically process initialFile or initialFiles if provided on open
  useEffect(() => {
    if (isOpen) {
      if (initialFiles && initialFiles.length > 0) {
        handleFilesUpload(initialFiles);
      } else if (initialFile) {
        handleFileUpload(initialFile);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialFile, initialFiles]);

  // Global clipboard paste listener while modal is active (Ctrl+V)
  useEffect(() => {
    if (!isOpen) return;

    const handlePaste = (e: ClipboardEvent) => {
      const activeEl = document.activeElement as HTMLElement | null;
      if (activeEl && (activeEl.tagName === "TEXTAREA" || activeEl.tagName === "INPUT")) {
        return;
      }
      const items = e.clipboardData?.items;
      if (!items) return;
      const pastedFiles: File[] = [];
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith("image/")) {
          const blob = items[i].getAsFile();
          if (blob) {
            pastedFiles.push(new File([blob], `pasted_${Date.now()}_${i + 1}.png`, { type: blob.type }));
          }
        }
      }
      if (pastedFiles.length > 0) {
        e.preventDefault();
        handleFilesUpload(pastedFiles);
      }
    };

    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const handleFilesUpload = (files: File[]) => {
    if (!files || files.length === 0) return;
    setSelectedFiles(files);
    setErrorMessage(null);
    setDocResult(null);
    setSelectedBlockIndex(null);
    setCustomSelection(null);
    setCurrentPage(0);

    const urls = files.map((file) => {
      if (file.type.startsWith("image/")) {
        return URL.createObjectURL(file);
      }
      return "";
    });
    setImagePreviewUrls(urls);

    processDocuments(files);
  };

  const handleFileUpload = (file: File) => {
    handleFilesUpload([file]);
  };

  const processDocuments = async (files: File[]) => {
    setIsProcessing(true);
    setErrorMessage(null);
    setCustomSelection(null);

    const formData = new FormData();
    files.forEach((file) => {
      formData.append("files", file);
    });
    if (files.length === 1) {
      formData.append("file", files[0]);
    }

    try {
      // 1. Primary: Use enhanced /api/scan endpoint
      let data: OcrDocumentResult | null = null;
      try {
        const scanRes = await fetch("/api/scan", {
          method: "POST",
          body: formData,
        });

        if (scanRes.ok) {
          const scanJson = await scanRes.json();
          interface RawScanRegion {
            type?: string;
            latex?: string;
            confidence?: number;
            bbox?: [number, number, number, number];
          }
          const primary = (scanJson.results && Array.isArray(scanJson.results)) ? scanJson.results[0] : scanJson;
          const convertedBlocks: RecognizedBlock[] = ((primary.regions || []) as RawScanRegion[]).map((r) => ({
            type: (r.type as RecognizedBlock["type"]) || "math",
            latex: r.latex,
            content: r.latex || primary.plain_text || "",
            confidence: typeof r.confidence === "number" ? r.confidence : 0.95,
            bbox: r.bbox,
            status: "success",
            smiles: primary.smiles,
          }));

          data = {
            page_number: 1,
            total_pages: 1,
            blocks: convertedBlocks.length > 0 ? convertedBlocks : [{
              type: (primary.type as RecognizedBlock["type"]) || "math",
              latex: primary.latex || "",
              content: primary.latex || "",
              confidence: primary.confidence || 0.95,
              bbox: [0, 0, 100, 100],
              status: "success",
              smiles: primary.smiles,
            }],
            markdown: primary.latex || "",
            latex: primary.latex || "",
            plain_text: primary.plain_text || primary.latex || "",
            regions: convertedBlocks,
            warnings: primary.warnings || [],
            type: primary.type,
            confidence: primary.confidence,
          };
        }
      } catch {
        // Fallback to /api/ocr below
      }

      // 2. Secondary fallback
      if (!data) {
        const res = await fetch("/api/ocr", {
          method: "POST",
          body: formData,
        });

        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.details || errData.error || `Server responded with ${res.status}`);
        }
        data = (await res.json()) as OcrDocumentResult;
      }

      setDocResult(data);
      setCompositeLatex(data.latex || "");
      setCurrentPage(0);
      if (data.blocks && data.blocks.length > 0) {
        const firstMathIdx = data.blocks.findIndex((b) => b.type === "math");
        setSelectedBlockIndex(firstMathIdx !== -1 ? firstMathIdx : 0);
      }

      // Save to local scan history
      if (data.latex) {
        const thumb = imagePreviewUrls[0] || (files[0] ? URL.createObjectURL(files[0]) : "");
        saveScanToHistory({
          id: `scan_${Date.now()}`,
          timestamp: Date.now(),
          thumbnail: thumb,
          latex: data.latex,
          type: data.type || "math",
          confidence: data.confidence || 0.95,
        });
      }
    } catch (err: unknown) {
      console.error("OCR upload error:", err);
      const msg = err instanceof Error ? err.message : "Failed to process document";
      setErrorMessage(msg);
    } finally {
      setIsProcessing(false);
    }
  };


  const activePageData = useMemo(() => {
    return docResult?.pages && docResult.pages.length > 0
      ? docResult.pages[currentPage] || docResult
      : docResult;
  }, [docResult, currentPage]);

  const currentBlocks = useMemo(() => activePageData?.blocks || [], [activePageData]);
  const selectedBlock = selectedBlockIndex !== null ? currentBlocks[selectedBlockIndex] : null;

  // Helper to keep both docResult.blocks and docResult.pages[currentPage].blocks in sync
  const updateDocBlocks = useCallback((newBlocks: RecognizedBlock[]) => {
    if (!docResult) return;
    const updatedPages = docResult.pages ? [...docResult.pages] : [];
    if (updatedPages.length > 0 && updatedPages[currentPage]) {
      updatedPages[currentPage] = {
        ...updatedPages[currentPage],
        blocks: newBlocks,
      };
    }
    setDocResult({
      ...docResult,
      blocks: newBlocks,
      pages: updatedPages.length > 0 ? updatedPages : undefined,
    });
  }, [docResult, currentPage]);

  // Render canvas synchronously and flicker-free
  const renderCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img) return;

    if (canvas.width !== img.width || canvas.height !== img.height) {
      canvas.width = img.width;
      canvas.height = img.height;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Draw base image
    ctx.drawImage(img, 0, 0);

    // Draw bounding boxes
    currentBlocks.forEach((block, idx) => {
      if (!block.bbox || block.bbox.length !== 4) return;
      const [x1, y1, x2, y2] = block.bbox;
      const w = x2 - x1;
      const h = y2 - y1;
      const isSelected = idx === selectedBlockIndex;
      const style = REGION_COLORS[block.type] || REGION_COLORS.unknown;

      // Fill highlight
      ctx.fillStyle = isSelected ? "rgba(56, 189, 248, 0.35)" : style.bg;
      ctx.fillRect(x1, y1, w, h);

      // Border
      ctx.lineWidth = isSelected ? 4 : 2;
      ctx.strokeStyle = isSelected ? "#0284c7" : style.stroke;
      ctx.strokeRect(x1, y1, w, h);

      // Label pill
      const label = `${block.type.toUpperCase()} (${Math.round(block.confidence * 100)}%)`;
      ctx.font = "bold 13px sans-serif";
      const textWidth = ctx.measureText(label).width;
      ctx.fillStyle = isSelected ? "#0284c7" : style.stroke;
      ctx.fillRect(x1, Math.max(0, y1 - 20), textWidth + 10, 20);

      ctx.fillStyle = "#ffffff";
      ctx.fillText(label, x1 + 5, Math.max(14, y1 - 5));
    });

    // Draw active custom drag-crop rectangle
    if (customSelection) {
      const [sx1, sy1, sx2, sy2] = customSelection;
      const sw = sx2 - sx1;
      const sh = sy2 - sy1;
      if (sw > 0 && sh > 0) {
        ctx.save();
        ctx.fillStyle = "rgba(14, 165, 233, 0.28)";
        ctx.fillRect(sx1, sy1, sw, sh);
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = "#38bdf8";
        ctx.strokeRect(sx1, sy1, sw, sh);

        ctx.setLineDash([]);
        ctx.font = "bold 12px sans-serif";
        const pillText = `SELECTED REGION (${sw}×${sh}px)`;
        const tw = ctx.measureText(pillText).width;
        ctx.fillStyle = "#0284c7";
        ctx.fillRect(sx1, Math.max(0, sy1 - 22), tw + 12, 22);
        ctx.fillStyle = "#ffffff";
        ctx.fillText(pillText, sx1 + 6, Math.max(15, sy1 - 6));
        ctx.restore();
      }
    }
  }, [currentBlocks, selectedBlockIndex, customSelection]);

  // Load original image once upon imagePreviewUrl change
  useEffect(() => {
    if (!imagePreviewUrl) {
      imgRef.current = null;
      return;
    }
    const img = new Image();
    img.src = imagePreviewUrl;
    img.onload = () => {
      imgRef.current = img;
      renderCanvas();
    };
  }, [imagePreviewUrl, renderCanvas]);

  useEffect(() => {
    renderCanvas();
  }, [renderCanvas]);

  // Global mouseup listener while dragging to avoid getting stuck if released outside canvas
  useEffect(() => {
    if (!isDragging) return;
    const handleGlobalMouseUp = () => {
      setIsDragging(false);
    };
    window.addEventListener("mouseup", handleGlobalMouseUp);
    return () => window.removeEventListener("mouseup", handleGlobalMouseUp);
  }, [isDragging]);

  // Mouse handlers for dragging custom selection or clicking existing box
  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || !imgRef.current) return;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const x = Math.round((e.clientX - rect.left) * scaleX);
    const y = Math.round((e.clientY - rect.top) * scaleY);

    dragStartRef.current = { x, y };
    setIsDragging(true);
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!isDragging || !dragStartRef.current || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const currentX = Math.round((e.clientX - rect.left) * scaleX);
    const currentY = Math.round((e.clientY - rect.top) * scaleY);

    const startX = dragStartRef.current.x;
    const startY = dragStartRef.current.y;
    const x1 = Math.max(0, Math.min(startX, currentX));
    const y1 = Math.max(0, Math.min(startY, currentY));
    const x2 = Math.min(canvas.width, Math.max(startX, currentX));
    const y2 = Math.min(canvas.height, Math.max(startY, currentY));

    setCustomSelection([x1, y1, x2, y2]);
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!isDragging || !dragStartRef.current || !canvasRef.current) {
      setIsDragging(false);
      return;
    }
    setIsDragging(false);
    const canvas = canvasRef.current;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const currentX = Math.round((e.clientX - rect.left) * scaleX);
    const currentY = Math.round((e.clientY - rect.top) * scaleY);

    const startX = dragStartRef.current.x;
    const startY = dragStartRef.current.y;
    const w = Math.abs(currentX - startX);
    const h = Math.abs(currentY - startY);

    // If drag was very small, treat as a click to select an existing detected box
    if (w < 8 && h < 8) {
      setCustomSelection(null);
      let clickedIdx: number | null = null;
      let minArea = Infinity;
      for (let i = 0; i < currentBlocks.length; i++) {
        const b = currentBlocks[i];
        if (b.bbox) {
          const [bx1, by1, bx2, by2] = b.bbox;
          if (startX >= bx1 && startX <= bx2 && startY >= by1 && startY <= by2) {
            const area = (bx2 - bx1) * (by2 - by1);
            if (area < minArea) {
              minArea = area;
              clickedIdx = i;
            }
          }
        }
      }
      if (clickedIdx !== null) {
        setSelectedBlockIndex(clickedIdx);
      }
    } else {
      const x1 = Math.max(0, Math.min(startX, currentX));
      const y1 = Math.max(0, Math.min(startY, currentY));
      const x2 = Math.min(canvas.width, Math.max(startX, currentX));
      const y2 = Math.min(canvas.height, Math.max(startY, currentY));
      if (x2 - x1 >= 8 && y2 - y1 >= 8) {
        setCustomSelection([x1, y1, x2, y2]);
      }
    }
  };

  // Recognize custom manually cropped area
  const handleScanCustomCrop = async (targetType: "math" | "text" | "chemistry") => {
    if (!customSelection || !imgRef.current) return;
    const [x1, y1, x2, y2] = customSelection;
    const w = Math.max(1, x2 - x1);
    const h = Math.max(1, y2 - y1);

    const tempCanvas = document.createElement("canvas");
    tempCanvas.width = w;
    tempCanvas.height = h;
    const ctx = tempCanvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(imgRef.current, x1, y1, w, h, 0, 0, w, h);
    const cropBase64 = tempCanvas.toDataURL("image/png");

    setIsRescanning(true);
    try {
      const mappedTarget = targetType === "chemistry" ? "chemistry" : targetType;
      const res = await fetch("/api/ocr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image: cropBase64, target_type: mappedTarget }),
      });
      if (!res.ok) throw new Error("Custom crop scan failed");
      const data: CropOcrResponse = await res.json();
      const btype = targetType === "chemistry" ? "chem_structure" : targetType;
      const rawLatex = data.latex || (data.blocks && data.blocks[0]?.latex) || (btype === "math" ? data.content : "") || "";
      const cleaned = cleanLatex(rawLatex);
      const newBlock: RecognizedBlock = {
        type: btype,
        content: targetType === "math" && cleaned ? `$$${cleaned}$$` : (data.content || ""),
        latex: cleaned || undefined,
        smiles: data.smiles,
        mol_graph: data.mol_graph,
        confidence: data.confidence || 0.95,
        bbox: [x1, y1, x2, y2],
        raw_crop_base64: cropBase64,
      };

      const updatedBlocks = [...currentBlocks, newBlock];
      updateDocBlocks(updatedBlocks);
      setSelectedBlockIndex(updatedBlocks.length - 1);
      setCustomSelection(null);
    } catch (err) {
      console.error("Custom crop failed:", err);
      setErrorMessage("Crop recognition failed: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setIsRescanning(false);
    }
  };

  // Block editing updates
  const updateSelectedBlock = (field: keyof RecognizedBlock, value: unknown) => {
    if (selectedBlockIndex === null || !docResult) return;

    const updatedBlocks = [...currentBlocks];
    updatedBlocks[selectedBlockIndex] = {
      ...updatedBlocks[selectedBlockIndex],
      [field]: value,
    };

    if (field === "latex" && updatedBlocks[selectedBlockIndex].type === "math") {
      updatedBlocks[selectedBlockIndex].content = `$$${value}$$`;
    }

    updateDocBlocks(updatedBlocks);
  };

  // Re-scan a specific region with a target recognizer
  const handleRescanCrop = async (targetType: RecognizedBlock["type"]) => {
    if (selectedBlockIndex === null || !docResult) return;
    const block = currentBlocks[selectedBlockIndex];
    let cropBase64 = block.raw_crop_base64;

    if (!cropBase64 && canvasRef.current && block.bbox) {
      const [x1, y1, x2, y2] = block.bbox;
      const w = Math.max(1, x2 - x1);
      const h = Math.max(1, y2 - y1);
      const tempCanvas = document.createElement("canvas");
      tempCanvas.width = w;
      tempCanvas.height = h;
      const ctx = tempCanvas.getContext("2d");
      if (ctx && imgRef.current) {
        ctx.drawImage(imgRef.current, x1, y1, w, h, 0, 0, w, h);
        cropBase64 = tempCanvas.toDataURL("image/png");
      }
    }

    if (!cropBase64 && imagePreviewUrl) {
      cropBase64 = imagePreviewUrl;
    }

    if (!cropBase64) return;

    setIsRescanning(true);
    try {
      const mappedTarget = targetType === "chem_structure" || targetType === "chem_formula" ? "chemistry" : targetType;
      const res = await fetch("/api/ocr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image: cropBase64, target_type: mappedTarget }),
      });
      if (!res.ok) throw new Error("Crop re-scan failed");
      const data: CropOcrResponse = await res.json();

      const rawLatex = data.latex || (data.blocks && data.blocks[0]?.latex) || (targetType === "math" ? data.content : currentBlocks[selectedBlockIndex]?.latex) || "";
      const newLatex = cleanLatex(rawLatex);
      const updatedBlocks = [...currentBlocks];
      updatedBlocks[selectedBlockIndex] = {
        ...updatedBlocks[selectedBlockIndex],
        type: targetType,
        latex: newLatex || undefined,
        content: targetType === "math" && newLatex ? `$$${newLatex}$$` : data.content,
        smiles: data.smiles,
        mol_graph: data.mol_graph,
        confidence: data.confidence || 0.94,
      };

      updateDocBlocks(updatedBlocks);
    } catch (err) {
      console.error("Rescan crop failed:", err);
    } finally {
      setIsRescanning(false);
    }
  };

  // Scan the entire uploaded image directly as a specific target type
  const handleScanEntireImageAs = async (targetType: "math" | "chemistry" | "text") => {
    if (!imagePreviewUrl) return;
    setIsProcessing(true);
    setErrorMessage(null);
    try {
      const res = await fetch("/api/ocr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image: imagePreviewUrl, target_type: targetType }),
      });
      if (!res.ok) throw new Error("Full image scan failed");
      const data: RecognizedBlock = await res.json();
      const btype = targetType === "chemistry" ? "chem_structure" : targetType;
      const singleBlock: RecognizedBlock = {
        type: btype,
        content: targetType === "math" && data.latex ? `$$${data.latex}$$` : (data.content || ""),
        latex: data.latex,
        smiles: data.smiles,
        mol_graph: data.mol_graph,
        confidence: data.confidence || 0.96,
        bbox: [0, 0, imgRef.current?.width || 400, imgRef.current?.height || 200],
        raw_crop_base64: imagePreviewUrl,
      };

      const markdown = targetType === "math" && singleBlock.latex
        ? `$$\n${singleBlock.latex}\n$$`
        : targetType === "chemistry" && singleBlock.smiles
        ? `**Chemical Structure (SMILES):** \`${singleBlock.smiles}\``
        : (singleBlock.content || "");

      const latexDoc = targetType === "math" && singleBlock.latex
        ? `\\begin{equation}\n${singleBlock.latex}\n\\end{equation}`
        : (singleBlock.latex || singleBlock.content || "");

      const pageObj = {
        page_number: 1,
        total_pages: 1,
        blocks: [singleBlock],
        markdown,
        latex: latexDoc,
        plain_text: singleBlock.latex || singleBlock.content || "",
      };

      setDocResult({
        ...pageObj,
        pages: [pageObj],
      });
      setSelectedBlockIndex(0);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Recognition failed";
      setErrorMessage(msg);
    } finally {
      setIsProcessing(false);
    }
  };

  // Insert into Equawrite WYSIWYG Editor (all pages by default, or single page)
  const handleInsertIntoEditor = (allPages: boolean = true) => {
    if (!onInsertIntoEditor || !docResult) return;

    const blocksToInsert: RecognizedBlock[] = [];
    if (allPages && docResult.pages && docResult.pages.length > 1) {
      for (const page of docResult.pages) {
        if (Array.isArray(page.blocks)) {
          blocksToInsert.push(...page.blocks);
        }
      }
    } else {
      blocksToInsert.push(...currentBlocks);
    }

    let htmlContent = "";
    for (const b of blocksToInsert) {
      if (b.type === "math" && b.latex) {
        const cleaned = cleanLatex(b.latex);
        htmlContent += `<p class="math-eq-display">{{ ${cleaned} }}</p>`;
      } else if (b.type === "chem_structure" && b.smiles) {
        htmlContent += `<p><strong>Chemical Structure (SMILES):</strong> <code>${b.smiles}</code></p>`;
      } else if (b.type === "chem_formula") {
        htmlContent += `<p>${b.content || b.latex}</p>`;
      } else if (b.content) {
        const formatted = autoDetectMathInText(b.content);
        const paras = formatted.split(/\r?\n\r?\n/).filter((p) => p.trim());
        if (paras.length > 0) {
          htmlContent += paras.map((p) => `<p>${p.replace(/\r?\n/g, "<br>")}</p>`).join("");
        } else {
          htmlContent += `<p>${formatted}</p>`;
        }
      } else if (b.latex) {
        const cleaned = cleanLatex(b.latex);
        htmlContent += `<p class="math-eq-display">{{ ${cleaned} }}</p>`;
      }
    }

    if (!htmlContent.trim()) {
      if (allPages && docResult.latex) {
        htmlContent = `<p class="math-eq-display">{{ ${cleanLatex(docResult.latex)} }}</p>`;
      } else if (activePageData?.latex) {
        htmlContent = `<p class="math-eq-display">{{ ${cleanLatex(activePageData.latex)} }}</p>`;
      }
    }

    onInsertIntoEditor(htmlContent);
    onClose();
  };

  const copyToClipboard = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    setCopiedStatus(label);
    setTimeout(() => setCopiedStatus(null), 2500);
  };

  // Insert only the currently selected equation/block directly into the editor
  const handleInsertSelectedEquation = () => {
    if (!onInsertIntoEditor || !selectedBlock) return;
    if (selectedBlock.type === "math" && selectedBlock.latex) {
      const cleaned = cleanLatex(selectedBlock.latex);
      onInsertIntoEditor(`<p class="math-eq-display">{{ ${cleaned} }}</p>`);
      onClose();
    } else if (selectedBlock.type === "chem_structure" && selectedBlock.smiles) {
      onInsertIntoEditor(`<p><strong>Chemical Structure (SMILES):</strong> <code>${selectedBlock.smiles}</code></p>`);
      onClose();
    } else if (selectedBlock.content) {
      const formatted = autoDetectMathInText(selectedBlock.content);
      onInsertIntoEditor(`<p>${formatted.replace(/\r?\n/g, "<br>")}</p>`);
      onClose();
    } else if (selectedBlock.latex) {
      const cleaned = cleanLatex(selectedBlock.latex);
      onInsertIntoEditor(`<p class="math-eq-display">{{ ${cleaned} }}</p>`);
      onClose();
    }
  };

  // Drag and drop event handlers
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const files = Array.from(e.dataTransfer.files);
      handleFilesUpload(files);
    }
  };

  // Load a quick sample image
  const loadSample = async (sampleType: "math" | "chem" | "mixed" | "reaction") => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    if (sampleType === "reaction") {
      canvas.width = 460;
      canvas.height = 140;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      ctx.fillStyle = "#000000";
      ctx.font = "bold 26px sans-serif";
      ctx.fillText("2H2 + O2 -> 2H2O", 50, 80);
    } else if (sampleType === "mixed") {

      canvas.width = 450;
      canvas.height = 400;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      ctx.fillStyle = "#000000";
      ctx.font = "bold 16px sans-serif";
      ctx.fillText("Calculate the derivative:", 30, 40);

      // Equation
      ctx.font = "20px serif";
      ctx.fillText("y = ", 80, 110);
      ctx.fillText("x² + 1", 130, 95);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(120, 105);
      ctx.lineTo(210, 105);
      ctx.stroke();
      ctx.fillText("x - 3", 135, 130);

      ctx.font = "bold 16px sans-serif";
      ctx.fillText("Produced compound formula:", 30, 200);

      ctx.font = "22px sans-serif";
      ctx.fillText("H2SO4", 120, 250);

      ctx.font = "bold 16px sans-serif";
      ctx.fillText("Structure with double bond:", 30, 310);
      ctx.fillText("C", 80, 360);
      ctx.beginPath();
      ctx.moveTo(105, 353);
      ctx.lineTo(175, 353);
      ctx.moveTo(105, 363);
      ctx.lineTo(175, 363);
      ctx.stroke();
      ctx.fillText("O", 185, 360);
    } else if (sampleType === "chem") {
      canvas.width = 380;
      canvas.height = 200;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      ctx.fillStyle = "#000000";
      ctx.font = "bold 24px sans-serif";
      ctx.fillText("C", 60, 110);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(90, 102);
      ctx.lineTo(170, 102);
      ctx.moveTo(90, 114);
      ctx.lineTo(170, 114);
      ctx.stroke();
      ctx.fillText("O", 185, 110);
    } else {
      canvas.width = 400;
      canvas.height = 180;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      ctx.fillStyle = "#000000";
      ctx.font = "italic 26px serif";
      ctx.fillText("y =", 40, 95);

      // Render fraction (x² + 1) / (x - 3)
      ctx.font = "italic 22px serif";
      ctx.fillText("x² + 1", 100, 78);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(90, 88);
      ctx.lineTo(190, 88);
      ctx.stroke();
      ctx.fillText("x - 3", 110, 118);
    }

    canvas.toBlob((blob) => {
      if (blob) {
        const file = new File([blob], `sample_${sampleType}.png`, { type: "image/png" });
        handleFileUpload(file);
      }
    });
  };

  if (!isOpen) return null;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 99999,
        backgroundColor: "rgba(15, 23, 42, 0.8)",
        backdropFilter: "blur(6px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "20px",
      }}
    >
      <div
        style={{
          width: "95vw",
          maxWidth: "1350px",
          height: "90vh",
          backgroundColor: "#1e293b",
          borderRadius: "14px",
          border: "1px solid #334155",
          boxShadow: "0 25px 50px -12px rgba(0, 0, 0, 0.5)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          color: "#f8fafc",
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: "14px 20px",
            backgroundColor: "#0f172a",
            borderBottom: "1px solid #334155",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <span style={{ fontSize: "1.4rem" }}>🔬</span>
            <div>
              <h2 style={{ fontSize: "1.1rem", fontWeight: 700, margin: 0, color: "#38bdf8" }}>
                Scientific Document & Image Recognition
              </h2>
              <p style={{ fontSize: "0.75rem", color: "#94a3b8", margin: 0 }}>
                Local AI OCR for Mixed Text, 2D Mathematics (pix2tex), & Chemistry (RDKit / Bonds)
              </p>
            </div>
          </div>

          {/* Header Action Buttons */}
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            {docResult && onInsertIntoEditor && (
              <>
                <button
                  onClick={() => handleInsertIntoEditor(true)}
                  style={{
                    backgroundColor: "#0284c7",
                    color: "#ffffff",
                    border: "none",
                    padding: "7px 16px",
                    borderRadius: "6px",
                    fontSize: "0.85rem",
                    fontWeight: 600,
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    gap: "6px",
                    boxShadow: "0 2px 4px rgba(2, 132, 199, 0.3)",
                  }}
                  title="Insert all equations and text into editor"
                >
                  <span>📥</span> {docResult.total_pages && docResult.total_pages > 1 ? `Insert All Pages (${docResult.total_pages})` : "Insert into Editor"}
                </button>
                {docResult.total_pages && docResult.total_pages > 1 && (
                  <button
                    onClick={() => handleInsertIntoEditor(false)}
                    style={{
                      backgroundColor: "rgba(2, 132, 199, 0.2)",
                      color: "#38bdf8",
                      border: "1px solid rgba(56, 189, 248, 0.4)",
                      padding: "7px 12px",
                      borderRadius: "6px",
                      fontSize: "0.82rem",
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                    title="Insert only current page into editor"
                  >
                    Page {currentPage + 1} Only
                  </button>
                )}
              </>
            )}
            <button
              onClick={onClose}
              style={{
                backgroundColor: "transparent",
                color: "#94a3b8",
                border: "none",
                fontSize: "1.2rem",
                cursor: "pointer",
                padding: "4px 8px",
                borderRadius: "4px",
              }}
              title="Close modal"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Toolbar & Quick Samples */}
        <div
          style={{
            padding: "10px 20px",
            backgroundColor: "#1e293b",
            borderBottom: "1px solid #334155",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "10px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <input
              type="file"
              ref={fileInputRef}
              onChange={(e) => {
                const files = Array.from(e.target.files || []);
                if (files.length > 0) handleFilesUpload(files);
              }}
              accept="image/*,application/pdf"
              multiple
              style={{ display: "none" }}
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              style={{
                backgroundColor: "#334155",
                color: "#f8fafc",
                border: "1px solid #475569",
                padding: "6px 14px",
                borderRadius: "6px",
                fontSize: "0.85rem",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              📁 Select Image(s) or PDF
            </button>

            <button
              onClick={startCamera}
              style={{
                backgroundColor: "rgba(16, 185, 129, 0.15)",
                color: "#34d399",
                border: "1px solid rgba(16, 185, 129, 0.4)",
                padding: "6px 14px",
                borderRadius: "6px",
                fontSize: "0.85rem",
                fontWeight: 600,
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                gap: "6px",
              }}
              title="Capture directly from device camera"
            >
              <span>📷</span> Camera Capture
            </button>

            <button
              onClick={() => setShowHistoryModal(true)}
              style={{
                backgroundColor: "#334155",
                color: "#94a3b8",
                border: "1px solid #475569",
                padding: "6px 12px",
                borderRadius: "6px",
                fontSize: "0.85rem",
                fontWeight: 600,
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                gap: "6px",
              }}
              title="View recent locally saved scans"
            >
              <span>🕒</span> Recent Scans ({scanHistory.length})
            </button>

            <span style={{ fontSize: "0.8rem", color: "#64748b" }}>or try samples:</span>
            <button
              onClick={() => loadSample("mixed")}
              style={{
                backgroundColor: "rgba(56, 189, 248, 0.1)",
                color: "#38bdf8",
                border: "1px solid rgba(56, 189, 248, 0.3)",
                padding: "5px 10px",
                borderRadius: "6px",
                fontSize: "0.8rem",
                cursor: "pointer",
              }}
            >
              Mixed Page
            </button>
            <button
              onClick={() => loadSample("reaction")}
              style={{
                backgroundColor: "rgba(16, 185, 129, 0.12)",
                color: "#34d399",
                border: "1px solid rgba(16, 185, 129, 0.3)",
                padding: "5px 10px",
                borderRadius: "6px",
                fontSize: "0.8rem",
                cursor: "pointer",
              }}
            >
              Chem Reaction (\ce)
            </button>
            <button
              onClick={() => loadSample("chem")}
              style={{
                backgroundColor: "rgba(168, 85, 247, 0.1)",
                color: "#c084fc",
                border: "1px solid rgba(168, 85, 247, 0.3)",
                padding: "5px 10px",
                borderRadius: "6px",
                fontSize: "0.8rem",
                cursor: "pointer",
              }}
            >
              Double Bond (C=O)
            </button>
            <button
              onClick={() => loadSample("math")}
              style={{
                backgroundColor: "rgba(245, 158, 11, 0.1)",
                color: "#fbbf24",
                border: "1px solid rgba(245, 158, 11, 0.3)",
                padding: "5px 10px",
                borderRadius: "6px",
                fontSize: "0.8rem",
                cursor: "pointer",
              }}
            >
              Math Formula
            </button>


            {imagePreviewUrl && (
              <div style={{ display: "flex", alignItems: "center", gap: "6px", marginLeft: "10px", borderLeft: "1px solid #475569", paddingLeft: "12px" }}>
                <span style={{ fontSize: "0.75rem", color: "#94a3b8" }}>Direct scan:</span>
                <button
                  onClick={() => handleScanEntireImageAs("math")}
                  disabled={isProcessing}
                  title="Recognize the entire image directly as a mathematical formula"
                  style={{
                    backgroundColor: "rgba(245, 158, 11, 0.15)",
                    color: "#fbbf24",
                    border: "1px solid rgba(245, 158, 11, 0.4)",
                    padding: "4px 8px",
                    borderRadius: "4px",
                    fontSize: "0.75rem",
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  📐 Full Math
                </button>
                <button
                  onClick={() => handleScanEntireImageAs("chemistry")}
                  disabled={isProcessing}
                  title="Recognize the entire image as a chemical structure/diagram"
                  style={{
                    backgroundColor: "rgba(168, 85, 247, 0.15)",
                    color: "#c084fc",
                    border: "1px solid rgba(168, 85, 247, 0.4)",
                    padding: "4px 8px",
                    borderRadius: "4px",
                    fontSize: "0.75rem",
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  🧪 Full Chemistry
                </button>
                <button
                  onClick={() => handleScanEntireImageAs("text")}
                  disabled={isProcessing}
                  title="Recognize the entire image as standard text"
                  style={{
                    backgroundColor: "rgba(59, 130, 246, 0.15)",
                    color: "#60a5fa",
                    border: "1px solid rgba(59, 130, 246, 0.4)",
                    padding: "4px 8px",
                    borderRadius: "4px",
                    fontSize: "0.75rem",
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  📄 Full Text
                </button>
              </div>
            )}
          </div>

          {/* Region Legend */}
          <div style={{ display: "flex", alignItems: "center", gap: "10px", fontSize: "0.75rem" }}>
            <span style={{ display: "flex", alignItems: "center", gap: "4px", color: "#60a5fa" }}>
              <span style={{ width: 10, height: 10, backgroundColor: "#3b82f6", borderRadius: 2 }} /> Text
            </span>
            <span style={{ display: "flex", alignItems: "center", gap: "4px", color: "#fbbf24" }}>
              <span style={{ width: 10, height: 10, backgroundColor: "#f59e0b", borderRadius: 2 }} /> Math
            </span>
            <span style={{ display: "flex", alignItems: "center", gap: "4px", color: "#c084fc" }}>
              <span style={{ width: 10, height: 10, backgroundColor: "#a855f7", borderRadius: 2 }} /> Chem Structure
            </span>
            <span style={{ display: "flex", alignItems: "center", gap: "4px", color: "#34d399" }}>
              <span style={{ width: 10, height: 10, backgroundColor: "#10b981", borderRadius: 2 }} /> Chem Formula
            </span>
          </div>
        </div>

        {/* Main Body Layout */}
        <div style={{ flex: 1, minHeight: 0, display: "flex", overflow: "hidden" }}>
          {/* Left Column: Image Canvas Viewer */}
          <div
            style={{
              flex: "1 1 50%",
              backgroundColor: "#090d16",
              display: "flex",
              flexDirection: "column",
              borderRight: "1px solid #334155",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                padding: "8px 16px",
                backgroundColor: "#0f172a",
                borderBottom: "1px solid #1e293b",
                fontSize: "0.8rem",
                color: "#94a3b8",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <span>🖼️ Document Canvas (Click box to inspect, or drag rectangle to crop equation)</span>
              {docResult?.total_pages && docResult.total_pages > 1 && (
                <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                  <button
                    disabled={currentPage <= 0}
                    onClick={() => setCurrentPage((p) => Math.max(0, p - 1))}
                    style={{ padding: "2px 8px", cursor: "pointer" }}
                  >
                    ◀
                  </button>
                  <span>
                    Page {currentPage + 1} of {docResult.total_pages}
                  </span>
                  <button
                    disabled={currentPage >= docResult.total_pages - 1}
                    onClick={() => setCurrentPage((p) => Math.min(docResult.total_pages - 1, p + 1))}
                    style={{ padding: "2px 8px", cursor: "pointer" }}
                  >
                    ▶
                  </button>
                </div>
              )}
            </div>

            <div
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              style={{
                flex: 1,
                overflow: "auto",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: "20px",
                position: "relative",
                backgroundColor: isDragOver ? "rgba(56, 189, 248, 0.05)" : "transparent",
                transition: "background-color 0.2s ease",
              }}
            >
              {isProcessing && (
                <div
                  style={{
                    position: "absolute",
                    inset: 0,
                    backgroundColor: "rgba(15, 23, 42, 0.7)",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    zIndex: 20,
                    gap: "14px",
                  }}
                >
                  <div
                    style={{
                      width: 45,
                      height: 45,
                      border: "4px solid #38bdf8",
                      borderTopColor: "transparent",
                      borderRadius: "50%",
                      animation: "spin 1s linear infinite",
                    }}
                  />
                  <p style={{ fontWeight: 600, color: "#38bdf8", fontSize: "0.95rem" }}>
                    Analyzing Layout & Running Local AI Models...
                  </p>
                </div>
              )}

              {errorMessage && (
                <div
                  style={{
                    padding: "16px 20px",
                    backgroundColor: "#7f1d1d",
                    color: "#fecaca",
                    borderRadius: "8px",
                    maxWidth: "80%",
                  }}
                >
                  <strong>Error:</strong> {errorMessage}
                </div>
              )}

              {imagePreviewUrl ? (
                <div style={{ position: "relative", display: "flex", flexDirection: "column", alignItems: "center", maxWidth: "100%", maxHeight: "100%" }}>
                  {customSelection && (
                    <div
                      style={{
                        position: "sticky",
                        top: 0,
                        zIndex: 30,
                        display: "flex",
                        alignItems: "center",
                        gap: "8px",
                        background: "#090d16",
                        border: "1px solid #0284c7",
                        padding: "8px 14px",
                        borderRadius: "8px",
                        boxShadow: "0 8px 24px rgba(0,0,0,0.7)",
                        marginBottom: "12px",
                      }}
                    >
                      <span style={{ fontSize: "0.85rem", color: "#38bdf8", fontWeight: 600 }}>
                        📐 Crop Selection ({customSelection[2] - customSelection[0]}×{customSelection[3] - customSelection[1]}px):
                      </span>
                      <button
                        onClick={() => handleScanCustomCrop("math")}
                        disabled={isRescanning}
                        style={{
                          background: "linear-gradient(135deg, #0284c7, #2563eb)",
                          color: "#fff",
                          border: "none",
                          padding: "6px 14px",
                          borderRadius: "6px",
                          fontSize: "0.85rem",
                          fontWeight: 600,
                          cursor: "pointer",
                          display: "flex",
                          alignItems: "center",
                          gap: "4px",
                          boxShadow: "0 2px 8px rgba(2,132,199,0.4)"
                        }}
                      >
                        {isRescanning ? "Scanning..." : "📐 Scan as Math"}
                      </button>
                      <button
                        onClick={() => handleScanCustomCrop("text")}
                        disabled={isRescanning}
                        style={{
                          background: "#1e293b",
                          color: "#f1f5f9",
                          border: "1px solid #475569",
                          padding: "6px 12px",
                          borderRadius: "6px",
                          fontSize: "0.85rem",
                          cursor: "pointer"
                        }}
                      >
                        📝 Scan as Text
                      </button>
                      <button
                        onClick={() => handleScanCustomCrop("chemistry")}
                        disabled={isRescanning}
                        style={{
                          background: "#1e293b",
                          color: "#f1f5f9",
                          border: "1px solid #475569",
                          padding: "6px 12px",
                          borderRadius: "6px",
                          fontSize: "0.85rem",
                          cursor: "pointer"
                        }}
                      >
                        ⚗️ Chemistry
                      </button>
                      <button
                        onClick={() => setCustomSelection(null)}
                        style={{
                          background: "transparent",
                          color: "#94a3b8",
                          border: "none",
                          fontSize: "0.85rem",
                          cursor: "pointer",
                          marginLeft: "6px",
                          padding: "4px 8px",
                        }}
                      >
                        ✕ Cancel
                      </button>
                    </div>
                  )}
                  <canvas
                    ref={canvasRef}
                    onMouseDown={handleMouseDown}
                    onMouseMove={handleMouseMove}
                    onMouseUp={handleMouseUp}
                    style={{
                      maxWidth: "100%",
                      maxHeight: "100%",
                      objectFit: "contain",
                      cursor: "crosshair",
                      boxShadow: "0 10px 25px rgba(0,0,0,0.5)",
                      borderRadius: "4px",
                    }}
                  />
                </div>
              ) : (
                !isProcessing && (
                  <div
                    onClick={() => fileInputRef.current?.click()}
                    style={{
                      border: isDragOver ? "2px dashed #38bdf8" : "2px dashed #475569",
                      backgroundColor: isDragOver ? "rgba(56, 189, 248, 0.08)" : "transparent",
                      borderRadius: "14px",
                      padding: "44px 30px",
                      textAlign: "center",
                      cursor: "pointer",
                      color: "#94a3b8",
                      maxWidth: "440px",
                      transition: "all 0.2s ease",
                    }}
                  >
                    <div style={{ fontSize: "2.8rem", marginBottom: "12px" }}>📸</div>
                    <p style={{ fontWeight: 700, color: "#f1f5f9", marginBottom: "6px", fontSize: "1.05rem" }}>
                      Upload, Drag & Drop, or Paste (Ctrl+V)
                    </p>
                    <p style={{ fontSize: "0.85rem", color: "#38bdf8", marginBottom: "8px", fontWeight: 600 }}>
                      Screenshots, Math Images & Scientific PDFs
                    </p>
                    <p style={{ fontSize: "0.75rem", color: "#64748b", margin: 0 }}>
                      Automatic 2D equation recognition converts formulas directly to clean LaTeX
                    </p>
                  </div>
                )
              )}
            </div>
          </div>

          {/* Right Column: Region Inspector & Output Tabs */}
          <div
            style={{
              flex: "1 1 50%",
              backgroundColor: "#1e293b",
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
            }}
          >
            {/* Tab Navigation */}
            <div
              style={{
                display: "flex",
                backgroundColor: "#0f172a",
                borderBottom: "1px solid #334155",
              }}
            >
              {[
                { id: "document", label: "Structured Document" },
                { id: "markdown", label: "Markdown" },
                { id: "latex", label: "LaTeX" },
                { id: "json", label: "JSON Blocks" },
                { id: "chemistry", label: "Chemistry / SMILES" },
              ].map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setActiveExportTab(tab.id as "document" | "markdown" | "latex" | "json" | "chemistry")}
                  style={{
                    padding: "10px 16px",
                    backgroundColor: activeExportTab === tab.id ? "#1e293b" : "transparent",
                    color: activeExportTab === tab.id ? "#38bdf8" : "#94a3b8",
                    border: "none",
                    borderBottom: activeExportTab === tab.id ? "2px solid #38bdf8" : "none",
                    fontWeight: 600,
                    fontSize: "0.85rem",
                    cursor: "pointer",
                    transition: "all 0.15s ease",
                  }}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Tab Contents */}
            <div style={{ flex: 1, overflowY: "auto", padding: "16px" }}>
              {/* Overall Document Quality & Warnings Banner */}
              {docResult && (
                <div style={{ marginBottom: "14px" }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "10px",
                      padding: "8px 12px",
                      backgroundColor: "#0f172a",
                      borderRadius: "6px",
                      border: "1px solid #334155",
                      marginBottom: docResult.warnings && docResult.warnings.length > 0 ? "8px" : "0",
                    }}
                  >
                    <span style={{ fontSize: "0.75rem", color: "#94a3b8", fontWeight: 600 }}>
                      Quality / Confidence:
                    </span>
                    <div style={{ flex: 1, backgroundColor: "#1e293b", height: "8px", borderRadius: "4px", overflow: "hidden" }}>
                      <div
                        style={{
                          width: `${Math.round((docResult.confidence ?? 0.85) * 100)}%`,
                          height: "100%",
                          backgroundColor:
                            (docResult.confidence ?? 0.85) >= 0.8
                              ? "#10b981"
                              : (docResult.confidence ?? 0.85) >= 0.65
                              ? "#f59e0b"
                              : "#ef4444",
                          transition: "width 0.3s ease",
                        }}
                      />
                    </div>
                    <span
                      style={{
                        fontSize: "0.75rem",
                        fontWeight: 700,
                        color:
                          (docResult.confidence ?? 0.85) >= 0.8
                            ? "#34d399"
                            : (docResult.confidence ?? 0.85) >= 0.65
                            ? "#fbbf24"
                            : "#f87171",
                      }}
                    >
                      {Math.round((docResult.confidence ?? 0.85) * 100)}%
                    </span>
                    {docResult.type && (
                      <span
                        style={{
                          fontSize: "0.7rem",
                          backgroundColor: "rgba(56, 189, 248, 0.15)",
                          color: "#38bdf8",
                          padding: "2px 8px",
                          borderRadius: "4px",
                          border: "1px solid rgba(56, 189, 248, 0.3)",
                          textTransform: "uppercase",
                          fontWeight: 700,
                        }}
                      >
                        {docResult.type}
                      </span>
                    )}
                  </div>

                  {docResult.warnings && docResult.warnings.length > 0 && (
                    <div
                      style={{
                        backgroundColor: "rgba(245, 158, 11, 0.12)",
                        border: "1px solid rgba(245, 158, 11, 0.4)",
                        borderRadius: "6px",
                        padding: "8px 12px",
                        display: "flex",
                        flexDirection: "column",
                        gap: "4px",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: "6px", color: "#fbbf24", fontWeight: 600, fontSize: "0.78rem" }}>
                        <span>⚠️</span> Scanner Warnings / Auto-adjustments:
                      </div>
                      {docResult.warnings.map((w, i) => (
                        <div key={i} style={{ fontSize: "0.72rem", color: "#fef3c7" }}>
                          • {w}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {activeExportTab === "document" && (
                <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
                  {/* Selected Region Editor Card */}
                  {selectedBlock ? (
                    <div
                      style={{
                        backgroundColor: "#0f172a",
                        borderRadius: "8px",
                        border: "1px solid #334155",
                        padding: "16px",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          marginBottom: "12px",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                          <span
                            style={{
                              backgroundColor: (REGION_COLORS[selectedBlock.type] || REGION_COLORS.unknown).badge,
                              color: (REGION_COLORS[selectedBlock.type] || REGION_COLORS.unknown).text,
                              padding: "2px 8px",
                              borderRadius: "4px",
                              fontWeight: 700,
                              fontSize: "0.75rem",
                              textTransform: "uppercase",
                            }}
                          >
                            {selectedBlock.type}
                          </span>
                          <span
                            style={{
                              fontSize: "0.75rem",
                              color: selectedBlock.confidence >= 0.85 ? "#34d399" : selectedBlock.confidence >= 0.7 ? "#fbbf24" : "#f87171",
                              fontWeight: 600,
                            }}
                          >
                            Confidence: {Math.round(selectedBlock.confidence * 100)}%
                            {selectedBlock.confidence < 0.75 && " ⚠️ (Review advised)"}
                          </span>
                        </div>

                        {/* Type Switcher & Re-scan */}
                        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                          <select
                            value={selectedBlock.type}
                            onChange={(e) => {
                              const newType = e.target.value as "math" | "chem_structure" | "chem_formula" | "text" | "table";
                              updateSelectedBlock("type", newType);
                              handleRescanCrop(newType);
                            }}
                            style={{
                              backgroundColor: "#1e293b",
                              color: "#f8fafc",
                              border: "1px solid #475569",
                              padding: "4px 8px",
                              borderRadius: "4px",
                              fontSize: "0.75rem",
                              cursor: "pointer",
                            }}
                          >
                            <option value="math">Mathematics</option>
                            <option value="chem_structure">Chem Structure</option>
                            <option value="chem_formula">Chem Formula</option>
                            <option value="text">Normal Text</option>
                            <option value="table">Table</option>
                          </select>
                          <button
                            onClick={() => handleRescanCrop(selectedBlock.type)}
                            disabled={isRescanning}
                            style={{
                              backgroundColor: "#334155",
                              color: "#38bdf8",
                              border: "1px solid #475569",
                              padding: "4px 8px",
                              borderRadius: "4px",
                              fontSize: "0.75rem",
                              cursor: "pointer",
                              display: "flex",
                              alignItems: "center",
                              gap: "4px",
                            }}
                            title="Re-run AI recognition on this cropped region"
                          >
                            <span>{isRescanning ? "⏳" : "🔄"}</span>
                            {isRescanning ? "Re-scanning..." : "Re-scan Region"}
                          </button>
                        </div>
                      </div>

                      {/* Region Crop Preview if available */}
                      {selectedBlock.raw_crop_base64 && (
                        <div style={{ marginBottom: "12px" }}>
                          <span style={{ fontSize: "0.7rem", color: "#94a3b8", display: "block", marginBottom: "4px" }}>
                            Original Crop:
                          </span>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={selectedBlock.raw_crop_base64}
                            alt="Crop preview"
                            style={{
                              maxHeight: "100px",
                              borderRadius: "4px",
                              border: "1px solid #334155",
                              backgroundColor: "#ffffff",
                              padding: "2px",
                            }}
                          />
                        </div>
                      )}

                      {/* Math Specific Live Editor */}
                      {selectedBlock.type === "math" && (
                        <div>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px", flexWrap: "wrap", gap: "6px" }}>
                            <label style={{ fontSize: "0.75rem", color: "#94a3b8", fontWeight: 600 }}>
                              LaTeX Equation (Editable):
                            </label>
                            <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
                              <CopyButtonGroup
                                latex={selectedBlock.latex || ""}
                                idPrefix="selected_math"
                                copiedStatus={copiedStatus}
                                onCopy={copyToClipboard}
                              />
                              {onInsertIntoEditor && (
                                <button
                                  onClick={handleInsertSelectedEquation}
                                  style={{
                                    backgroundColor: "#0284c7",
                                    color: "#ffffff",
                                    border: "none",
                                    padding: "3px 10px",
                                    borderRadius: "4px",
                                    fontSize: "0.72rem",
                                    fontWeight: 600,
                                    cursor: "pointer",
                                    display: "flex",
                                    alignItems: "center",
                                    gap: "4px",
                                    boxShadow: "0 2px 4px rgba(2, 132, 199, 0.3)",
                                  }}
                                  title="Insert this equation into the editor at cursor position"
                                >
                                  📥 Insert Equation
                                </button>
                              )}
                            </div>
                          </div>
                          <textarea
                            value={selectedBlock.latex || ""}
                            onChange={(e) => updateSelectedBlock("latex", e.target.value)}
                            rows={3}
                            placeholder="Type or edit LaTeX formula..."
                            style={{
                              width: "100%",
                              backgroundColor: "#0f172a",
                              color: "#38bdf8",
                              border: "1px solid #475569",
                              borderRadius: "6px",
                              padding: "10px",
                              fontFamily: "monospace",
                              fontSize: "0.85rem",
                              resize: "vertical",
                              marginBottom: "10px",
                            }}
                          />
                          <div
                            style={{
                              backgroundColor: "#ffffff",
                              color: "#0f172a",
                              padding: "14px",
                              borderRadius: "6px",
                              minHeight: "55px",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              border: "1px solid #e2e8f0",
                              overflowX: "auto",
                            }}
                          >
                            <KatexRenderer content={`$$${selectedBlock.latex || ""}$$`} />
                          </div>
                        </div>
                      )}

                      {/* Chemistry Structure Specific Live Editor */}
                      {selectedBlock.type === "chem_structure" && (
                        <div>
                          <label style={{ fontSize: "0.75rem", color: "#94a3b8", display: "block", marginBottom: "4px" }}>
                            SMILES Representation (Editable):
                          </label>
                          <input
                            type="text"
                            value={selectedBlock.smiles || ""}
                            onChange={(e) => updateSelectedBlock("smiles", e.target.value)}
                            style={{
                              width: "100%",
                              backgroundColor: "#1e293b",
                              color: "#c084fc",
                              border: "1px solid #475569",
                              borderRadius: "6px",
                              padding: "8px",
                              fontFamily: "monospace",
                              fontSize: "0.85rem",
                              marginBottom: "10px",
                            }}
                          />
                          {selectedBlock.mol_graph && (
                            <div style={{ fontSize: "0.75rem", color: "#cbd5e1" }}>
                              <strong>Molecular Graph:</strong> {selectedBlock.mol_graph.atoms?.length || 0} atoms,{" "}
                              {selectedBlock.mol_graph.bonds?.length || 0} bonds detected.
                            </div>
                          )}
                        </div>
                      )}

                      {/* Chemical Formula Editor */}
                      {selectedBlock.type === "chem_formula" && (
                        <div>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px", flexWrap: "wrap", gap: "6px" }}>
                            <label style={{ fontSize: "0.75rem", color: "#94a3b8", display: "block" }}>
                              Formula / Reaction Text (Editable):
                            </label>
                            {selectedBlock.latex && (
                              <CopyButtonGroup
                                latex={selectedBlock.latex}
                                plainText={selectedBlock.content}
                                idPrefix="selected_chem"
                                copiedStatus={copiedStatus}
                                onCopy={copyToClipboard}
                              />
                            )}
                          </div>
                          <input
                            type="text"
                            value={selectedBlock.content || ""}
                            onChange={(e) => updateSelectedBlock("content", e.target.value)}
                            style={{
                              width: "100%",
                              backgroundColor: "#1e293b",
                              color: "#34d399",
                              border: "1px solid #475569",
                              borderRadius: "6px",
                              padding: "8px",
                              fontSize: "0.85rem",
                              marginBottom: "10px",
                            }}
                          />
                          {selectedBlock.latex && (
                            <div
                              style={{
                                backgroundColor: "#ffffff",
                                color: "#0f172a",
                                padding: "8px 12px",
                                borderRadius: "6px",
                              }}
                            >
                              <KatexRenderer content={`$$${selectedBlock.latex}$$`} />
                            </div>
                          )}
                        </div>
                      )}

                      {/* Text / Table Editor */}
                      {["text", "table", "diagram", "unknown"].includes(selectedBlock.type) && (
                        <div>
                          <label style={{ fontSize: "0.75rem", color: "#94a3b8", display: "block", marginBottom: "4px" }}>
                            Recognized Text (Editable):
                          </label>
                          <textarea
                            value={selectedBlock.content || ""}
                            onChange={(e) => updateSelectedBlock("content", e.target.value)}
                            rows={4}
                            style={{
                              width: "100%",
                              backgroundColor: "#1e293b",
                              color: "#f8fafc",
                              border: "1px solid #475569",
                              borderRadius: "6px",
                              padding: "8px",
                              fontSize: "0.85rem",
                              resize: "vertical",
                            }}
                          />
                        </div>
                      )}
                    </div>
                  ) : (
                    <div style={{ textAlign: "center", color: "#94a3b8", padding: "20px" }}>
                      Select a region on the canvas or block list below to inspect and edit.
                    </div>
                  )}

                  {/* Document Sequential Blocks Flow */}
                  <div>
                    <h3 style={{ fontSize: "0.9rem", color: "#94a3b8", marginBottom: "10px" }}>
                      Reconstructed Sequential Document Blocks:
                    </h3>
                    <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                      {currentBlocks.map((block, idx) => {
                        const isSelected = idx === selectedBlockIndex;
                        return (
                          <div
                            key={idx}
                            onClick={() => setSelectedBlockIndex(idx)}
                            style={{
                              backgroundColor: isSelected ? "#0f172a" : "#1e293b",
                              border: isSelected ? "2px solid #0284c7" : "1px solid #334155",
                              borderRadius: "6px",
                              padding: "10px",
                              cursor: "pointer",
                              display: "flex",
                              alignItems: "center",
                              gap: "10px",
                              transition: "all 0.15s ease",
                            }}
                          >
                            <span
                              style={{
                                backgroundColor: (REGION_COLORS[block.type] || REGION_COLORS.unknown).badge,
                                color: (REGION_COLORS[block.type] || REGION_COLORS.unknown).text,
                                padding: "2px 6px",
                                borderRadius: "4px",
                                fontSize: "0.7rem",
                                fontWeight: 700,
                              }}
                            >
                              {block.type}
                            </span>
                            <div style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {block.type === "math" ? (
                                <span style={{ fontFamily: "monospace", color: "#38bdf8" }}>{block.latex}</span>
                              ) : block.type === "chem_structure" ? (
                                <span style={{ fontFamily: "monospace", color: "#c084fc" }}>SMILES: {block.smiles}</span>
                              ) : (
                                <span>{block.content}</span>
                              )}
                            </div>
                            <span style={{ fontSize: "0.75rem", color: "#64748b" }}>
                              {Math.round(block.confidence * 100)}%
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {activeExportTab === "markdown" && (
                <div>
                  <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: "8px" }}>
                    <button
                      onClick={() => copyToClipboard(docResult?.markdown || "", "Markdown")}
                      style={{
                        backgroundColor: "#334155",
                        color: "#f8fafc",
                        border: "none",
                        padding: "5px 12px",
                        borderRadius: "4px",
                        fontSize: "0.75rem",
                        cursor: "pointer",
                      }}
                    >
                      {copiedStatus === "Markdown" ? "✓ Copied!" : "📋 Copy Markdown"}
                    </button>
                  </div>
                  <pre
                    style={{
                      backgroundColor: "#0f172a",
                      color: "#38bdf8",
                      padding: "14px",
                      borderRadius: "6px",
                      fontFamily: "monospace",
                      fontSize: "0.8rem",
                      whiteSpace: "pre-wrap",
                      overflowX: "auto",
                    }}
                  >
                    {docResult?.markdown || "No markdown generated yet"}
                  </pre>
                </div>
              )}

              {activeExportTab === "latex" && (
                <div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px", flexWrap: "wrap", gap: "6px" }}>
                    <span style={{ fontSize: "0.8rem", color: "#94a3b8" }}>Full Document LaTeX Output:</span>
                    <CopyButtonGroup
                      latex={docResult?.latex || compositeLatex || ""}
                      plainText={docResult?.plain_text}
                      idPrefix="doc_latex"
                      copiedStatus={copiedStatus}
                      onCopy={copyToClipboard}
                    />
                  </div>
                  <pre
                    style={{
                      backgroundColor: "#0f172a",
                      color: "#f59e0b",
                      padding: "14px",
                      borderRadius: "6px",
                      fontFamily: "monospace",
                      fontSize: "0.8rem",
                      whiteSpace: "pre-wrap",
                      overflowX: "auto",
                    }}
                  >
                    {docResult?.latex || "No LaTeX generated yet"}
                  </pre>
                </div>
              )}

              {activeExportTab === "json" && (
                <div>
                  <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: "8px" }}>
                    <button
                      onClick={() => copyToClipboard(JSON.stringify(docResult, null, 2), "JSON")}
                      style={{
                        backgroundColor: "#334155",
                        color: "#f8fafc",
                        border: "none",
                        padding: "5px 12px",
                        borderRadius: "4px",
                        fontSize: "0.75rem",
                        cursor: "pointer",
                      }}
                    >
                      {copiedStatus === "JSON" ? "✓ Copied!" : "📋 Copy JSON"}
                    </button>
                  </div>
                  <pre
                    style={{
                      backgroundColor: "#0f172a",
                      color: "#34d399",
                      padding: "14px",
                      borderRadius: "6px",
                      fontFamily: "monospace",
                      fontSize: "0.75rem",
                      whiteSpace: "pre-wrap",
                      overflowX: "auto",
                    }}
                  >
                    {JSON.stringify(docResult, null, 2)}
                  </pre>
                </div>
              )}

              {activeExportTab === "chemistry" && (
                <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                  <h4 style={{ fontSize: "0.85rem", color: "#c084fc", margin: 0 }}>
                    Detected Chemical Structures & Formulas:
                  </h4>
                  {currentBlocks
                    .filter((b) => b.type === "chem_structure" || b.type === "chem_formula")
                    .map((chemBlock, idx) => (
                      <div
                        key={idx}
                        style={{
                          backgroundColor: "#0f172a",
                          borderRadius: "6px",
                          border: "1px solid #334155",
                          padding: "12px",
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "6px" }}>
                          <span style={{ fontWeight: 600, color: "#a855f7" }}>
                            {chemBlock.type === "chem_structure" ? "Molecular Structure" : "Formula"}: {chemBlock.content}
                          </span>
                          {chemBlock.smiles && (
                            <button
                              onClick={() => copyToClipboard(chemBlock.smiles || "", `SMILES_${idx}`)}
                              style={{
                                backgroundColor: "#334155",
                                color: "#f8fafc",
                                border: "none",
                                padding: "2px 8px",
                                borderRadius: "4px",
                                fontSize: "0.7rem",
                                cursor: "pointer",
                              }}
                            >
                              {copiedStatus === `SMILES_${idx}` ? "✓ Copied" : "Copy SMILES"}
                            </button>
                          )}
                        </div>
                        {chemBlock.smiles && (
                          <div style={{ fontSize: "0.8rem", fontFamily: "monospace", color: "#e2e8f0" }}>
                            SMILES: <code>{chemBlock.smiles}</code>
                          </div>
                        )}
                        {chemBlock.mol_block && (
                          <details style={{ marginTop: "6px", fontSize: "0.75rem", color: "#94a3b8" }}>
                            <summary style={{ cursor: "pointer" }}>View MDL MOL Block</summary>
                            <pre
                              style={{
                                backgroundColor: "#1e293b",
                                padding: "8px",
                                borderRadius: "4px",
                                marginTop: "4px",
                                whiteSpace: "pre-wrap",
                              }}
                            >
                              {chemBlock.mol_block}
                            </pre>
                          </details>
                        )}
                      </div>
                    ))}
                  {currentBlocks.filter((b) => b.type === "chem_structure" || b.type === "chem_formula").length === 0 && (
                    <div style={{ color: "#64748b", fontSize: "0.85rem" }}>
                      No chemical structures or formulas detected on this page.
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* WebRTC Camera Live Capture Modal Overlay */}
      {isCameraActive && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            backgroundColor: "rgba(0, 0, 0, 0.85)",
            backdropFilter: "blur(6px)",
            zIndex: 1000,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            padding: "20px",
          }}
        >
          <div
            style={{
              backgroundColor: "#0f172a",
              borderRadius: "12px",
              border: "1px solid #334155",
              padding: "20px",
              maxWidth: "640px",
              width: "100%",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              boxShadow: "0 20px 25px -5px rgba(0, 0, 0, 0.5)",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", width: "100%", marginBottom: "14px" }}>
              <h3 style={{ margin: 0, color: "#f8fafc", fontSize: "1.1rem", display: "flex", alignItems: "center", gap: "8px" }}>
                <span>📷</span> Live Camera Equation Capture
              </h3>
              <button
                onClick={stopCamera}
                style={{
                  backgroundColor: "transparent",
                  border: "none",
                  color: "#94a3b8",
                  fontSize: "1.2rem",
                  cursor: "pointer",
                }}
              >
                ✕
              </button>
            </div>

            <div
              style={{
                width: "100%",
                height: "380px",
                backgroundColor: "#000",
                borderRadius: "8px",
                overflow: "hidden",
                position: "relative",
                display: "flex",
                justifyContent: "center",
                alignItems: "center",
              }}
            >
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                style={{ width: "100%", height: "100%", objectFit: "cover" }}
              />
              {/* Reticle / targeting frame */}
              <div
                style={{
                  position: "absolute",
                  inset: "15%",
                  border: "2px dashed rgba(56, 189, 248, 0.7)",
                  borderRadius: "8px",
                  pointerEvents: "none",
                  boxShadow: "0 0 0 9999px rgba(0, 0, 0, 0.35)",
                }}
              />
            </div>

            <div style={{ display: "flex", gap: "12px", marginTop: "18px" }}>
              <button
                onClick={captureCameraPhoto}
                style={{
                  backgroundColor: "#0284c7",
                  color: "#ffffff",
                  border: "none",
                  padding: "10px 22px",
                  borderRadius: "8px",
                  fontSize: "0.95rem",
                  fontWeight: 600,
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  boxShadow: "0 4px 6px -1px rgba(2, 132, 199, 0.4)",
                }}
              >
                <span>📸</span> Capture & Scan
              </button>
              <button
                onClick={stopCamera}
                style={{
                  backgroundColor: "#334155",
                  color: "#f8fafc",
                  border: "none",
                  padding: "10px 18px",
                  borderRadius: "8px",
                  fontSize: "0.95rem",
                  cursor: "pointer",
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Recent Scans History Modal Overlay */}
      {showHistoryModal && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            backgroundColor: "rgba(0, 0, 0, 0.8)",
            backdropFilter: "blur(4px)",
            zIndex: 1000,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "20px",
          }}
        >
          <div
            style={{
              backgroundColor: "#0f172a",
              borderRadius: "12px",
              border: "1px solid #334155",
              padding: "20px",
              maxWidth: "680px",
              width: "100%",
              maxHeight: "80vh",
              display: "flex",
              flexDirection: "column",
              boxShadow: "0 20px 25px -5px rgba(0, 0, 0, 0.5)",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
              <h3 style={{ margin: 0, color: "#f8fafc", fontSize: "1.1rem", display: "flex", alignItems: "center", gap: "8px" }}>
                <span>🕒</span> Recent Scans History ({scanHistory.length})
              </h3>
              <div style={{ display: "flex", gap: "8px" }}>
                {scanHistory.length > 0 && (
                  <button
                    onClick={clearScanHistory}
                    style={{
                      backgroundColor: "rgba(239, 68, 68, 0.15)",
                      color: "#f87171",
                      border: "1px solid rgba(239, 68, 68, 0.3)",
                      padding: "4px 10px",
                      borderRadius: "6px",
                      fontSize: "0.75rem",
                      cursor: "pointer",
                    }}
                  >
                    Clear History
                  </button>
                )}
                <button
                  onClick={() => setShowHistoryModal(false)}
                  style={{
                    backgroundColor: "transparent",
                    border: "none",
                    color: "#94a3b8",
                    fontSize: "1.2rem",
                    cursor: "pointer",
                  }}
                >
                  ✕
                </button>
              </div>
            </div>

            <div style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: "10px", paddingRight: "4px" }}>
              {scanHistory.length === 0 ? (
                <div style={{ textAlign: "center", color: "#64748b", padding: "30px" }}>
                  No recent scans saved yet. New scans will automatically appear here.
                </div>
              ) : (
                scanHistory.map((item) => (
                  <div
                    key={item.id}
                    style={{
                      backgroundColor: "#1e293b",
                      borderRadius: "8px",
                      border: "1px solid #334155",
                      padding: "12px",
                      display: "flex",
                      gap: "12px",
                      alignItems: "center",
                    }}
                  >
                    {item.thumbnail && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={item.thumbnail}
                        alt="Scan thumbnail"
                        style={{
                          width: "56px",
                          height: "56px",
                          objectFit: "cover",
                          borderRadius: "4px",
                          border: "1px solid #475569",
                          backgroundColor: "#ffffff",
                        }}
                      />
                    )}
                    <div style={{ flex: 1, overflow: "hidden" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px" }}>
                        <span
                          style={{
                            fontSize: "0.7rem",
                            fontWeight: 700,
                            color: "#38bdf8",
                            backgroundColor: "rgba(56, 189, 248, 0.15)",
                            padding: "2px 6px",
                            borderRadius: "4px",
                            textTransform: "uppercase",
                          }}
                        >
                          {item.type} ({Math.round(item.confidence * 100)}%)
                        </span>
                        <span style={{ fontSize: "0.7rem", color: "#64748b" }}>
                          {new Date(item.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                        </span>
                      </div>
                      <div
                        style={{
                          fontFamily: "monospace",
                          fontSize: "0.8rem",
                          color: "#f1f5f9",
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {item.latex}
                      </div>
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                      <button
                        onClick={() => {
                          copyToClipboard(item.latex, `history_${item.id}`);
                        }}
                        style={{
                          backgroundColor: "#0284c7",
                          color: "#ffffff",
                          border: "none",
                          padding: "4px 10px",
                          borderRadius: "4px",
                          fontSize: "0.75rem",
                          cursor: "pointer",
                          fontWeight: 600,
                        }}
                      >
                        {copiedStatus === `history_${item.id}` ? "✓" : "Copy"}
                      </button>
                      {onInsertIntoEditor && (
                        <button
                          onClick={() => {
                            const cleaned = cleanLatex(item.latex);
                            onInsertIntoEditor(`<p class="math-eq-display">{{ ${cleaned} }}</p>`);
                            setShowHistoryModal(false);
                            onClose();
                          }}
                          style={{
                            backgroundColor: "#334155",
                            color: "#38bdf8",
                            border: "1px solid #475569",
                            padding: "4px 10px",
                            borderRadius: "4px",
                            fontSize: "0.75rem",
                            cursor: "pointer",
                          }}
                        >
                          Insert
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
