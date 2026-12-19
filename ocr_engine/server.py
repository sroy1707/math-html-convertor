"""
FastAPI Server for Scientific OCR Engine.
Exposes endpoints for full image/PDF recognition, crop recognition,
health monitoring, and evaluation.
"""

from __future__ import annotations
import warnings
warnings.filterwarnings("ignore")
import os
os.environ["PYTHONWARNINGS"] = "ignore"
os.environ["NO_ALBUMENTATIONS_UPDATE"] = "1"

import io
import base64
import logging
from typing import Optional, List, Dict, Any, Union
from fastapi import FastAPI, File, UploadFile, Form, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from .pipeline import ScientificOCRPipeline
from .evaluator import ScientificEvaluator
from .math_recognizer import get_target_device
from .preprocessor import ensure_cv2_image
from .base import RegionType
from .image_to_latex import recognize_latex

MAX_FILE_SIZE = 15 * 1024 * 1024  # 15 MB
ALLOWED_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tiff", ".tif", ".pdf"}


logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("ocr_server")

app = FastAPI(
    title="Equawrite Scientific OCR Engine",
    description="Local AI-powered recognition for text, 2D mathematics, and chemical structures/bonds.",
    version="1.0.0"
)

# Enable CORS for Next.js frontend
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

pipeline = ScientificOCRPipeline()


class CropRequest(BaseModel):
    image_base64: str
    target_type: str = "auto"
    bbox: Optional[List[int]] = None


class EvaluateMathRequest(BaseModel):
    predicted_latex: str
    ground_truth_latex: str


class EvaluateChemRequest(BaseModel):
    predicted_smiles: str
    ground_truth_smiles: Optional[str] = None


class EvaluateTextRequest(BaseModel):
    predicted_text: str
    ground_truth_text: str


@app.get("/health")
def health_check():
    """Returns engine health, compute device, and loaded model status."""
    device = get_target_device()
    from .texify_recognizer import TexifyRecognizer
    texify_loaded = TexifyRecognizer._instance is not None and TexifyRecognizer._instance.is_loaded()
    return {
        "status": "healthy",
        "device": device,
        "models_cached": {
            "texify": texify_loaded,
            "math": pipeline._math_recognizer is not None and pipeline._math_recognizer._model is not None,
            "chemistry": pipeline._chem_recognizer is not None,
            "fallback": pipeline.fallback_provider.is_enabled(),
        }
    }


@app.post("/scan")
async def scan_document(request: Request):
    """
    High-accuracy Mathpix-like scientific image/PDF scanner endpoint.
    Accepts:
    - Multipart form: 'file' or 'files' (PNG, JPG, WEBP, PDF)
    - JSON payload: {"image_base64": "..."} or {"images_base64": ["..."]}
    Returns structured result:
    {
        "latex": "\\ce{2H2 + O2 -> 2H2O}",
        "type": "chemistry",
        "confidence": 0.94,
        "regions": [{ "bbox": [10, 20, 200, 80], "type": "chemistry", "latex": "...", "confidence": 0.94 }],
        "warnings": []
    }
    """
    content_type = request.headers.get("content-type", "")
    items_to_process: List[Union[bytes, str]] = []
    deskew = True
    remove_shadows = True
    page_index = 0

    try:
        if "application/json" in content_type:
            body = await request.json()
            deskew = bool(body.get("deskew", True))
            remove_shadows = bool(body.get("remove_shadows", True))
            page_index = int(body.get("page_index", 0))

            if "images_base64" in body and isinstance(body["images_base64"], list):
                items_to_process = body["images_base64"]
            elif "image_base64" in body and body["image_base64"]:
                items_to_process = [body["image_base64"]]
            else:
                raise HTTPException(status_code=400, detail="Missing 'image_base64' or 'images_base64' in JSON body")
        else:
            # Multipart form data
            form = await request.form()
            deskew = str(form.get("deskew", "true")).lower() in ("true", "1")
            remove_shadows = str(form.get("remove_shadows", "true")).lower() in ("true", "1")
            try:
                page_index = int(form.get("page_index", 0))
            except (ValueError, TypeError):
                page_index = 0

            # Single or batch files
            uploaded_files = form.getlist("files")
            single_file = form.get("file")
            if single_file and hasattr(single_file, "filename") and hasattr(single_file, "read"):
                uploaded_files.append(single_file)

            b64_field = form.get("image_base64")
            if b64_field and isinstance(b64_field, str):
                items_to_process.append(b64_field)

            for uf in uploaded_files:
                if hasattr(uf, "filename") and hasattr(uf, "read") and uf.filename:
                    _, ext = os.path.splitext(uf.filename.lower())
                    if ext and ext not in ALLOWED_EXTENSIONS:
                        raise HTTPException(
                            status_code=400,
                            detail=f"Unsupported file format '{ext}'. Supported: {', '.join(sorted(ALLOWED_EXTENSIONS))}"
                        )
                    content = await uf.read()
                    if len(content) > MAX_FILE_SIZE:
                        raise HTTPException(
                            status_code=413,
                            detail=f"File '{uf.filename}' exceeds maximum allowed size of {MAX_FILE_SIZE // (1024 * 1024)}MB"
                        )
                    items_to_process.append(content)


        if not items_to_process:
            raise HTTPException(status_code=400, detail="No image or PDF file provided in request.")

        results = []
        for item in items_to_process:
            scan_res = pipeline.scan(
                item,
                deskew=deskew,
                remove_shadows=remove_shadows,
                page_index=page_index
            )
            results.append(scan_res.to_dict())

        if len(results) == 1:
            return results[0]
        return {
            "status": "success",
            "batch_count": len(results),
            "results": results
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error executing scan: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))



@app.post("/recognize")
def recognize_document(
    file: UploadFile = File(...),
    dpi: int = Form(200),
    deskew: bool = Form(True),
    max_pages: int = Form(10)
):
    """
    Accepts an uploaded image or PDF file and returns a structured document
    with recognized regions (Text, Math, Chemistry), bounding boxes, confidence,
    and Markdown/LaTeX/JSON exports.
    """
    try:
        content = file.file.read()
        logger.info(f"Received file for recognition: {file.filename}, size: {len(content)} bytes")

        docs = pipeline.process_document(content, dpi=dpi, max_pages=max_pages)

        pages_data = [doc.to_dict() for doc in docs]
        if not pages_data:
            logger.warning("No blocks recognized in document")
            return {
                "page_number": 1,
                "total_pages": 1,
                "blocks": [],
                "markdown": "",
                "latex": "",
                "plain_text": "",
                "pages": []
            }
        primary = dict(pages_data[0])
        primary["pages"] = [dict(p) for p in pages_data]
        for idx, b in enumerate(primary.get("blocks", [])):
            logger.info(f"Block #{idx}: type={b.get('type')}, latex={b.get('latex')}, content={b.get('content')}")
        return primary
    except Exception as e:
        logger.error(f"Error processing document: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/recognize-crop")
def recognize_crop(req: CropRequest):
    """
    Recognizes a specific user-selected crop region.
    `target_type` can be 'math', 'chemistry', 'text', or 'auto'.
    """
    try:
        region = pipeline.process_crop(
            req.image_base64, target_type=req.target_type, bbox=req.bbox
        )
        return region.to_dict()
    except Exception as e:
        logger.error(f"Error processing crop: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/scan-math")
def scan_math(req: CropRequest):
    """
    Direct endpoint specifically for scanning an image and converting it into proper LaTeX.
    Supports single formulas, mixed prose questions, and multi-line exam questions.
    """
    try:
        if req.bbox:
            region = pipeline.process_crop(
                req.image_base64, target_type="math", bbox=req.bbox
            )
            return {
                "status": "success",
                "latex": region.latex or region.content,
                "content": region.content,
                "confidence": region.confidence,
                "raw_output": region.metadata.get("raw_output", "") if region.metadata else ""
            }

        # Full image: execute pipeline layout detection to segment text and math cleanly
        cv_img = ensure_cv2_image(req.image_base64)
        doc = pipeline.process_image(cv_img)
        blocks_data = [
            b.model_dump() if hasattr(b, "model_dump") else (b.dict() if hasattr(b, "dict") else b.__dict__)
            for b in doc.blocks
        ]

        composite_latex = doc.markdown or doc.latex_document
        if not composite_latex and doc.blocks:
            composite_latex = "\n\n".join(b.latex or b.content for b in doc.blocks if (b.latex or b.content))

        return {
            "status": "success",
            "latex": composite_latex,
            "content": doc.plain_text,
            "blocks": blocks_data,
            "confidence": 0.95
        }
    except Exception as e:
        logger.error(f"Error scanning math: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/evaluate/math")
def evaluate_math(req: EvaluateMathRequest):
    return ScientificEvaluator.evaluate_math(req.predicted_latex, req.ground_truth_latex)


@app.post("/evaluate/chemistry")
def evaluate_chemistry(req: EvaluateChemRequest):
    return ScientificEvaluator.evaluate_chemistry(req.predicted_smiles, req.ground_truth_smiles)


@app.post("/evaluate/text")
def evaluate_text(req: EvaluateTextRequest):
    return ScientificEvaluator.evaluate_text(req.predicted_text, req.ground_truth_text)


@app.post("/ocr/latex")
async def ocr_latex_endpoint(request: Request):
    """
    Dedicated Mathpix-style endpoint for single and multi-line equations.
    Accepts:
    - multipart/form-data: 'file' (PNG, JPG, WebP <= 10MB) + optional 'provider', 'deskew'
    - application/json: {"image_base64": "...", "provider": "vlm|local", "deskew": true}
    Returns:
    {
        "latex": "\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}",
        "confidence": 0.95,
        "warnings": [],
        "provider": "vlm (gpt-4o-mini)"
    }
    """
    MAX_LATEX_FILE_SIZE = 10 * 1024 * 1024  # 10 MB
    LATEX_ALLOWED_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}

    content_type = request.headers.get("content-type", "")
    image_bytes: Optional[bytes] = None
    provider_name: Optional[str] = None
    api_key: Optional[str] = request.headers.get("x-vlm-api-key")
    model_name: Optional[str] = request.headers.get("x-vlm-model")
    deskew = True

    try:
        if "application/json" in content_type:
            body = await request.json()
            provider_name = body.get("provider")
            api_key = body.get("api_key") or api_key
            model_name = body.get("model") or model_name
            deskew = bool(body.get("deskew", True))
            raw_b64 = body.get("image_base64") or body.get("image")
            if not raw_b64:
                raise HTTPException(status_code=400, detail="Missing 'image_base64' in JSON body")
            if "base64," in raw_b64:
                raw_b64 = raw_b64.split("base64,")[1]
            try:
                image_bytes = base64.b64decode(raw_b64)
            except Exception:
                raise HTTPException(status_code=400, detail="Invalid base64 encoding")
            if len(image_bytes) > MAX_LATEX_FILE_SIZE:
                raise HTTPException(
                    status_code=413,
                    detail=f"Image exceeds maximum allowed size of {MAX_LATEX_FILE_SIZE // (1024 * 1024)}MB",
                )
        else:
            form = await request.form()
            provider_name = form.get("provider")
            if provider_name is not None:
                provider_name = str(provider_name)
            deskew_val = form.get("deskew")
            if deskew_val is not None:
                deskew = str(deskew_val).lower() in ("true", "1", "yes")

            form_key = form.get("api_key")
            if form_key:
                api_key = str(form_key)
            form_model = form.get("model")
            if form_model:
                model_name = str(form_model)

            file_obj = form.get("file")
            if not file_obj or not hasattr(file_obj, "read"):
                # Check for base64 in form
                b64_val = form.get("image_base64")
                if b64_val and isinstance(b64_val, str):
                    if "base64," in b64_val:
                        b64_val = b64_val.split("base64,")[1]
                    image_bytes = base64.b64decode(b64_val)
                else:
                    raise HTTPException(status_code=400, detail="No image file provided in request.")
            else:
                filename = getattr(file_obj, "filename", "upload.png")
                _, ext = os.path.splitext(filename.lower())
                if ext and ext not in LATEX_ALLOWED_EXTENSIONS:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Unsupported file format '{ext}'. Allowed: {', '.join(sorted(LATEX_ALLOWED_EXTENSIONS))}",
                    )
                image_bytes = await file_obj.read()
                if len(image_bytes) > MAX_LATEX_FILE_SIZE:
                    raise HTTPException(
                        status_code=413,
                        detail=f"File exceeds maximum allowed size of {MAX_LATEX_FILE_SIZE // (1024 * 1024)}MB",
                    )

        if not image_bytes or len(image_bytes) == 0:
            raise HTTPException(status_code=400, detail="Provided image is empty (0 bytes).")

        result = recognize_latex(
            image_bytes,
            provider_name=provider_name,
            deskew=deskew,
            api_key=api_key,
            model=model_name,
        )
        return result.to_dict()

    except HTTPException:
        raise
    except ValueError as ve:
        logger.warning(f"Validation error in /ocr/latex: {ve}")
        raise HTTPException(status_code=400, detail=str(ve))
    except RuntimeError as re_err:
        logger.error(f"Runtime error in /ocr/latex: {re_err}")
        raise HTTPException(status_code=500, detail=str(re_err))
    except Exception as e:
        logger.error(f"Unhandled error in /ocr/latex: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
