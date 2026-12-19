import { NextRequest, NextResponse } from "next/server";
import { spawn } from "child_process";
import { randomUUID } from "crypto";
import { promises as fs } from "fs";
import path from "path";
import os from "os";
import { cleanLatex } from "@/lib/latexSanitizer";

const ALLOWED_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tiff", ".tif", ".pdf"]);
const CLI_TIMEOUT_MS = 60000;

function makeSafeTempPath(prefix: string, originalName?: string): string {
  const rawExt = originalName ? path.extname(path.basename(originalName)).toLowerCase() : ".png";
  const ext = ALLOWED_EXTENSIONS.has(rawExt) ? rawExt : ".png";
  return path.join(os.tmpdir(), `${prefix}_${randomUUID()}${ext}`);
}

export const dynamic = "force-dynamic";

const OCR_SERVICE_URL = process.env.OCR_SERVICE_URL || "http://127.0.0.1:8000";

let isStartingServer = false;

function ensureServerStarted() {
  if (isStartingServer) return;
  isStartingServer = true;
  fetch(`${OCR_SERVICE_URL}/health`, { signal: AbortSignal.timeout(600) })
    .then(() => {
      isStartingServer = false;
    })
    .catch(() => {
      try {
        const proc = spawn("python3", ["-m", "uvicorn", "ocr_engine.server:app", "--port", "8000", "--host", "127.0.0.1"], {
          cwd: process.cwd(),
          detached: true,
          stdio: "ignore",
        });
        proc.unref();
      } catch (err) {
        console.error("Failed to auto-spawn OCR service:", err);
      }
      setTimeout(() => {
        isStartingServer = false;
      }, 5000);
    });
}

interface OcrBlockItem {
  type?: string;
  latex?: string;
  content?: string;
  [key: string]: unknown;
}

interface OcrPageItem {
  blocks?: OcrBlockItem[];
  [key: string]: unknown;
}

function sanitizeOcrResult(data: Record<string, unknown>): Record<string, unknown> {
  if (!data) return data;
  if (typeof data.latex === "string" && data.latex) {
    data.latex = cleanLatex(data.latex);
  }

  const processBlock = (b: OcrBlockItem) => {
    if (typeof b.latex === "string" && b.latex) {
      b.latex = cleanLatex(b.latex);
    } else if (b.type === "math" && typeof b.content === "string" && b.content) {
      b.latex = cleanLatex(b.content);
    }
  };

  if (Array.isArray(data.blocks)) {
    (data.blocks as OcrBlockItem[]).forEach(processBlock);
  }
  if (Array.isArray(data.pages)) {
    (data.pages as OcrPageItem[]).forEach((p) => {
      if (Array.isArray(p.blocks)) {
        p.blocks.forEach(processBlock);
      }
    });
  }
  return data;
}

async function processSingleBuffer(buffer: Buffer, fileName: string, fileType: string): Promise<Record<string, unknown>> {
  // 1. Attempt to delegate to running FastAPI microservice
  try {
    const upstreamFormData = new FormData();
    const blob = new Blob([buffer], { type: fileType || "application/octet-stream" });
    upstreamFormData.append("file", blob, fileName || "upload.png");

    const upstreamRes = await fetch(`${OCR_SERVICE_URL}/recognize`, {
      method: "POST",
      body: upstreamFormData,
      signal: AbortSignal.timeout(60000),
    });

    if (upstreamRes.ok) {
      return (await upstreamRes.json()) as Record<string, unknown>;
    }
  } catch {
    // FastAPI microservice not active or timed out, fallback to CLI
  }

  // 2. Fallback: direct Python CLI execution
  const tmpFilePath = makeSafeTempPath("ocr_upload", fileName);
  await fs.writeFile(tmpFilePath, buffer);

  try {
    const result = await runPythonCli(tmpFilePath);
    await fs.unlink(tmpFilePath).catch(() => {});
    return result;
  } catch {
    try {
      const fallbackResult = await runEquationToLatexCli(tmpFilePath);
      await fs.unlink(tmpFilePath).catch(() => {});
      return fallbackResult;
    } catch {
      await fs.unlink(tmpFilePath).catch(() => {});
      return {
        page_number: 1,
        total_pages: 1,
        blocks: [],
        markdown: "",
        latex: "",
        plain_text: "",
        pages: [],
      };
    }
  }
}

async function processSingleBase64(image: string, targetType: string): Promise<Record<string, unknown>> {
  try {
    const endpoint = targetType === "math" ? "/scan-math" : "/recognize-crop";
    const upstreamRes = await fetch(`${OCR_SERVICE_URL}${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image_base64: image, target_type: targetType }),
      signal: AbortSignal.timeout(60000),
    });

    if (upstreamRes.ok) {
      return (await upstreamRes.json()) as Record<string, unknown>;
    }
  } catch {
    // Fallback to CLI
  }

  const matches = image.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
  const base64Data = matches ? matches[2] : image;
  const buffer = Buffer.from(base64Data, "base64");

  const tmpFilePath = makeSafeTempPath("ocr_crop", "crop.png");
  await fs.writeFile(tmpFilePath, buffer);

  try {
    const result = await runPythonCli(tmpFilePath, targetType);
    await fs.unlink(tmpFilePath).catch(() => {});
    return result;
  } catch {
    try {
      const fallbackResult = await runEquationToLatexCli(tmpFilePath);
      await fs.unlink(tmpFilePath).catch(() => {});
      return fallbackResult;
    } catch {
      await fs.unlink(tmpFilePath).catch(() => {});
      return {
        page_number: 1,
        total_pages: 1,
        blocks: [],
        markdown: "",
        latex: "",
        plain_text: "",
        pages: [],
      };
    }
  }
}

function mergeMultiPageResults(results: Record<string, unknown>[]): Record<string, unknown> {
  const allPages: Record<string, unknown>[] = [];
  for (const res of results) {
    if (Array.isArray(res.pages) && res.pages.length > 1) {
      for (const p of res.pages as Record<string, unknown>[]) {
        allPages.push(p);
      }
    } else {
      allPages.push(res);
    }
  }

  allPages.forEach((p, idx) => {
    p.page_number = idx + 1;
    p.total_pages = allPages.length;
  });

  const combinedMarkdown = allPages
    .map((p) => (typeof p.markdown === "string" ? p.markdown : ""))
    .filter(Boolean)
    .join("\n\n---\n\n");

  const combinedLatex = allPages
    .map((p) => (typeof p.latex === "string" ? p.latex : ""))
    .filter(Boolean)
    .join("\n\n");

  const combinedPlainText = allPages
    .map((p) => (typeof p.plain_text === "string" ? p.plain_text : ""))
    .filter(Boolean)
    .join("\n\n");

  const firstBlocks = Array.isArray(allPages[0]?.blocks) ? (allPages[0].blocks as unknown[]) : [];

  return {
    page_number: 1,
    total_pages: allPages.length,
    blocks: firstBlocks,
    markdown: combinedMarkdown,
    latex: combinedLatex,
    plain_text: combinedPlainText,
    pages: allPages,
  };
}

export async function POST(req: NextRequest) {
  ensureServerStarted();
  try {
    const contentType = req.headers.get("content-type") || "";

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const filesFromList = formData.getAll("files");
      const singleFiles = formData.getAll("file");
      const rawFiles = filesFromList.length > 0 ? filesFromList : singleFiles;

      const seen = new Set<string>();
      const files: File[] = [];
      for (const item of rawFiles) {
        if (item instanceof File && item.size > 0) {
          const key = `${item.name}_${item.size}`;
          if (!seen.has(key)) {
            seen.add(key);
            files.push(item);
          }
        }
      }

      if (files.length === 0) {
        return NextResponse.json({ error: "No file provided" }, { status: 400 });
      }

      if (files.length === 1) {
        const buffer = Buffer.from(await files[0].arrayBuffer());
        const res = await processSingleBuffer(buffer, files[0].name, files[0].type);
        return NextResponse.json(sanitizeOcrResult(res));
      }

      // Process multiple uploaded files sequentially to prevent local model concurrency lockup
      const results: Record<string, unknown>[] = [];
      for (const f of files) {
        const buffer = Buffer.from(await f.arrayBuffer());
        const singleRes = await processSingleBuffer(buffer, f.name, f.type);
        results.push(singleRes);
      }

      const merged = mergeMultiPageResults(results);
      return NextResponse.json(sanitizeOcrResult(merged));
    } else {
      // JSON body with base64 image or images array
      const body = await req.json();
      const { target_type = "auto" } = body;
      const images: string[] = Array.isArray(body.images)
        ? (body.images as string[]).filter(Boolean)
        : (body.image ? [body.image as string] : []);

      if (images.length === 0) {
        return NextResponse.json({ error: "Image base64 is required" }, { status: 400 });
      }

      if (images.length === 1) {
        const res = await processSingleBase64(images[0], target_type);
        return NextResponse.json(sanitizeOcrResult(res));
      }

      // Multiple images in JSON
      const results = await Promise.all(
        images.map((img) => processSingleBase64(img, target_type))
      );
      const merged = mergeMultiPageResults(results);
      return NextResponse.json(sanitizeOcrResult(merged));
    }
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

function runPythonCli(filePath: string, targetType?: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const cwd = process.cwd();
    const args = targetType
      ? ["-m", "ocr_engine.cli", "--crop", filePath, "--type", targetType]
      : ["-m", "ocr_engine.cli", "--input", filePath];

    const proc = spawn("python3", args, {
      cwd,
      env: { ...process.env, PYTHONUNBUFFERED: "1" },
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        proc.kill("SIGKILL");
        reject(new Error("OCR process timed out."));
      }
    }, CLI_TIMEOUT_MS);

    proc.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    proc.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
    proc.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(stderr || `OCR process exited with code ${code}`));
        return;
      }
      try {
        const jsonStart = stdout.indexOf("{");
        const jsonEnd = stdout.lastIndexOf("}");
        if (jsonStart === -1 || jsonEnd === -1 || jsonEnd < jsonStart) {
          reject(new Error("No valid JSON found in python output: " + (stdout || stderr)));
          return;
        }
        const jsonStr = stdout.slice(jsonStart, jsonEnd + 1);
        const parsed = JSON.parse(jsonStr);
        resolve(parsed);
      } catch (_parseErr) {
        reject(new Error("Failed to parse OCR response: " + stdout));
      }
    });
  });
}

function runEquationToLatexCli(filePath: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const cwd = process.cwd();
    const proc = spawn("python3", ["equation_to_latex.py", "--json", filePath], {
      cwd,
      env: { ...process.env, PYTHONUNBUFFERED: "1" },
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        proc.kill("SIGKILL");
        reject(new Error("equation_to_latex process timed out."));
      }
    }, CLI_TIMEOUT_MS);

    proc.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    proc.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
    proc.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(stderr || `equation_to_latex exited with code ${code}`));
        return;
      }
      try {
        const jsonStart = stdout.indexOf("[");
        const jsonEnd = stdout.lastIndexOf("]");
        if (jsonStart !== -1 && jsonEnd !== -1 && jsonEnd > jsonStart) {
          const list = JSON.parse(stdout.slice(jsonStart, jsonEnd + 1));
          if (Array.isArray(list) && list.length > 0 && list[0].latex) {
            const latex = list[0].latex;
            return resolve({
              page_number: 1,
              total_pages: 1,
              blocks: [
                {
                  type: "math",
                  content: `$$${latex}$$`,
                  latex: latex,
                  confidence: 0.95,
                  status: "success",
                },
              ],
              markdown: `$$\n${latex}\n$$`,
              latex: latex,
              plain_text: latex,
              pages: [],
            });
          }
        }
        reject(new Error("No valid LaTeX in equation_to_latex output"));
      } catch (parseErr) {
        reject(parseErr);
      }
    });
  });
}
