import { NextRequest, NextResponse } from "next/server";
import { spawn } from "child_process";
import { randomUUID } from "crypto";
import { promises as fs } from "fs";
import path from "path";
import os from "os";
import { cleanLatex } from "@/lib/latexSanitizer";

const CLI_TIMEOUT_MS = 60000;

function makeSafeTempPath(originalName?: string): string {
  const rawExt = originalName ? path.extname(path.basename(originalName)).toLowerCase() : ".png";
  const ext = ALLOWED_EXTENSIONS.has(rawExt) ? rawExt : ".png";
  return path.join(os.tmpdir(), `img_latex_${randomUUID()}${ext}`);
}

export const dynamic = "force-dynamic";

const OCR_SERVICE_URL = process.env.OCR_SERVICE_URL || "http://127.0.0.1:8000";
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB
const ALLOWED_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "application/octet-stream",
]);
const ALLOWED_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

// In-memory sliding-window rate limiter (30 requests/minute per IP)
interface RateLimitRecord {
  timestamps: number[];
}
const rateLimitMap = new Map<string, RateLimitRecord>();
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 30;

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const record = rateLimitMap.get(ip) || { timestamps: [] };
  // Filter out timestamps outside the sliding window
  record.timestamps = record.timestamps.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (record.timestamps.length >= RATE_LIMIT_MAX_REQUESTS) {
    return false;
  }
  record.timestamps.push(now);
  rateLimitMap.set(ip, record);
  return true;
}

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

interface LatexResponse {
  latex: string;
  confidence: number;
  warnings: string[];
  provider?: string;
  raw_output?: string;
}

async function runLocalPythonCli(filePath: string, provider?: string, apiKey?: string, model?: string): Promise<LatexResponse> {
  return new Promise((resolve, reject) => {
    const pythonCode = [
      "import json, os, sys",
      "from ocr_engine.image_to_latex import recognize_latex",
      "res = recognize_latex(",
      "    sys.argv[1],",
      "    provider_name=os.environ.get('EQUAWRITE_REQ_PROVIDER') or None,",
      "    api_key=os.environ.get('EQUAWRITE_REQ_API_KEY') or None,",
      "    model=os.environ.get('EQUAWRITE_REQ_MODEL') or None,",
      ")",
      "print(json.dumps(res.to_dict()))",
    ].join("\n");

    const childEnv: NodeJS.ProcessEnv = { ...process.env, PYTHONUNBUFFERED: "1" };
    if (provider) childEnv.EQUAWRITE_REQ_PROVIDER = provider;
    if (apiKey) childEnv.EQUAWRITE_REQ_API_KEY = apiKey;
    if (model) childEnv.EQUAWRITE_REQ_MODEL = model;

    const proc = spawn("python3", ["-c", pythonCode, filePath], {
      cwd: process.cwd(),
      env: childEnv,
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        proc.kill("SIGKILL");
        reject(new Error("Recognition timed out after 30 seconds."));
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
        const start = stdout.indexOf("{");
        const end = stdout.lastIndexOf("}");
        if (start === -1 || end === -1 || end < start) {
          throw new Error("No JSON object in stdout");
        }
        const jsonStr = stdout.slice(start, end + 1);
        const data = JSON.parse(jsonStr);
        resolve(data as LatexResponse);
      } catch (parseErr) {
        reject(new Error(`Failed to parse python output: ${parseErr}. Output was: ${stdout}`));
      }
    });
  });
}

export async function POST(req: NextRequest) {
  // 1. Rate Limiting Check
  const clientIp =
    req.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
    req.headers.get("x-real-ip") ||
    "127.0.0.1";

  if (!checkRateLimit(clientIp)) {
    return NextResponse.json(
      { error: "Too many requests. Please wait a minute before submitting more images." },
      {
        status: 429,
        headers: { "Retry-After": "60" },
      }
    );
  }

  ensureServerStarted();

  try {
    const contentType = req.headers.get("content-type") || "";
    let imageBuffer: Buffer | null = null;
    let fileName = "upload.png";
    let mimeType = "image/png";
    let provider: string | undefined = undefined;
    let apiKey: string | undefined = req.headers.get("x-vlm-api-key") || undefined;
    let model: string | undefined = req.headers.get("x-vlm-model") || undefined;

    // 2. Parse Multipart Form or JSON
    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const file = formData.get("file") as File | null;
      const providerField = formData.get("provider") as string | null;
      if (providerField) provider = providerField;
      const keyField = formData.get("api_key") as string | null;
      if (keyField) apiKey = keyField;
      const modelField = formData.get("model") as string | null;
      if (modelField) model = modelField;

      if (!file || typeof file.arrayBuffer !== "function") {
        return NextResponse.json(
          { error: "No image file provided in multipart form data ('file' field required)." },
          { status: 400 }
        );
      }

      fileName = file.name || "upload.png";
      mimeType = file.type || "application/octet-stream";

      // File extension validation
      const ext = path.extname(fileName).toLowerCase();
      if (ext && !ALLOWED_EXTENSIONS.has(ext)) {
        return NextResponse.json(
          { error: `Unsupported file extension '${ext}'. Allowed: ${Array.from(ALLOWED_EXTENSIONS).join(", ")}` },
          { status: 400 }
        );
      }

      if (mimeType && !ALLOWED_MIME_TYPES.has(mimeType) && !ext) {
        return NextResponse.json(
          { error: `Unsupported file type '${mimeType}'. Allowed: PNG, JPG, WebP.` },
          { status: 400 }
        );
      }

      const arrBuf = await file.arrayBuffer();
      if (arrBuf.byteLength > MAX_FILE_SIZE) {
        return NextResponse.json(
          { error: `File size exceeds the 10 MB limit (received ${(arrBuf.byteLength / (1024 * 1024)).toFixed(1)} MB).` },
          { status: 413 }
        );
      }
      if (arrBuf.byteLength === 0) {
        return NextResponse.json(
          { error: "Uploaded file is empty (0 bytes)." },
          { status: 400 }
        );
      }

      imageBuffer = Buffer.from(arrBuf);
    } else if (contentType.includes("application/json")) {
      const body = await req.json();
      provider = body.provider;
      if (body.api_key) apiKey = body.api_key;
      if (body.model) model = body.model;
      const rawB64 = body.image_base64 || body.image;

      if (!rawB64 || typeof rawB64 !== "string") {
        return NextResponse.json(
          { error: "Missing 'image_base64' in JSON body." },
          { status: 400 }
        );
      }

      const cleanB64 = rawB64.replace(/^data:image\/\w+;base64,/, "");
      imageBuffer = Buffer.from(cleanB64, "base64");

      if (imageBuffer.length > MAX_FILE_SIZE) {
        return NextResponse.json(
          { error: `Image size exceeds the 10 MB limit (received ${(imageBuffer.length / (1024 * 1024)).toFixed(1)} MB).` },
          { status: 413 }
        );
      }
      if (imageBuffer.length === 0) {
        return NextResponse.json(
          { error: "Decoded image data is empty." },
          { status: 400 }
        );
      }
    } else {
      return NextResponse.json(
        { error: "Expected Content-Type 'multipart/form-data' or 'application/json'." },
        { status: 400 }
      );
    }

    if (!imageBuffer) {
      return NextResponse.json({ error: "Failed to read image payload." }, { status: 400 });
    }

    // 3. Delegate to FastAPI backend service with timeout
    try {
      const upstreamFormData = new FormData();
      const blob = new Blob([imageBuffer], { type: mimeType });
      upstreamFormData.append("file", blob, fileName);
      if (provider) upstreamFormData.append("provider", provider);
      if (apiKey) upstreamFormData.append("api_key", apiKey);
      if (model) upstreamFormData.append("model", model);

      const upstreamRes = await fetch(`${OCR_SERVICE_URL}/ocr/latex`, {
        method: "POST",
        body: upstreamFormData,
        signal: AbortSignal.timeout(60000),
      });

      if (upstreamRes.ok) {
        const json = (await upstreamRes.json()) as LatexResponse;
        if (json.latex && !json.latex.includes("$")) {
          json.latex = cleanLatex(json.latex);
        }
        return NextResponse.json(json);
      }

      // If upstream failed with client error, return its status
      if (upstreamRes.status >= 400 && upstreamRes.status < 500) {
        const errJson = await upstreamRes.json().catch(() => ({}));
        return NextResponse.json(
          { error: errJson.detail || errJson.error || "Bad request" },
          { status: upstreamRes.status }
        );
      }
    } catch {
      // Upstream failed or timed out, gracefully fallback to local Python script
    }

    // 4. Local Python CLI Fallback Execution
    const tmpFile = makeSafeTempPath(fileName);
    await fs.writeFile(tmpFile, imageBuffer);

    try {
      const res = await runLocalPythonCli(tmpFile, provider, apiKey, model);
      await fs.unlink(tmpFile).catch(() => {});
      if (res.latex && !res.latex.includes("$")) {
        res.latex = cleanLatex(res.latex);
      }
      return NextResponse.json(res);
    } catch (err: unknown) {
      await fs.unlink(tmpFile).catch(() => {});
      const msg = err instanceof Error ? err.message : String(err);
      const isTimeout = /timed out/i.test(msg);
      return NextResponse.json(
        { error: isTimeout ? "Image-to-LaTeX recognition timed out." : "Image-to-LaTeX recognition failed.", details: msg },
        { status: isTimeout ? 504 : 500 }
      );
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: "Internal server error.", details: msg },
      { status: 500 }
    );
  }
}

