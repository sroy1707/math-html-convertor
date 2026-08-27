"use client";

import { useState } from "react";
import RichTextEditor from "@/components/RichTextEditor";
import KatexRenderer from "@/components/KatexRenderer";

export default function Home() {
  // State for raw editor HTML and clean {{ latex }} formatted HTML
  const [content, setContent] = useState("<p>Quadratic formula: {{ x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a} }}</p>");
  const [cleanLatex, setCleanLatex] = useState("");
  const [showPreview, setShowPreview] = useState(true);

  // Handler callback triggered whenever editor content changes
  const handleContentChange = (html: string, cleanLatexHtml: string) => {
    setContent(html);
    setCleanLatex(cleanLatexHtml);
  };

  return (
    <main style={{ height: "100vh", backgroundColor: "#0f172a", overflow: "hidden", display: "flex", flexDirection: "column" }}>
      {/* Top Header Controls */}
      <header style={{
        backgroundColor: "#1e293b",
        color: "#ffffff",
        padding: "10px 24px",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        borderBottom: "1px solid #334155"
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <span style={{ fontSize: "1.25rem" }}>📐</span>
          <h1 style={{ fontSize: "1rem", fontWeight: 700, margin: 0, color: "#38bdf8" }}>equawrite Playground</h1>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <a
            href="/docs"
            style={{
              backgroundColor: "rgba(56, 189, 248, 0.15)",
              color: "#38bdf8",
              border: "1px solid rgba(56, 189, 248, 0.3)",
              padding: "6px 14px",
              borderRadius: "6px",
              fontSize: "0.85rem",
              fontWeight: 600,
              textDecoration: "none",
              transition: "all 0.2s ease"
            }}
          >
            📖 Package Docs
          </a>
          <button
            onClick={() => setShowPreview(!showPreview)}
            style={{
              backgroundColor: showPreview ? "#0284c7" : "#334155",
              color: "#ffffff",
              border: "none",
              padding: "6px 14px",
              borderRadius: "6px",
              fontSize: "0.85rem",
              fontWeight: 600,
              cursor: "pointer",
              transition: "all 0.2s ease"
            }}
          >
            {showPreview ? "Hide KaTeX Live Preview" : "Show KaTeX Live Preview"}
          </button>
        </div>
      </header>

      {/* Main Workspace Layout */}
      <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: showPreview ? "row" : "column" }}>
        {/* Editor Pane */}
        <div style={{ flex: 1, minHeight: 0, height: "100%", backgroundColor: "#ffffff" }}>
          <RichTextEditor
            initialContent={content}
            onContentChange={handleContentChange}
          />
        </div>

        {/* KatexRenderer Live Output Preview Pane */}
        {showPreview && (
          <div style={{
            width: "450px",
            borderLeft: "1px solid #334155",
            backgroundColor: "#0f172a",
            color: "#f8fafc",
            display: "flex",
            flexDirection: "column"
          }}>
            <div style={{
              padding: "12px 16px",
              backgroundColor: "#1e293b",
              borderBottom: "1px solid #334155",
              fontSize: "0.875rem",
              fontWeight: 600,
              color: "#38bdf8",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between"
            }}>
              <span>⚡ KatexRenderer Output Preview</span>
              <span style={{ fontSize: "0.75rem", color: "#94a3b8", fontWeight: 400 }}>Live Rendered</span>
            </div>
            <div style={{ flex: 1, overflowY: "auto", padding: "20px" }}>
              <div style={{
                backgroundColor: "#ffffff",
                color: "#0f172a",
                padding: "20px",
                borderRadius: "8px",
                boxShadow: "0 4px 6px -1px rgba(0, 0, 0, 0.3)",
                minHeight: "200px"
              }}>
                <KatexRenderer content={cleanLatex || content} />
              </div>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}