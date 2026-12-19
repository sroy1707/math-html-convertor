"""
Command Line Interface for Equawrite Scientific OCR Engine.
Allows direct execution and standalone batch processing.
Usage:
    python3 -m ocr_engine.cli --input /path/to/image_or_pdf.png
    python3 -m ocr_engine.cli --crop /path/to/crop.png --type math
"""

from __future__ import annotations
import warnings
warnings.filterwarnings("ignore")
import os
os.environ["PYTHONWARNINGS"] = "ignore"
os.environ["NO_ALBUMENTATIONS_UPDATE"] = "1"

import argparse
import json
import sys
from .pipeline import ScientificOCRPipeline


def main():
    parser = argparse.ArgumentParser(description="Equawrite Scientific OCR CLI")
    parser.add_argument("--input", "-i", help="Path to input image or PDF document")
    parser.add_argument("--crop", "-c", help="Path to input image crop")
    parser.add_argument("--type", "-t", default="auto", choices=["auto", "math", "chemistry", "text"], help="Crop recognition target type")
    parser.add_argument("--dpi", type=int, default=200, help="DPI for PDF rendering")
    parser.add_argument("--device", default=os.environ.get("DEVICE", "auto"), help="Device: auto, cpu, cuda")
    args = parser.parse_args()

    pipeline = ScientificOCRPipeline(device=args.device)

    if args.crop:
        res = pipeline.process_crop(args.crop, target_type=args.type)
        print(json.dumps(res.to_dict(), indent=2))
        return

    if args.input:
        docs = pipeline.process_document(args.input, dpi=args.dpi)
        pages_data = [d.to_dict() for d in docs]
        if pages_data:
            primary = dict(pages_data[0])
            primary["pages"] = [dict(p) for p in pages_data]
            print(json.dumps(primary, indent=2))
        else:
            print(json.dumps({"page_number": 1, "total_pages": 1, "blocks": [], "markdown": "", "latex": "", "plain_text": "", "pages": []}, indent=2))
        return

    # Stdin support
    if not sys.stdin.isatty():
        input_data = sys.stdin.buffer.read()
        docs = pipeline.process_document(input_data, dpi=args.dpi)
        pages_data = [d.to_dict() for d in docs]
        if pages_data:
            primary = dict(pages_data[0])
            primary["pages"] = [dict(p) for p in pages_data]
            print(json.dumps(primary, indent=2))
        else:
            print(json.dumps({"page_number": 1, "total_pages": 1, "blocks": [], "markdown": "", "latex": "", "plain_text": "", "pages": []}, indent=2))
        return

    parser.print_help()


if __name__ == "__main__":
    main()
