"""Decode only Station-validated bytes, never a filename supplied by a client."""
import base64
import io
import json
import sys
from PIL import Image, ImageOps

with Image.open(io.BytesIO(sys.stdin.buffer.read()), formats=["PNG", "JPEG", "WEBP"]) as image:
    if image.width * image.height > 40_000_000:
        raise ValueError("Pixel limit exceeded")
    image.load()
    prompt = image.info.get("prompt")
    result = {"width": image.width, "height": image.height}
    if isinstance(prompt, str) and len(prompt.encode()) <= 1_000_000:
        result["prompt"] = prompt
    image.thumbnail((480, 480))
    thumb = ImageOps.exif_transpose(image).convert("RGB")
    buf = io.BytesIO()
    thumb.save(buf, format="JPEG", quality=82)
    result["thumbnail"] = base64.b64encode(buf.getvalue()).decode()
    print(json.dumps(result, ensure_ascii=False))
