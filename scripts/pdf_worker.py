# -*- coding: utf-8 -*-
"""
PDF 信息解析与高清单页渲染工具（基于 PyMuPDF / fitz）
"""
import argparse
import base64
import json
import sys
import pymupdf as fitz  # PyMuPDF

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")


def cmd_info(pdf_path: str):
    """获取 PDF 页数、元信息、目录大纲与每页尺寸"""
    doc = fitz.open(pdf_path)
    try:
        meta = doc.metadata or {}
        toc_raw = doc.get_toc(simple=True) or []
        toc = [
            {"level": int(lvl), "title": str(title), "page": int(page)}
            for (lvl, title, page) in toc_raw[:200]
        ]
        pages = []
        for i in range(len(doc)):
            rect = doc[i].rect
            pages.append({
                "page": i + 1,
                "width": round(float(rect.width), 1),
                "height": round(float(rect.height), 1),
            })
        result = {
            "pageCount": len(doc),
            "title": meta.get("title") or "",
            "author": meta.get("author") or "",
            "toc": toc,
            "pages": pages,
        }
        print(json.dumps(result, ensure_ascii=False))
    finally:
        doc.close()


def cmd_page(pdf_path: str, page_num: int, dpi: int, img_format: str):
    """渲染指定页为 Base64 Data URI 并提取该页纯文本"""
    doc = fitz.open(pdf_path)
    try:
        total = len(doc)
        if page_num < 1 or page_num > total:
            raise ValueError(f"页码超出范围: {page_num}（共 {total} 页）")
        page = doc[page_num - 1]
        clamped_dpi = max(72, min(dpi, 220))
        scale = clamped_dpi / 72.0
        mat = fitz.Matrix(scale, scale)
        pix = page.get_pixmap(matrix=mat, alpha=False)

        if img_format == "png":
            raw = pix.tobytes("png")
            mime = "image/png"
        else:
            raw = pix.tobytes("jpeg", jpg_quality=88)
            mime = "image/jpeg"

        # 若单页编码后过大（超过 650KB 原始字节），自动降采样以保证远低于 1 MiB 协议上限
        if len(raw) > 650_000:
            mat2 = fitz.Matrix(scale * 0.72, scale * 0.72)
            pix = page.get_pixmap(matrix=mat2, alpha=False)
            raw = pix.tobytes("jpeg", jpg_quality=82)
            mime = "image/jpeg"

        b64 = base64.b64encode(raw).decode("ascii")
        text = page.get_text("text").strip()
        if len(text) > 12000:
            text = text[:12000] + "\n...（文本过长已截断）"

        result = {
            "page": page_num,
            "pageCount": total,
            "width": pix.width,
            "height": pix.height,
            "mimeType": mime,
            "dataUri": f"data:{mime};base64,{b64}",
            "text": text,
        }
        print(json.dumps(result, ensure_ascii=False))
    finally:
        doc.close()


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_info = sub.add_parser("info")
    p_info.add_argument("pdf_path")

    p_page = sub.add_parser("page")
    p_page.add_argument("pdf_path")
    p_page.add_argument("page_num", type=int)
    p_page.add_argument("--dpi", type=int, default=144)
    p_page.add_argument("--format", choices=["jpeg", "png"], default="jpeg")

    args = parser.parse_args()
    if args.cmd == "info":
        cmd_info(args.pdf_path)
    elif args.cmd == "page":
        cmd_page(args.pdf_path, args.page_num, args.dpi, args.format)


if __name__ == "__main__":
    main()
