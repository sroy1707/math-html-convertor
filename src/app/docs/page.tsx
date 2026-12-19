import fs from "fs";
import path from "path";
import Link from "next/link";
import KatexRenderer from "@/components/KatexRenderer";

export const dynamic = "force-dynamic";

function parseMarkdownToHtml(markdown: string): string {
  let html = markdown;

  const codeBlocks: string[] = [];
  html = html.replace(/```([a-z]*)\n([\s\S]*?)```/g, (_, lang, code) => {
    const placeholder = `___CODE_BLOCK_${codeBlocks.length}___`;
    const escapedCode = code
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    codeBlocks.push(
      `<pre class="doc-code-block"><code class="language-${lang}">${escapedCode}</code></pre>`
    );
    return placeholder;
  });


  const inlineCodes: string[] = [];
  html = html.replace(/`([^`]+)`/g, (_, code) => {
    const placeholder = `___INLINE_CODE_${inlineCodes.length}___`;
    const escaped = code
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    inlineCodes.push(`<code class="doc-inline-code">${escaped}</code>`);
    return placeholder;
  });

  html = html.replace(/^### (.*$)/gim, '<h3 id="$1">$1</h3>');
  html = html.replace(/^## (.*$)/gim, '<h2 id="$1">$1</h2>');
  html = html.replace(/^# (.*$)/gim, '<h1 id="$1">$1</h1>');
  html = html.replace(/^---$/gim, '<hr class="doc-hr" />');
  html = html.replace(/^> (.*$)/gim, '<blockquote class="doc-callout">$1</blockquote>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');

  const lines = html.split('\n');
  let inTable = false;
  let tableHtml = '';
  const processedLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith('|') && line.endsWith('|')) {
      if (/^\|[\s:-|]+\|$/.test(line)) continue;
      const cells = line.split('|').slice(1, -1).map(c => c.trim());
      if (!inTable) {
        inTable = true;
        tableHtml = '<table class="doc-table"><thead><tr>' + cells.map(c => `<th>${c}</th>`).join('') + '</tr></thead><tbody>';
      } else {
        tableHtml += '<tr>' + cells.map(c => `<td>${c}</td>`).join('') + '</tr>';
      }
    } else {
      if (inTable) {
        tableHtml += '</tbody></table>';
        processedLines.push(tableHtml);
        inTable = false;
        tableHtml = '';
      }
      processedLines.push(line);
    }
  }
  if (inTable) {
    tableHtml += '</tbody></table>';
    processedLines.push(tableHtml);
  }

  html = processedLines.join('\n');
  html = html.replace(/^\s*[-*] (.*$)/gim, '<li>$1</li>');
  html = html.replace(/(<li>.*<\/li>\n?)+/g, '<ul class="doc-list">$&</ul>');

  html = html
    .split('\n')
    .map(line => {
      const l = line.trim();
      if (!l) return '';
      if (/^<[a-z]|___CODE|___INLINE/i.test(l)) return l;
      return `<p>${l}</p>`;
    })
    .join('\n');

  inlineCodes.forEach((code, index) => {
    html = html.replace(`___INLINE_CODE_${index}___`, code);
  });
  codeBlocks.forEach((block, index) => {
    html = html.replace(`___CODE_BLOCK_${index}___`, block);
  });

  return html;
}

export default async function DocsPage() {
  const readmePath = path.join(process.cwd(), "README.md");
  const rawReadme = fs.readFileSync(readmePath, "utf-8");
  const parsedHtml = parseMarkdownToHtml(rawReadme);

  return (
    <div style={{ minHeight: "100vh", backgroundColor: "#0f172a", color: "#f8fafc", padding: "0 0 40px 0", overflowY: "auto" }}>
      <header style={{
        position: "sticky",
        top: 0,
        zIndex: 100,
        backgroundColor: "rgba(15, 23, 42, 0.85)",
        backdropFilter: "blur(12px)",
        borderBottom: "1px solid rgba(255, 255, 255, 0.1)",
        padding: "16px 32px",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between"
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <span style={{ fontSize: "1.5rem" }}>📐</span>
          <h1 style={{ fontSize: "1.25rem", fontWeight: 700, margin: 0, color: "#38bdf8" }}>equawrite</h1>
          <span style={{ fontSize: "0.75rem", backgroundColor: "#1e293b", color: "#94a3b8", padding: "2px 8px", borderRadius: "12px", border: "1px solid #334155" }}>
            v0.1.1 Docs
          </span>
        </div>
        <div>
          <Link href="/" style={{
            padding: "8px 16px",
            borderRadius: "6px",
            backgroundColor: "#2563eb",
            color: "#ffffff",
            textDecoration: "none",
            fontSize: "0.875rem",
            fontWeight: 600,
            transition: "all 0.2s ease"
          }}>
            ← Back to Playground
          </Link>
        </div>
      </header>

      <main style={{ maxWidth: "900px", margin: "40px auto 0 auto", padding: "0 24px" }}>
        <style>{`
          .doc-container {
            line-height: 1.7;
            font-size: 1rem;
            color: #cbd5e1;
          }
          .doc-container h1 {
            font-size: 2.25rem;
            font-weight: 800;
            color: #f8fafc;
            margin-top: 1.5em;
            margin-bottom: 0.5em;
            border-bottom: 1px solid #334155;
            padding-bottom: 0.3em;
          }
          .doc-container h2 {
            font-size: 1.65rem;
            font-weight: 700;
            color: #38bdf8;
            margin-top: 1.8em;
            margin-bottom: 0.6em;
            border-bottom: 1px solid #1e293b;
            padding-bottom: 0.2em;
          }
          .doc-container h3 {
            font-size: 1.25rem;
            font-weight: 600;
            color: #818cf8;
            margin-top: 1.4em;
            margin-bottom: 0.5em;
          }
          .doc-container p {
            margin-bottom: 1.2em;
          }
          .doc-container .doc-hr {
            border: 0;
            height: 1px;
            background: #334155;
            margin: 2em 0;
          }
          .doc-container .doc-callout {
            border-left: 4px solid #38bdf8;
            background: rgba(56, 189, 248, 0.08);
            padding: 12px 18px;
            border-radius: 0 8px 8px 0;
            margin: 1.2em 0;
            color: #e2e8f0;
          }
          .doc-code-block {
            background-color: #1e293b;
            border: 1px solid #334155;
            border-radius: 8px;
            padding: 16px 20px;
            overflow-x: auto;
            margin: 1.4em 0;
            font-family: Consolas, Monaco, monospace;
            font-size: 0.9rem;
            color: #f1f5f9;
          }
          .doc-inline-code {
            background-color: #1e293b;
            color: #f43f5e;
            padding: 2px 6px;
            border-radius: 4px;
            font-family: Consolas, Monaco, monospace;
            font-size: 0.875em;
            border: 1px solid #334155;
          }
          .doc-list {
            padding-left: 24px;
            margin-bottom: 1.2em;
          }
          .doc-list li {
            margin-bottom: 0.4em;
          }
          .doc-table {
            width: 100%;
            border-collapse: collapse;
            margin: 1.5em 0;
            background: #1e293b;
            border-radius: 8px;
            overflow: hidden;
          }
          .doc-table th, .doc-table td {
            padding: 12px 16px;
            text-align: left;
            border-bottom: 1px solid #334155;
          }
          .doc-table th {
            background: #0f172a;
            color: #38bdf8;
            font-weight: 600;
          }
        `}</style>
        <div className="doc-container">
          <KatexRenderer content={parsedHtml} />
        </div>
      </main>
    </div>
  ); 
}
