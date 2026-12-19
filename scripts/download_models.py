#!/usr/bin/env python3
"""
Pre-downloads and verifies all local models for offline inference.
- pix2tex (LaTeX-OCR weights: ViT + ResNet)
- Tesseract OCR installation & language packs
- RDKit cheminformatics environment
"""

import os
import sys
import logging

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("download_models")


def setup_pix2tex_weights():
    logger.info("Checking and downloading pix2tex (LaTeX-OCR) weights...")
    try:
        os.environ["NO_ALBUMENTATIONS_UPDATE"] = "1"
        from pix2tex.cli import LatexOCR
        from PIL import Image
        import numpy as np

        # Instantiate model to trigger weights download into local cache
        model = LatexOCR()
        # Run a quick dummy forward pass to warm up
        dummy = Image.fromarray(np.full((50, 150, 3), 255, dtype=np.uint8))
        res = model(dummy)
        logger.info(f"✓ pix2tex LaTeX-OCR weights verified successfully! (Warmup returned: '{res}')")
        return True
    except Exception as e:
        logger.error(f"✗ Failed to download/warmup pix2tex: {e}")
        return False


def verify_tesseract():
    logger.info("Verifying Tesseract OCR engine...")
    try:
        import pytesseract
        ver = pytesseract.get_tesseract_version()
        langs = pytesseract.get_languages()
        logger.info(f"✓ Tesseract OCR version {ver} verified. Available languages: {langs}")
        return True
    except Exception as e:
        logger.error(f"✗ Tesseract check failed: {e}")
        return False


def verify_rdkit():
    logger.info("Verifying RDKit cheminformatics installation...")
    try:
        from rdkit import Chem
        m = Chem.MolFromSmiles("CC(=O)O")
        if m is not None:
            logger.info("✓ RDKit cheminformatics verified successfully (Acetic acid parsed).")
            return True
        else:
            logger.warning("! RDKit installed but failed to parse simple SMILES.")
            return False
    except Exception as e:
        logger.error(f"✗ RDKit check failed: {e}")
        return False


def main():
    logger.info("=== Equawrite Scientific Model Preloader & Verification ===")
    p2t_ok = setup_pix2tex_weights()
    tess_ok = verify_tesseract()
    rdkit_ok = verify_rdkit()

    if p2t_ok and tess_ok and rdkit_ok:
        logger.info("All scientific recognition models & engines are ready for offline inference!")
        sys.exit(0)
    else:
        logger.warning("Some components reported warnings. See above logs.")
        sys.exit(1)


if __name__ == "__main__":
    main()
