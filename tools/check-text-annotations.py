#!/usr/bin/env python3
"""Check that Qur'an and hadith annotation ranges still match their text.

Run with:
    python3 tools/check-text-annotations.py

The check covers both Osmanlıca and Transkripsiyon ranges in both works.
Offsets are zero-based UTF-16 offsets, matching JavaScript string indexing.
"""

from __future__ import annotations

import json
from collections import Counter
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def load_js(path: Path, prefix: str):
    source = path.read_text(encoding="utf-8")
    if not source.startswith(prefix):
        raise ValueError(f"Unexpected JavaScript data wrapper in {path}")
    return json.loads(source[len(prefix):].strip().removesuffix(";"))


def row_text(row):
    return row if isinstance(row, str) else row["text"]


def utf16_length(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2


def js_slice(text: str, start: int, end: int) -> str:
    data = text.encode("utf-16-le")
    return data[start * 2:end * 2].decode("utf-16-le", errors="replace")


def main() -> int:
    editions = {
        "Râbıta": load_js(ROOT / "dist/corpus.js", "window.ARVASI = "),
        "Riyâz": load_js(ROOT / "dist/riyaz.js", "window.ARVASI_RIYAZ = "),
    }
    annotations = load_js(
        ROOT / "dist/text-annotations.js", "window.ARVASI_TEXT_ANNOTATIONS = "
    )
    pages = {
        page["id"]: (edition_name, page)
        for edition_name, edition in editions.items()
        for page in edition["pages"]
    }
    totals = Counter()
    failures = []

    for family in ("quran", "hadith"):
        for page_id, modes in annotations.get(family, {}).items():
            if page_id not in pages:
                failures.append((family, page_id, "", "", "", "unknown page"))
                continue
            edition_name, page = pages[page_id]
            for mode in ("osmanlica", "latince"):
                source = page.get(mode, {}).get("text", [])
                for row_key, items in modes.get(mode, {}).items():
                    row_index = int(row_key)
                    for item in items:
                        totals[(edition_name, family)] += 1
                        if len(item) < 2 or not isinstance(item[0], int) or not isinstance(item[1], str):
                            failures.append((family, page_id, mode, row_index, "", "invalid record"))
                            continue
                        start, surface = item[:2]
                        if not 0 <= row_index < len(source):
                            failures.append((family, page_id, mode, row_index, surface, "row out of range"))
                            continue
                        text = row_text(source[row_index])
                        end = start + utf16_length(surface)
                        if start < 0 or end > utf16_length(text) or js_slice(text, start, end) != surface:
                            context_start = max(0, start - 24)
                            context_end = min(utf16_length(text), max(start, end) + 24)
                            found = js_slice(text, context_start, context_end)
                            failures.append((family, page_id, mode, row_index, surface, found))

    for edition_name in editions:
        summary = ", ".join(
            f"{family}: {totals[(edition_name, family)]} ranges"
            for family in ("quran", "hadith")
        )
        print(f"{edition_name}: {summary}")
    if failures:
        print(f"Invalid annotation ranges: {len(failures)}")
        for family, page_id, mode, row, surface, found in failures:
            print(f"{page_id}\t{family}\t{mode}\trow {row}\t{surface!r}\t{found!r}")
        return 1
    print("All Qur'an and hadith annotation ranges match their source text.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
