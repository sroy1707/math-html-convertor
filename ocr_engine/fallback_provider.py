"""
Pluggable Fallback Provider Interface for Scientific Recognition.

Architectural Rule:
- 100% free local recognition is the core path.
- The fallback provider interface is OFF by default (FALLBACK_ENABLED=0).
- External fallback services require explicit user opting-in via environment variables.
"""

from __future__ import annotations
import os
import logging
from abc import ABC, abstractmethod
from typing import Optional, Dict, Any

logger = logging.getLogger(__name__)


class BaseFallbackProvider(ABC):
    """Abstract interface for optional recognition fallback providers."""

    @abstractmethod
    def is_enabled(self) -> bool:
        """Returns True if the fallback provider is configured and enabled."""
        pass

    @abstractmethod
    def recognize_image(self, image_bytes: bytes, target_hint: str = "math") -> Optional[str]:
        """
        Attempts recognition via the fallback provider.
        Returns recognized LaTeX/text or None on failure/inactivity.
        """
        pass


class NoOpFallbackProvider(BaseFallbackProvider):
    """Default no-op fallback provider that maintains pure local offline operation."""

    def is_enabled(self) -> bool:
        return False

    def recognize_image(self, image_bytes: bytes, target_hint: str = "math") -> Optional[str]:
        return None


class VisionLLMFallbackProvider(BaseFallbackProvider):
    """
    Pluggable vision LLM fallback provider.
    Active ONLY when FALLBACK_ENABLED=1 and a valid provider endpoint/key is set.
    """

    def __init__(self):
        self.enabled = os.environ.get("FALLBACK_ENABLED", "0").lower() in ("1", "true", "yes")
        self.api_endpoint = os.environ.get("FALLBACK_API_ENDPOINT", "")
        self.api_key = os.environ.get("FALLBACK_API_KEY", "")

    def is_enabled(self) -> bool:
        return self.enabled and bool(self.api_endpoint)

    def recognize_image(self, image_bytes: bytes, target_hint: str = "math") -> Optional[str]:
        if not self.is_enabled():
            return None
        logger.info(f"Fallback vision provider triggered with hint: {target_hint}")
        # Implementation hook for custom fallback endpoint
        try:
            import urllib.request
            import base64
            import json

            b64_img = base64.b64encode(image_bytes).decode("utf-8")
            payload = json.dumps({
                "image": b64_img,
                "hint": target_hint,
                "prompt": "Convert this scientific image directly into standard LaTeX."
            }).encode("utf-8")

            req = urllib.request.Request(
                self.api_endpoint,
                data=payload,
                headers={
                    "Content-Type": "application/json",
                    "Authorization": f"Bearer {self.api_key}" if self.api_key else ""
                }
            )
            with urllib.request.urlopen(req, timeout=10) as response:
                if response.status == 200:
                    data = json.loads(response.read().decode("utf-8"))
                    return data.get("latex")
        except Exception as e:
            logger.warning(f"Fallback provider call failed: {e}")
            return None
        return None


def get_fallback_provider() -> BaseFallbackProvider:
    """Returns the configured fallback provider."""
    if os.environ.get("FALLBACK_ENABLED", "0").lower() in ("1", "true", "yes"):
        return VisionLLMFallbackProvider()
    return NoOpFallbackProvider()
