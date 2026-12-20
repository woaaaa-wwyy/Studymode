#!/usr/bin/env python3
"""
KB Forge — Stage 1B (MinerU v4 Cloud API & Local ZIP Adapter):
Converts a PDF (or sliced page range) via MinerU v4 Cloud API, or imports an
already-downloaded MinerU result ZIP, directly into KB Pack Standard v1's
Stage-1 output (`parsed/pages.jsonl`, `assets/figures.json`)
so Stage 2 skips visual OCR and runs deterministic Markdown + LLM indexing.

Usage:
  # Cloud API mode (requires MINERU_API_TOKEN env var or --token):
  python forge/stage1_mineru.py --pdf book.pdf --course cheng-physics --pages 130-135

  # Offline ZIP import mode (e.g. downloaded from mineru.net web UI):
  python forge/stage1_mineru.py --mineru-zip result.zip --course cheng-physics --page-offset 129
"""

import argparse
import http.client
import io
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

try:
    import pymupdf as fitz  # PyMuPDF
except ImportError:
    try:
        import fitz
    except ImportError:
        fitz = None

MINERU_API_BASE = os.environ.get("MINERU_API_BASE", "https://mineru.net/api/v4").rstrip("/")


def parse_page_ranges(spec: str, total_pages: int):
    pages = set()
    for part in spec.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            a, b = part.split("-", 1)
            for p in range(max(1, int(a)), min(total_pages, int(b)) + 1):
                pages.add(p)
        else:
            p = int(part)
            if 1 <= p <= total_pages:
                pages.add(p)
    return sorted(pages)


def slice_pdf(pdf_path: Path, page_spec: str, out_pdf: Path):
    if fitz is None:
        raise RuntimeError("PyMuPDF (fitz) is required to slice PDF pages.")
    doc = fitz.open(str(pdf_path))
    selected = parse_page_ranges(page_spec, doc.page_count) if page_spec else list(range(1, doc.page_count + 1))
    if not selected:
        raise ValueError(f"No valid pages selected from '{page_spec}' (total={doc.page_count}).")
    out = fitz.open()
    for p in selected:
        out.insert_pdf(doc, from_page=p - 1, to_page=p - 1)
    out.save(str(out_pdf))
    out.close()
    doc.close()
    return selected


def http_json(url: str, method: str = "GET", headers=None, payload=None, timeout: int = 60):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def download_bytes(url: str, timeout: int = 180) -> bytes:
    last_err = None
    for attempt in range(1, 3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "StudyV4-MinerU/1.0"})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except Exception as exc:
            last_err = exc
            time.sleep(1.5 * attempt)
    # Fallback to system curl (handles Windows proxy / CDN TLS quirks cleanly)
    curl_bin = shutil.which("curl.exe") or shutil.which("curl")
    if curl_bin:
        proc = subprocess.run([curl_bin, "-fsSL", "--retry", "2", url], capture_output=True, timeout=timeout)
        if proc.returncode == 0 and proc.stdout:
            return proc.stdout
    raise RuntimeError(f"Failed to download MinerU result zip: {last_err}")


def poll_mineru_batch(batch_id: str, token: str, poll_sec: int = 4, max_wait: int = 600) -> bytes:
    t0 = time.time()
    while True:
        if time.time() - t0 > max_wait:
            raise TimeoutError(f"MinerU batch {batch_id} timed out after {max_wait}s")
        st = http_json(
            f"{MINERU_API_BASE}/extract-results/batch/{batch_id}",
            method="GET",
            headers={"Authorization": f"Bearer {token}", "Accept": "*/*"},
        )
        if st.get("code") != 0:
            raise RuntimeError(f"MinerU poll failed: {st}")
        item = (st.get("data", {}).get("extract_result") or [{}])[0]
        state = item.get("state", "unknown")
        prog = item.get("extract_progress") or {}
        if prog:
            print(f"[mineru] state={state} pages={prog.get('extracted_pages','?')}/{prog.get('total_pages','?')}", flush=True)
        else:
            print(f"[mineru] state={state}", flush=True)
        if state == "done":
            zip_url = item.get("full_zip_url")
            if not zip_url:
                raise RuntimeError(f"MinerU done but missing full_zip_url: {item}")
            print(f"[mineru] downloading result zip...", flush=True)
            return download_bytes(zip_url, timeout=180)
        if state == "failed":
            raise RuntimeError(f"MinerU extraction failed: {item.get('err_msg') or item}")
        time.sleep(poll_sec)


def run_mineru_cloud(slice_path: Path, token: str, model_version: str = "vlm", poll_sec: int = 4, max_wait: int = 600):
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {token}",
    }
    print(f"[mineru] requesting upload URL for {slice_path.name} (model={model_version})...", flush=True)
    init = http_json(
        f"{MINERU_API_BASE}/file-urls/batch",
        method="POST",
        headers=headers,
        payload={
            "enable_formula": True,
            "enable_table": True,
            "model_version": model_version,
            "files": [{"name": slice_path.name, "is_ocr": True, "data_id": slice_path.stem}],
        },
    )
    if init.get("code") != 0:
        raise RuntimeError(f"MinerU init failed: {init}")

    batch_id = init["data"]["batch_id"]
    upload_url = init["data"]["file_urls"][0]
    print(f"[mineru] uploading slice ({slice_path.stat().st_size // 1024} KB) to batch {batch_id}...", flush=True)

    pdf_bytes = slice_path.read_bytes()
    parsed_u = urllib.parse.urlsplit(upload_url)
    conn_cls = http.client.HTTPSConnection if parsed_u.scheme == "https" else http.client.HTTPConnection
    conn = conn_cls(parsed_u.netloc, timeout=180)
    path_q = parsed_u.path + (f"?{parsed_u.query}" if parsed_u.query else "")
    conn.request("PUT", path_q, body=pdf_bytes, headers={"Content-Length": str(len(pdf_bytes))})
    resp = conn.getresponse()
    err_body = resp.read().decode("utf-8", errors="replace") if resp.status not in (200, 201, 204) else ""
    conn.close()
    if resp.status not in (200, 201, 204):
        raise RuntimeError(f"MinerU PUT upload failed: HTTP {resp.status} {err_body[:200]}")

    return poll_mineru_batch(batch_id, token=token, poll_sec=poll_sec, max_wait=max_wait)


def convert_mineru_zip(zip_bytes: bytes, kb_dir: Path, page_map: list, page_offset: int = 0):
    parsed_dir = kb_dir / "parsed"
    assets_dir = kb_dir / "assets"
    parsed_dir.mkdir(parents=True, exist_ok=True)
    assets_dir.mkdir(parents=True, exist_ok=True)

    extract_dir = parsed_dir / "mineru_raw"
    if extract_dir.exists():
        shutil.rmtree(extract_dir)
    extract_dir.mkdir(parents=True, exist_ok=True)

    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
        entries = zf.infolist()
        if len(entries) > 20000 or sum(x.file_size for x in entries) > 2 * 1024**3:
            raise ValueError("MinerU ZIP exceeds import limits (20000 entries / 2 GiB)")
        zf.extractall(extract_dir)

    content_list_files = list(extract_dir.rglob("*_content_list.json"))
    content_list_files.extend(extract_dir.rglob("content_list.json"))
    if len(content_list_files) > 1:
        raise ValueError("Multiple MinerU content lists. Import one book at a time.")
    full_md_files = list(extract_dir.rglob("*.md"))

    def resolve_pdf_page(page_idx: int) -> int:
        if page_map and 0 <= page_idx < len(page_map):
            return int(page_map[page_idx])
        return int(page_idx) + 1 + page_offset

    figures = []
    fig_counter = 0
    page_blocks = {}  # pdf_page -> list[str]
    page_figs = {}    # pdf_page -> list[fig_id]

    if content_list_files:
        items = json.loads(content_list_files[0].read_text(encoding="utf-8"))
        base_dir = content_list_files[0].parent
        if not isinstance(items, list) or not items:
            raise ValueError("Expected a non-empty MinerU content list")
        for it in items:
            if not isinstance(it, dict) or it.get("page_idx") is None:
                raise ValueError("Missing MinerU page_idx; cannot locate source page")
            pdf_page = resolve_pdf_page(int(it.get("page_idx", 0)))
            page_blocks.setdefault(pdf_page, [])
            page_figs.setdefault(pdf_page, [])
            itype = it.get("type", "text")

            if itype == "text":
                txt = (it.get("text") or "").strip()
                if not txt:
                    continue
                lvl = it.get("text_level")
                if isinstance(lvl, int) and 1 <= lvl <= 4:
                    page_blocks[pdf_page].append(f"{'#' * (lvl + 1)} {txt}")
                else:
                    page_blocks[pdf_page].append(txt)
            elif itype == "equation":
                eq = (it.get("text") or "").strip()
                if eq:
                    if not eq.startswith("$$"):
                        eq = f"$$\n{eq}\n$$"
                    page_blocks[pdf_page].append(eq)
            elif itype == "table":
                body = (it.get("table_body") or it.get("text") or "").strip()
                captions = it.get("table_caption") or []
                cap = (captions if isinstance(captions, str) else " ".join(captions)).strip()
                if cap:
                    page_blocks[pdf_page].append(f"**{cap}**")
                if body:
                    page_blocks[pdf_page].append(body)
            elif itype == "image":
                img_rel = it.get("img_path") or ""
                src_img = base_dir / img_rel if img_rel else None
                if not src_img or not src_img.resolve().is_relative_to(extract_dir.resolve()) or not src_img.is_file():
                    raise ValueError("Missing image or invalid archive image path")
                if src_img.suffix.lower() not in {'.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'}:
                    raise ValueError("Unsupported MinerU image format")
                fig_counter += 1
                ext = src_img.suffix.lower() or ".png"
                fig_id = f"fig-p{pdf_page}-{fig_counter}"
                dst_name = f"{fig_id}{ext}"
                shutil.copy2(src_img, assets_dir / dst_name)
                captions = it.get("img_caption") or []
                cap = (captions if isinstance(captions, str) else " ".join(captions)).strip() or f"图 p{pdf_page}-{fig_counter}"
                figures.append({
                    "fig_id": fig_id,
                    "pdf_page": pdf_page,
                    "file": dst_name,
                    "caption": cap,
                    "source": "mineru",
                })
                page_figs[pdf_page].append(fig_id)
    elif full_md_files:
        if len(full_md_files) != 1:
            raise ValueError("Ambiguous Markdown fallback: expected one document")
        print("[mineru] No content list. Markdown imported as one section, without original pagination.", flush=True)
        md_text = full_md_files[0].read_text(encoding="utf-8")
        pdf_page = resolve_pdf_page(0)
        page_blocks[pdf_page] = [md_text.strip()]
        page_figs[pdf_page] = []
    else:
        raise RuntimeError("MinerU zip contained neither *_content_list.json nor *.md")


    pages_jsonl_lines = []
    for pdf_page in sorted(page_blocks.keys()):
        md = "\n\n".join(page_blocks[pdf_page]).strip()
        pages_jsonl_lines.append(json.dumps({
            "pdf_page": pdf_page,
            "raw_text": md,
            "needs_ocr": False,
            "engine": "mineru",
            "figure_refs": page_figs.get(pdf_page, []),
        }, ensure_ascii=False))

    (parsed_dir / "pages.jsonl").write_text("\n".join(pages_jsonl_lines) + "\n", encoding="utf-8")
    (assets_dir / "figures.json").write_text(json.dumps(figures, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[stage1-mineru] pages={len(page_blocks)} figures={len(figures)} status=ready_for_stage2", flush=True)


def main():
    ap = argparse.ArgumentParser(description="KB Forge Stage 1B — MinerU v4 Cloud / ZIP Adapter")
    ap.add_argument("--pdf", default="", help="Local PDF path (Cloud API mode)")
    ap.add_argument("--mineru-zip", default="", help="Already-downloaded MinerU ZIP path (offline import mode)")
    ap.add_argument("--course", required=True, help="Target course_id under data/kb/")
    ap.add_argument("--pages", default="", help="Page ranges, e.g. 130-135")
    ap.add_argument("--page-offset", type=int, default=0, help="Page offset when using --mineru-zip")
    ap.add_argument("--batch-id", default="", help="Resume an already-submitted MinerU batch_id")
    ap.add_argument("--model-version", default="vlm", choices=["vlm", "pipeline"], help="MinerU v4 model_version")
    ap.add_argument("--token", default="", help="MinerU API token (or MINERU_API_TOKEN env var)")
    args = ap.parse_args()

    if not re.fullmatch(r'[a-zA-Z0-9_\u4e00-\u9fa5-]{1,64}', args.course):
        ap.error('Invalid course ID')
    study_root = Path(os.environ.get('STUDY_ROOT') or Path(__file__).resolve().parent.parent / "data")
    kb_dir = study_root / "kb" / args.course
    (kb_dir / "parsed").mkdir(parents=True, exist_ok=True)

    if args.mineru_zip:
        zip_path = Path(args.mineru_zip)
        if not zip_path.exists():
            print(f"ERROR: MinerU zip not found: {zip_path}", file=sys.stderr)
            sys.exit(1)
        convert_mineru_zip(zip_path.read_bytes(), kb_dir, page_map=[], page_offset=args.page_offset)
        return

    token = (args.token or os.environ.get("MINERU_API_TOKEN") or "").strip()
    if not token:
        print("ERROR: Missing MINERU_API_TOKEN. Get a free token at https://mineru.net/apiManage/token or pass --mineru-zip.", file=sys.stderr)
        sys.exit(2)

    if args.batch_id:
        page_map = parse_page_ranges(args.pages, 99999) if args.pages else []
        zip_bytes = poll_mineru_batch(args.batch_id, token=token)
        convert_mineru_zip(zip_bytes, kb_dir, page_map=page_map, page_offset=args.page_offset)
        return

    if not args.pdf:
        print("ERROR: Either --pdf (Cloud API), --batch-id, or --mineru-zip is required.", file=sys.stderr)
        sys.exit(1)

    slice_path = kb_dir / "parsed" / "mineru_slice.pdf"
    selected_pages = slice_pdf(Path(args.pdf), args.pages, slice_path)
    zip_bytes = run_mineru_cloud(slice_path, token=token, model_version=args.model_version)
    convert_mineru_zip(zip_bytes, kb_dir, page_map=selected_pages)


if __name__ == "__main__":
    main()
