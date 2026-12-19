import { NextRequest, NextResponse } from "next/server";
import { spawn } from "child_process";
import { randomUUID } from "crypto";
import { promises as fs } from "fs";
import path from "path";
import os from "os";
import { cleanLatex } from "@/lib/latexSanitizer";

const ALLOWED_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tiff", ".tif", ".pdf"]);
const CLI_TIMEOUT_MS = 35000;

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
        const proc = spawn(
          "python3",
          ["-m", "uvicorn", "ocr_engine.server:app", "--port", "8000", "--host", "127.0.0.1"],
          {
            cwd: process.cwd(),
            detached: true,
            stdio: "ignore",
          }
        );
        proc.unref();
      } catch (err) {
        console.error("Failed to auto-spawn OCR service:", err);
      }
      setTimeout(() => {
        isStartingServer = false;
      }, 5000);
    });
}

interface ScanRegionItem {
  bbox: [number, number, number, number];
  type: string;
  latex: string;
  confidence: number;
}

interface ScanResultItem {
  latex: string;
  type: string;
  confidence: number;
  regions: ScanRegionItem[];
  warnings: string[];
  smiles?: string;
  plain_text?: string;
  [key: string]: unknown;
}

function sanitizeScanResult(data: ScanResultItem): ScanResultItem {
  if (!data) return data;
  if (typeof data.latex === "string" && data.latex) {
    data.latex = cleanLatex(data.latex);
  }
  if (Array.isArray(data.regions)) {
    data.regions.forEach((r) => {
      if (typeof r.latex === "string" && r.latex) {
        r.latex = cleanLatex(r.latex);
      }
    });
  }
  return data;
}

async function runPythonScan(filePath: string): Promise<ScanResultItem> {
  return new Promise((resolve, reject) => {
    const pythonCode = [
      "import json, sys",
      "from ocr_engine.pipeline import ScientificOCRPipeline",
      "p = ScientificOCRPipeline()",
      "res = p.scan(sys.argv[1])",
      "print(json.dumps(res.to_dict()))",
    ].join("\n");

    const proc = spawn("python3", ["-c", pythonCode, filePath], {
      cwd: process.cwd(),
      env: { ...process.env, PYTHONUNBUFFERED: "1" },
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        proc.kill("SIGKILL");
        reject(new Error("Python scan process timed out."));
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
        return reject(new Error(`Python process exited with code ${code}: ${stderr || stdout}`));
      }
      try {
        const lines = stdout.trim().split("\n");
        const lastLine = lines[lines.length - 1];
        const data = JSON.parse(lastLine);
        resolve(data as ScanResultItem);
      } catch (parseErr) {
        reject(new Error(`Failed to parse python scan output: ${parseErr}. Output was: ${stdout}`));
      }
    });
  });
}

export async function POST(req: NextRequest) {
  ensureServerStarted();

  const contentType = req.headers.get("content-type") || "";

  try {
    // 1. JSON payload (base64)
    if (contentType.includes("application/json")) {
      const body = await req.json();

      try {
        const upstreamRes = await fetch(`${OCR_SERVICE_URL}/scan`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(35000),
        });

        if (upstreamRes.ok) {
          const json = await upstreamRes.json();
          if (json.results && Array.isArray(json.results)) {
            json.results = json.results.map((r: ScanResultItem) => sanitizeScanResult(r));
            return NextResponse.json(json);
          }
          return NextResponse.json(sanitizeScanResult(json));
        }
      } catch {
        // Fallback to local python
      }

      // Local python fallback for base64
      const imageBase64 = body.image_base64 || (body.images_base64 && body.images_base64[0]);
      if (!imageBase64) {
        return NextResponse.json(
          { error: "Missing 'image_base64' in JSON body" },
          { status: 400 }
        );
      }

      const tmpFile = makeSafeTempPath("scan_b64", "scan.png");
      const cleanB64 = imageBase64.replace(/^data:image\/\w+;base64,/, "");
      await fs.writeFile(tmpFile, Buffer.from(cleanB64, "base64"));

      try {
        const res = await runPythonScan(tmpFile);
        await fs.unlink(tmpFile).catch(() => {});
        return NextResponse.json(sanitizeScanResult(res));
      } catch (err: unknown) {
        await fs.unlink(tmpFile).catch(() => {});
        return NextResponse.json(
          { error: "Failed to scan image", details: err instanceof Error ? err.message : String(err) },
          { status: 500 }
        );
      }
    }

    // 2. Multipart form data
    const formData = await req.formData();
    const files = formData.getAll("files") as File[];
    const singleFile = formData.get("file") as File | null;
    const allFiles = [...(singleFile ? [singleFile] : []), ...files].filter(
      (f) => f && typeof f.arrayBuffer === "function"
    );

    if (allFiles.length === 0) {
      const b64 = formData.get("image_base64") as string | null;
      if (b64) {
        // Forward as JSON
        const upstreamRes = await fetch(`${OCR_SERVICE_URL}/scan`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ image_base64: b64 }),
          signal: AbortSignal.timeout(35000),
        });
        if (upstreamRes.ok) {
          const json = await upstreamRes.json();
          return NextResponse.json(sanitizeScanResult(json));
        }
      }
      return NextResponse.json({ error: "No image or PDF file provided" }, { status: 400 });
    }

    // Attempt upstream FastAPI multipart forward
    try {
      const upstreamFormData = new FormData();
      if (allFiles.length === 1) {
        const buf = await allFiles[0].arrayBuffer();
        upstreamFormData.append("file", new Blob([buf], { type: allFiles[0].type }), allFiles[0].name || "upload.png");
      } else {
        for (const f of allFiles) {
          const buf = await f.arrayBuffer();
          const blob = new Blob([buf], { type: f.type || "application/octet-stream" });
          upstreamFormData.append("files", blob, f.name || "upload.png");
        }
      }

      const upstreamRes = await fetch(`${OCR_SERVICE_URL}/scan`, {
        method: "POST",
        body: upstreamFormData,
        signal: AbortSignal.timeout(35000),
      });

      if (upstreamRes.ok) {
        const json = await upstreamRes.json();
        if (json.results && Array.isArray(json.results)) {
          json.results = json.results.map((r: ScanResultItem) => sanitizeScanResult(r));
          return NextResponse.json(json);
        }
        return NextResponse.json(sanitizeScanResult(json));
      }
    } catch {
      // Fallback to local python script
    }

    // Local execution fallback
    const targetFile = allFiles[0];
    const buffer = Buffer.from(await targetFile.arrayBuffer());
    const tmpFile = makeSafeTempPath("scan", targetFile.name);
    await fs.writeFile(tmpFile, buffer);

    try {
      const res = await runPythonScan(tmpFile);
      await fs.unlink(tmpFile).catch(() => {});
      return NextResponse.json(sanitizeScanResult(res));
    } catch (err: unknown) {
      await fs.unlink(tmpFile).catch(() => {});
      return NextResponse.json(
        { error: "Failed to scan file", details: err instanceof Error ? err.message : String(err) },
        { status: 500 }
      );
    }
  } catch (err: unknown) {
    return NextResponse.json(
      { error: "Internal server error during scan", details: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
