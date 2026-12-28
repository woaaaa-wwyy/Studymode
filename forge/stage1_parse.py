#!/usr/bin/env python3
"""
KB Forge — Stage 1: Layout Parsing, Figure+Caption Cropping & Noise-Page Isolation.

Usage:
  python stage1_parse.py --course linear-algebra --pdf "path/to/book.pdf" --pages 1-30
  python stage1_parse.py --course linear-algebra --pdf "path/to/book.pdf" --mineru-dir "path/to/mineru_out"
"""
import argparse
import os
import json
import re
from pathlib import Path

NOISE_PATTERNS = [
    re.compile(r'^(目\s*录|contents|table of contents)$', re.I),
    re.compile(r'^(致\s*谢|acknowledg(e)?ments?|前\s*言|序\s*言|版权声明|图书在版编目)$', re.I),
]


def parse_page_range(spec: str, total: int) -> list[int]:
    if not spec:
        return list(range(1, total + 1))
    pages = set()
    for part in spec.split(','):
        part = part.strip()
        if '-' in part:
            a, b = part.split('-', 1)
            pages.update(range(max(1, int(a)), min(total, int(b)) + 1))
        elif part:
            p = int(part)
            if 1 <= p <= total:
                pages.add(p)
    return sorted(pages)


def detect_noise_reason(text: str) -> str | None:
    stripped = text.strip()
    if len(stripped) < 12:
        return 'blank_or_tiny'
    lines = [ln.strip() for ln in stripped.splitlines() if ln.strip()]
    first = lines[0] if lines else ''
    for pat in NOISE_PATTERNS:
        if pat.match(first):
            return 'front_or_back_matter'
    # Heuristic: TOC pages have many lines ending with page numbers / leader dots
    toc_lines = sum(1 for ln in lines if re.search(r'(\.{3,}|…{2,}|\s+\d{1,4})$', ln))
    if len(lines) >= 6 and toc_lines / len(lines) >= 0.55:
        return 'toc_page'
    return None


def detect_printed_page(text: str) -> str | None:
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    if not lines:
        return None
    for candidate in (lines[0], lines[-1]):
        if re.fullmatch(r'[-—–\s]*\d{1,4}[-—–\s]*', candidate):
            return re.sub(r'\D', '', candidate)
    return None


def crop_with_padding(page, bbox, out_path: Path, dpi: int = 200, pad_ratio: float = 0.04):
    import fitz  # PyMuPDF

    rect = fitz.Rect(bbox)
    w, h = rect.width, rect.height
    pad_x = max(8.0, w * pad_ratio)
    pad_y = max(8.0, h * pad_ratio)
    padded = fitz.Rect(
        max(page.rect.x0, rect.x0 - pad_x),
        max(page.rect.y0, rect.y0 - pad_y),
        min(page.rect.x1, rect.x1 + pad_x),
        min(page.rect.y1, rect.y1 + pad_y),
    )
    pix = page.get_pixmap(clip=padded, dpi=dpi)
    pix.save(str(out_path))
    return [round(padded.x0, 1), round(padded.y0, 1), round(padded.x1, 1), round(padded.y1, 1)]


def load_mineru_blocks(mineru_dir: Path) -> dict[int, list[dict]]:
    """Index MinerU content_list.json items by 1-based physical page."""
    by_page: dict[int, list[dict]] = {}
    candidates = list(mineru_dir.rglob('*content_list.json'))
    if not candidates:
        return by_page
    items = json.loads(candidates[0].read_text(encoding='utf-8'))
    for item in items:
        p = int(item.get('page_idx', 0)) + 1
        by_page.setdefault(p, []).append(item)
    return by_page


def main():
    ap = argparse.ArgumentParser(description='KB Forge Stage 1: parse PDF pages, crop figures, isolate noise.')
    ap.add_argument('--course', default='', help='Course ID under STUDY_ROOT/kb/')
    ap.add_argument('--pdf', required=True, help='Source PDF path')
    ap.add_argument('--study-root', default=os.environ.get('STUDY_ROOT') or str(Path(__file__).resolve().parent.parent / 'data'))
    ap.add_argument('--pages', default='', help='Optional 1-based page range, e.g. "1-30" or "20-45"')
    ap.add_argument('--mineru-dir', default='', help='Optional MinerU output directory for layout boxes')
    ap.add_argument('--dpi', type=int, default=200)
    ap.add_argument('--force-ocr', action='store_true', help='Ignore embedded PDF text layer and force visual OCR')
    ap.add_argument('--inspect-toc', action='store_true', help='Print PDF page count and TOC JSON without parsing')
    args = ap.parse_args()

    import pymupdf as fitz

    doc = fitz.open(args.pdf)
    if args.inspect_toc:
        raw_toc = doc.get_toc()
        entries = []
        valid = [(lvl, title.strip(), pg) for lvl, title, pg in raw_toc if pg >= 1 and title.strip()]
        for i, (lvl, title, pg) in enumerate(valid):
            end_pg = len(doc)
            for j in range(i + 1, len(valid)):
                if valid[j][0] <= lvl and valid[j][2] >= pg:
                    end_pg = max(pg, valid[j][2] - 1)
                    break
            entries.append({'level': lvl, 'title': title, 'page': pg, 'end_page': end_pg})
        print(json.dumps({'pdf': args.pdf, 'page_count': len(doc), 'toc': entries}, ensure_ascii=False))
        return

    if not re.fullmatch(r'[a-zA-Z0-9_\u4e00-\u9fa5-]{1,64}', args.course):
        ap.error('Invalid course ID')

    kb_dir = Path(args.study_root) / 'kb' / args.course
    parsed_dir = kb_dir / 'parsed'
    pages_img_dir = parsed_dir / 'pages'
    assets_dir = kb_dir / 'assets'
    for d in (parsed_dir, pages_img_dir, assets_dir):
        d.mkdir(parents=True, exist_ok=True)

    selected = parse_page_range(args.pages, len(doc))
    if not selected:
        ap.error('No PDF pages in the requested range')
    mineru_map = load_mineru_blocks(Path(args.mineru_dir)) if args.mineru_dir else {}

    page_records = []
    figures = []
    ignored = []

    for pno in selected:
        page = doc[pno - 1]
        page_img = pages_img_dir / f'p{pno:03d}.png'
        page.get_pixmap(dpi=args.dpi).save(str(page_img))

        text = page.get_text('text') or ''
        needs_ocr = True if args.force_ocr else (len(text.strip()) < 40)
        printed_page = detect_printed_page(text)
        noise_reason = None if needs_ocr else detect_noise_reason(text)

        fig_refs = []
        if not noise_reason:
            # Prefer MinerU figure+caption boxes if supplied; else fall back to PyMuPDF image blocks
            if pno in mineru_map:
                fig_idx = 0
                for blk in mineru_map[pno]:
                    if blk.get('type') == 'image' and blk.get('bbox'):
                        fig_idx += 1
                        fig_id = f'fig_p{pno}_{fig_idx}'
                        out_png = assets_dir / f'{fig_id}.png'
                        # MinerU coords are typically normalized 0..1000
                        x0, y0, x1, y1 = blk['bbox']
                        if max(x0, y0, x1, y1) <= 1000 and (page.rect.width > 0):
                            bbox = [
                                x0 / 1000 * page.rect.width,
                                y0 / 1000 * page.rect.height,
                                x1 / 1000 * page.rect.width,
                                y1 / 1000 * page.rect.height,
                            ]
                        else:
                            bbox = [x0, y0, x1, y1]
                        padded = crop_with_padding(page, bbox, out_png, dpi=args.dpi)
                        caption = ' '.join(blk.get('img_caption') or []).strip()
                        figures.append({
                            'fig_id': fig_id,
                            'file': out_png.name,
                            'pdf_page': pno,
                            'printed_page': printed_page,
                            'bbox': padded,
                            'caption': caption,
                        })
                        fig_refs.append(fig_id)
            elif not needs_ocr:
                fig_idx = 0
                page_area = max(1.0, page.rect.width * page.rect.height)
                for img in page.get_image_info(xrefs=True):
                    bbox = img.get('bbox')
                    if not bbox:
                        continue
                    w, h = bbox[2] - bbox[0], bbox[3] - bbox[1]
                    # Skip tiny icons and full-page / near-full-page scan bitmaps
                    if w < 60 or h < 45:
                        continue
                    if (w * h) / page_area > 0.55 or (w > page.rect.width * 0.78 and h > page.rect.height * 0.72):
                        continue
                    fig_idx += 1
                    fig_id = f'fig_p{pno}_{fig_idx}'
                    out_png = assets_dir / f'{fig_id}.png'
                    padded = crop_with_padding(page, bbox, out_png, dpi=args.dpi)
                    figures.append({
                        'fig_id': fig_id,
                        'file': out_png.name,
                        'pdf_page': pno,
                        'printed_page': printed_page,
                        'bbox': padded,
                        'caption': '',
                    })
                    fig_refs.append(fig_id)

        rec = {
            'pdf_page': pno,
            'printed_page': printed_page,
            'page_image': f'parsed/pages/{page_img.name}',
            'needs_ocr': needs_ocr,
            'ignored_reason': noise_reason,
            'figure_refs': fig_refs,
            'raw_text': text,
        }
        page_records.append(rec)
        if noise_reason:
            ignored.append({'pdf_page': pno, 'reason': noise_reason})

    (parsed_dir / 'pages.jsonl').write_text(
        '\n'.join(json.dumps(r, ensure_ascii=False) for r in page_records) + '\n',
        encoding='utf-8',
    )
    (parsed_dir / 'ignored_pages.json').write_text(
        json.dumps(ignored, ensure_ascii=False, indent=2) + '\n',
        encoding='utf-8',
    )
    (assets_dir / 'figures.json').write_text(
        json.dumps(figures, ensure_ascii=False, indent=2) + '\n',
        encoding='utf-8',
    )

    print(
        f'[stage1] course={args.course} pages={len(selected)} '
        f'needs_ocr={sum(r["needs_ocr"] for r in page_records)} '
        f'figures={len(figures)} ignored={len(ignored)}'
    )


if __name__ == '__main__':
    main()
