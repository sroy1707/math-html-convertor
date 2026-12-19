import React, { useState } from "react";
import Modal from "./Modal";

interface ImageInsertModalProps {
  isOpen: boolean;
  onClose: () => void;
  onInsertUrl: (url: string) => void;
}

export default function ImageInsertModal({
  isOpen,
  onClose,
  onInsertUrl,
}: ImageInsertModalProps) {
  const [imageUrl, setImageUrl] = useState("");

  const resetAndClose = () => {
    setImageUrl("");
    onClose();
  };

  const handleInsert = () => {
    const trimmed = imageUrl.trim();
    if (!trimmed) return;
    onInsertUrl(trimmed);
    resetAndClose();
  };

  return (
    <Modal isOpen={isOpen} onClose={resetAndClose} title="Insert Image" maxWidth="420px">
      <div style={{ padding: "20px 24px", display: "flex", flexDirection: "column", gap: "16px" }}>
        <div>
          <label
            style={{
              display: "block",
              fontSize: "0.75rem",
              fontWeight: 600,
              color: "#52525b",
              marginBottom: "6px",
              textTransform: "uppercase",
              letterSpacing: "0.04em",
            }}
          >
            Image URL
          </label>
          <input
            type="url"
            value={imageUrl}
            onChange={(e) => setImageUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleInsert();
              }
            }}
            placeholder="https://example.com/image.png"
            autoFocus
            style={{
              width: "100%",
              padding: "9px 12px",
              fontSize: "0.9rem",
              border: "1px solid #d4d4d8",
              borderRadius: "8px",
              outline: "none",
              color: "#18181b",
            }}
          />
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
          <button
            type="button"
            onClick={resetAndClose}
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
            disabled={!imageUrl.trim()}
            onClick={handleInsert}
            style={{
              padding: "8px 16px",
              fontSize: "0.85rem",
              fontWeight: 500,
              color: "#ffffff",
              backgroundColor: !imageUrl.trim() ? "#a1a1aa" : "#18181b",
              border: "none",
              borderRadius: "6px",
              cursor: !imageUrl.trim() ? "not-allowed" : "pointer",
            }}
          >
            Insert Image
          </button>
        </div>
      </div>
    </Modal>
  );
}
