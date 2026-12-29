import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path

run = json.load(sys.stdin)
with zipfile.ZipFile(sys.stdout.buffer, "w") as archive:
    archive.writestr("run.json", json.dumps(run, indent=2))
    conditioning = run["cells"][0]["plan"].get("conditioning")
    if conditioning:
        source = conditioning["reference"]
        image = Path(".station/renders", source["job"] + ".png").read_bytes()
        if hashlib.sha256(image).hexdigest() != source["sha256"]:
            raise ValueError("Conditioning source changed")
        archive.writestr("input/" + conditioning["filename"], image)
        pose = conditioning.get("pose")
        if conditioning.get("mode") == "split_control" and pose is not None:
            raise ValueError("split_control must not carry a pose guide")
        if pose:
            guides = Path(__file__).resolve().parent.parent / "dist" / "pose-guides"
            if not re.fullmatch(r"[a-z]+", str(pose.get("key", ""))):
                raise ValueError("Unknown pose guide")
            guide = guides / (pose["key"] + ".png")
            if not guide.is_file():
                raise ValueError("Unknown pose guide")
            data = guide.read_bytes()
            digest = hashlib.sha256(data).hexdigest()
            if digest != pose["sha256"] or pose["filename"] != "pose-" + digest + ".png":
                raise ValueError("Pose guide changed")
            archive.writestr("input/" + pose["filename"], data)
    lora_entries = []
    for cell in run["cells"]:
        lora = cell["plan"].get("lora")
        if lora:
            if lora.get("version") != 1:
                raise ValueError("Unsupported character LoRA version")
            if lora.get("loader") not in ("LoraLoader", "LoraLoaderModelOnly"):
                raise ValueError("Unsupported character LoRA loader")
            manifest = lora.get("manifest") or {}
            name = str(manifest.get("name", ""))
            if (
                not name
                or name.startswith("/")
                or "\\" in name
                or not name.endswith(".safetensors")
                or any(seg in ("", ".", "..") for seg in name.split("/"))
            ):
                raise ValueError("Invalid character LoRA filename")
            digest = str(manifest.get("sha256", ""))
            if not re.fullmatch(r"[a-f0-9]{64}", digest):
                raise ValueError("Invalid character LoRA SHA-256")
            lic = str(manifest.get("license", "")).strip()
            if not lic or not str(manifest.get("trainingBase", "")).strip() or not str(manifest.get("dataset", "")).strip():
                raise ValueError("Incomplete character LoRA provenance")
            cleared = manifest.get("commercialCleared")
            if not isinstance(cleared, bool):
                raise ValueError("Invalid character LoRA commercialCleared flag")
            if cleared and re.search(r"non[- ]?commercial|circlestone|(?<![a-z0-9])nc(?![a-z0-9])", lic, re.IGNORECASE):
                raise ValueError("Restricted LoRA license cannot be commercialCleared")
            model_key = "loras/" + name
            for attempt in cell["attempts"]:
                hashes = (attempt.get("snapshot") or {}).get("modelHashes") or {}
                if lora.get("active") and model_key in hashes and hashes[model_key] != digest:
                    raise ValueError("Character LoRA SHA-256 mismatch in attempt snapshot")
            lora_entries.append({
                "cell": cell.get("n"),
                "prefix": cell["plan"].get("prefix"),
                "controlPrefix": cell["plan"].get("controlPrefix"),
                "active": bool(lora.get("active")),
                "loader": lora.get("loader"),
                "strengthModel": lora.get("strengthModel"),
                "strengthClip": lora.get("strengthClip"),
                "trigger": lora.get("trigger", ""),
                "manifest": manifest,
            })
    if lora_entries:
        archive.writestr("lora/manifest.json", json.dumps({"version": 1, "cells": lora_entries}, indent=2))
    inpaint_entries = []
    staged_inpaint_inputs = set()
    for cell in run["cells"]:
        inpaint = cell["plan"].get("inpaint")
        if inpaint:
            if inpaint.get("version") != 1:
                raise ValueError("Unsupported inpaint template version")
            src = inpaint.get("source") or {}
            msk = inpaint.get("mask") or {}
            for prefix_tag, item, label in (
                ("inpaint-src", src, "inpaint source"),
                ("inpaint-mask", msk, "inpaint mask"),
            ):
                job_id = str(item.get("job", ""))
                digest = str(item.get("sha256", ""))
                fname = str(item.get("filename", ""))
                if not re.fullmatch(r"[A-Za-z0-9._-]{1,128}", job_id):
                    raise ValueError(f"Invalid {label} job ID")
                if not re.fullmatch(r"[a-f0-9]{64}", digest):
                    raise ValueError(f"Invalid {label} SHA-256")
                if fname != f"{prefix_tag}-{digest}.png":
                    raise ValueError(f"Invalid {label} filename")
                img_path = Path(".station/renders", job_id + ".png")
                if not img_path.is_file():
                    raise ValueError(f"Missing cached {label} PNG")
                img_bytes = img_path.read_bytes()
                if hashlib.sha256(img_bytes).hexdigest() != digest:
                    raise ValueError(f"{label} PNG changed")
                arc_name = "inpaint/input/" + fname
                if arc_name not in staged_inpaint_inputs:
                    archive.writestr(arc_name, img_bytes)
                    staged_inpaint_inputs.add(arc_name)
            inpaint_entries.append({
                "cell": cell.get("n"),
                "prefix": cell["plan"].get("prefix"),
                "controlJob": cell["plan"].get("controlJob"),
                "target": inpaint.get("target"),
                "denoise": inpaint.get("denoise"),
                "seed": inpaint.get("seed"),
                "crop": inpaint.get("crop"),
                "workSize": inpaint.get("workSize"),
                "sampler": inpaint.get("sampler"),
                "scheduler": inpaint.get("scheduler"),
                "steps": inpaint.get("steps"),
                "cfg": inpaint.get("cfg"),
                "differentialStrength": inpaint.get("differentialStrength"),
                "source": src,
                "mask": msk,
                "lora": inpaint.get("lora"),
            })
    if inpaint_entries:
        archive.writestr("inpaint/manifest.json", json.dumps({"version": 1, "cells": inpaint_entries}, indent=2))
    upscale_entries = []
    staged_upscale_inputs = set()
    for cell in run["cells"]:
        upscale = cell["plan"].get("upscale")
        if upscale:
            if upscale.get("version") != 1:
                raise ValueError("Unsupported upscale template version")
            src = upscale.get("source") or {}
            job_id = str(src.get("job", ""))
            digest = str(src.get("sha256", ""))
            fname = str(src.get("filename", ""))
            if not re.fullmatch(r"[A-Za-z0-9._-]{1,128}", job_id):
                raise ValueError("Invalid upscale source job ID")
            if not re.fullmatch(r"[a-f0-9]{64}", digest):
                raise ValueError("Invalid upscale source SHA-256")
            if fname != f"upscale-src-{digest}.png":
                raise ValueError("Invalid upscale source filename")
            img_path = Path(".station/renders", job_id + ".png")
            if not img_path.is_file():
                raise ValueError("Missing cached upscale source PNG")
            img_bytes = img_path.read_bytes()
            if hashlib.sha256(img_bytes).hexdigest() != digest:
                raise ValueError("upscale source PNG changed")
            arc_name = "upscale/input/" + fname
            if arc_name not in staged_upscale_inputs:
                archive.writestr(arc_name, img_bytes)
                staged_upscale_inputs.add(arc_name)
            upscaler = upscale.get("upscaler")
            if upscaler:
                uname = str(upscaler.get("name", ""))
                udigest = str(upscaler.get("sha256", ""))
                if not re.fullmatch(r"[a-f0-9]{64}", udigest):
                    raise ValueError("Invalid upscaler SHA-256")
                model_key = "upscale_models/" + uname
                for attempt in cell["attempts"]:
                    hashes = (attempt.get("snapshot") or {}).get("modelHashes") or {}
                    if model_key in hashes and hashes[model_key] != udigest:
                        raise ValueError("Upscaler SHA-256 mismatch in attempt snapshot")
            upscale_entries.append({
                "cell": cell.get("n"),
                "prefix": cell["plan"].get("prefix"),
                "controlJob": cell["plan"].get("controlJob"),
                "mode": upscale.get("mode"),
                "scaleFactor": upscale.get("scaleFactor"),
                "targetWidth": upscale.get("targetWidth"),
                "targetHeight": upscale.get("targetHeight"),
                "scaleMethod": upscale.get("scaleMethod"),
                "upscaler": upscaler,
                "tile": upscale.get("tile"),
                "refine": upscale.get("refine"),
                "lora": upscale.get("lora"),
                "source": src,
            })
    if upscale_entries:
        archive.writestr("upscale/manifest.json", json.dumps({"version": 1, "cells": upscale_entries}, indent=2))
    written_controls = set()
    for cell in run["cells"]:
        control = cell["plan"].get("controlJob")
        if control and control not in written_controls:
            original = Path(".station/renders", control + ".png")
            if original.is_file():
                archive.write(original, "controls/" + original.name)
                written_controls.add(control)
        for attempt in cell["attempts"]:
            job = attempt["job"]
            archive.writestr(job + ".json", json.dumps(attempt["snapshot"]["graph"], indent=2))
            image = Path(".station/renders", job + ".png")
            if image.is_file():
                archive.write(image, image.name)
    references = {item["reference"] for item in run["assessments"]}
    if run.get("approval"):
        approved = run["approval"]
        image = Path(".station/renders", approved["job"] + ".png")
        data = image.read_bytes()
        if hashlib.sha256(data).hexdigest() != approved["sha256"]:
            raise ValueError("Approved reference changed")
        archive.writestr("references/" + image.name, data)
        archive.writestr("references/approval.json", json.dumps(approved, indent=2))
    if run["reference"]:
        references.add(run["reference"])
    if run.get("approval"):
        references.discard(run["approval"]["job"])
    for job in sorted(references):
        image = Path(".station/renders", job + ".png")
        if image.is_file() and image.name not in archive.namelist():
            archive.write(image, "references/" + image.name)
