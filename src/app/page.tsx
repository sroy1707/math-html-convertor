"use client";

import { useState } from "react";
import RichTextEditor from "@/components/RichTextEditor";

export default function Home() {
  const [content, setContent] = useState(
    "<p>Quadratic formula: {{ x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a} }}</p>"
  );

  const handleContentChange = (html: string, _cleanLatexHtml: string) => {
    setContent(html);
  };

  return (
    <main className="app-shell">
      <div className="app-workspace">
        <section className="editor-pane" aria-label="Document editor">
          <RichTextEditor
            initialContent={content}
            onContentChange={handleContentChange}
          />
        </section>
      </div>
    </main>
  );
}
