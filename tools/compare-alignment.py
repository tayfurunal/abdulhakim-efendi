"""Build paragraph-boundary cuts for the side-by-side reading view.

Run after changing either corpus file with:
    python3 tools/compare-alignment.py

Rows remain intact on the Latin side. Ottoman rows may be cut only at token
boundaries in plain strings; styled objects are kept whole. Weakly supported
paragraph starts are omitted so that unmatched passages stay with a neighbor.
"""

from __future__ import annotations

import argparse
from collections import defaultdict
from functools import lru_cache
import importlib.util
import json
from pathlib import Path
import re
import sys
import unicodedata


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "dist/compare-alignment.js"
COMMON_READINGS = frozenset({
    "ve", "u", "ü", "vü", "vu", "bir", "bu", "ol", "ki", "ne", "ya",
    "ile", "ise", "de", "da", "bile", "dahi", "her", "sonra", "çok", "gibi",
    "yani", "allah", "hakk", "hak", "lâ", "mâ", "min", "en", "an", "lehû",
})
PAIRED_QUOTES = re.compile(r"\[[^\]]+\]|﴿[^﴾]+﴾|«[^»]+»|“[^”]+”|‘[^’]+’")
SENTENCE_END = re.compile(r"[.!؟۔](?:\s+|$)")
INLINE_NEXT = re.compile(r"^\s*(?:[’‘']|ile\s|cümlesinin\s|âyet-i\s)", re.UNICODE)
CHECKED_STARTS = {
    # Râbıta, matbu s. 64. The OCR supplies one row for the entire page.
    "34": {
        1: (0, "اجازه\nبوطريقتده"),
        2: (0, "بوطريقتده"),
        3: (0, "اجازتك مرتبه اعلاسى"),
        5: (0, "حديث\nشریفی"),
    },
}
CHECKED_OVERRIDES = {
    # Riyâz, matbu s. 15: the paragraph naming Muhammet b. Ali El-Kassâb
    # starts at the beginning of Ottoman row 4, despite the lexical anchor
    # being found later in that row.
    "riyaz-15": {
        4: (4, "محمد بن على القصاب"),
        5: (5, "حنيده تصوفدن سؤال"),
    },
    # These paragraph starts are present at the beginning of the matching
    # Ottoman row, but the lexical alignment selected a later word in it.
    "riyaz-31": {1: (1, "اراده لغة")},
    "riyaz-32": {1: (1, "(استقامة)")},
    "riyaz-56": {2: (2, "بونلزلغة")},
    "riyaz-65": {2: (2, "مجماهده")},
    "riyaz-71": {1: (1, "او حغحیسی: رحاء کاذیدر")},
    # Riyâz s. 78: the title and definition begin on distinct Ottoman rows.
    "riyaz-78": {5: (4, "٥٢- (الذكر)"), 6: (5, "ذكر لقتده خاطر لامق")},
    # Riyâz s. 50 has a merged Ottoman row; start at the unique “Bu ise” phrase.
    "riyaz-50": {3: (3, "بوايسه")},
    # Râbıta, matbu s. 53. Both Latin paragraph starts fall inside the
    # preceding OCR row; anchor each at the printed phrase.
    "28-b": {
        2: (0, "تعبير ايدبلور"),
        5: (4, "مقتضاسييله"),
    },
    # Râbıta, matbu s. 56–57. These starts also lie inside an earlier row.
    "30": {3: (2, "گفت وكو")},
    "30-b": {4: (3, "تعمير")},
    # Riyâz checked paragraph starts found in the preceding Ottoman row.
    "riyaz-24": {3: (2, "اكمل الرسل")},
    "riyaz-27": {6: (6, "احكام مضره نفسك")},
    "riyaz-47": {4: (3, "سوء خلقذن")},
    "riyaz-92": {1: (0, "قسم ثانيه")},
    "riyaz-122": {1: (2, "عابدلرك متشبه مبطلی")},
    # Riyâz, matbu s. 137: the quotation's Ottoman heading begins row 2.
    "riyaz-137": {9: (2, "اميرالمؤمنين على این")},
}


def load_word_notes():
    spec = importlib.util.spec_from_file_location("word_notes", ROOT / "tools/word-notes.py")
    if spec is None or spec.loader is None:
        raise RuntimeError("tools/word-notes.py could not be loaded")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)

    # The corpus uses scholarly Arabic transliteration. Fold consonant marks
    # (ḥ/ṣ/ṭ/ḳ/ẓ/ḍ/ḫ) to their base letter before the existing skeleton rules.
    original = module.latin_skeleton

    @lru_cache(maxsize=None)
    def transliteration_skeleton(word):
        plain = "".join(
            letter if letter in "çğöşü" else "".join(
                char for char in unicodedata.normalize("NFD", letter) if unicodedata.category(char) != "Mn"
            )
            for letter in unicodedata.normalize("NFC", word)
        )
        return original(plain)

    module.latin_skeleton = transliteration_skeleton
    module.similarity.cache_clear()
    return module


def load_js(path: Path, prefix: str):
    return json.loads(path.read_text().removeprefix(prefix).strip().removesuffix(";"))


def line_text(line):
    return line if isinstance(line, str) else line["text"]


def line_kind(line):
    return line.get("kind") if isinstance(line, dict) else None


def line_lang(line):
    return line.get("lang", "") if isinstance(line, dict) else ""


def inline_quotation(line, following):
    return (isinstance(line, dict) and line.get("kind") == "script" and line.get("lang") == "ar"
            and "\n" not in line["text"] and isinstance(following, str)
            and INLINE_NEXT.search(following) is not None)


def blocked_latin_boundaries(lines):
    """Cuts that would detach text the reader renders in one inline paragraph."""
    blocked = set()
    for index in range(len(lines) - 1):
        if not inline_quotation(lines[index], lines[index + 1]):
            continue
        blocked.update((index, index + 1))
        if index and isinstance(lines[index - 1], str) and lines[index - 1].endswith(tuple(" \t\r\n")):
            blocked.add(index - 1)
    return blocked


def protected_ranges(page_id, lines, annotations, word_notes):
    ranges = defaultdict(list)
    line_count = len(lines)
    for family in ("quran", "hadith", "errata"):
        records = annotations.get(family, {}).get(page_id, {}).get("osmanlica", {})
        for row, values in records.items():
            if int(row) >= line_count:
                continue
            for item in values:
                if len(item) >= 2 and isinstance(item[0], int) and isinstance(item[1], str):
                    ranges[int(row)].append((item[0], item[0] + len(item[1])))
    records = word_notes.get("pages", {}).get(page_id, {}).get("osmanlica", {})
    for row, values in records.items():
        if int(row) >= line_count:
            continue
        for offset, surface, *_ in values:
            ranges[int(row)].append((offset, offset + len(surface)))
    for note in annotations.get("quotations", {}).get(page_id, []):
        if note.get("modes") and "osmanlica" not in note["modes"]:
            continue
        for row, line in enumerate(lines):
            text = line_text(line)
            surface = note["text"] if note["text"] in text else note.get("anchor")
            if surface:
                ranges[row].extend(match.span() for match in re.finditer(re.escape(surface), text))
    return ranges


def row_anchor_evidence(ottoman, latin, matches, supported):
    """Return usable token links and strong row-pair evidence from the DP path."""
    target_links = defaultdict(list)
    row_pairs = defaultdict(lambda: {"count": 0, "specific": False})
    for index, (begin, end, latin_start, latin_end, score) in enumerate(matches):
        if score < 3.6 or not supported(matches, index):
            continue
        source = ottoman[begin:end]
        target = latin[latin_start:latin_end]
        if not source or not target:
            continue
        # Every token in a merged DP cell inherits the cell's source span.
        for target_index in range(latin_start, latin_end):
            if target_index >= len(latin):
                continue
            word = latin[target_index]
            source_start = source[0]
            source_end = source[-1]
            target_links[target_index].append((begin, end, score))
            evidence = row_pairs[(word.line, source_start.line)]
            evidence["count"] += 1
            if score >= 5 and (word.arabic or (len(word.key) >= 4 and word.key not in COMMON_READINGS)):
                evidence["specific"] = True
    strong_pairs = {
        pair for pair, evidence in row_pairs.items()
        if evidence["specific"] or evidence["count"] >= 2
    }
    return target_links, strong_pairs


def aligned_row_boundary(row, latin_lines, ottoman_lines, strong_pairs):
    """Use paired index entries or corroborate matching prose rows with anchors."""
    if len(latin_lines) != len(ottoman_lines) or not (0 <= row < len(latin_lines)):
        return False
    if line_kind(latin_lines[row]) != line_kind(ottoman_lines[row]):
        return False
    if line_kind(latin_lines[row]) == "index-entry":
        return True
    if (row, row) in strong_pairs:
        return True
    # A same-kind row between two strongly aligned same-index rows is a
    # justified structural interpolation (e.g. an unsegmented basmala row).
    return (row > 0 and row + 1 < len(latin_lines)
            and (row - 1, row - 1) in strong_pairs
            and (row + 1, row + 1) in strong_pairs)


def token_cluster(target_words, row_positions, target_links):
    """Choose an early, locally corroborated target anchor for a row start."""
    if not row_positions:
        return None
    local_positions = row_positions[:6]
    mapped = [(position, target_links[position]) for position in local_positions if target_links.get(position)]
    for position, links in mapped:
        target = target_words[position]
        first = links[0]
        begin, end, score = first
        source_start = begin
        source_end = end
        corroborating = []
        for next_position, next_links in mapped:
            if next_position < position or next_position - position > 5:
                continue
            next_begin, next_end, next_score = next_links[0]
            if next_begin < source_start or next_begin - source_end > 7:
                continue
            corroborating.append((next_position, next_begin, next_end, next_score))
        specific = score >= 5 and (target.arabic or (len(target.key) >= 4 and target.key not in COMMON_READINGS))
        if specific or len(corroborating) >= 2:
            # Move to the first anchor in the local cluster. This keeps a
            # short introductory word with its paragraph when it aligned.
            earliest = min(corroborating or [(position, begin, end, score)], key=lambda item: item[0])
            return earliest[1], earliest[2], earliest[0]
    return None


def paired_quote_spans(text):
    return [(match.start(), match.end()) for match in PAIRED_QUOTES.finditer(text)]


def is_protected(offset, spans, quotes):
    return any(start < offset < end for start, end in spans) or any(start < offset < end for start, end in quotes)


def make_source_cut(source_words, begin, end, ottoman_lines, protected, minimum):
    """Prefer a source row boundary, then a sentence boundary, then exact token start."""
    source = source_words[begin:end]
    if not source:
        return None
    anchor = source[0]
    line_index = anchor.line
    raw_line = ottoman_lines[line_index]
    raw_text = line_text(raw_line)
    if not isinstance(raw_line, str):
        return (line_index, 0) if (line_index, 0) > minimum else None

    line_words = [word for word in source_words if word.line == line_index]
    allowed = {0}
    allowed.update(word.start for word in line_words)
    allowed.update(word.end for word in line_words)
    protected_spans = protected.get(line_index, ())
    quote_spans = paired_quote_spans(raw_text)

    candidates = []
    leading = len(raw_text) - len(raw_text.lstrip())
    if anchor.start <= leading + 12:
        candidates.append((line_index, 0))
    sentence_candidates = []
    for match in SENTENCE_END.finditer(raw_text, 0, anchor.start):
        if match.end() in allowed and anchor.start - match.end() <= 40:
            intervening_tokens = sum(match.end() <= word.start < anchor.start for word in line_words)
            if intervening_tokens <= 2:
                sentence_candidates.append((line_index, match.end()))
    candidates.extend(reversed(sentence_candidates))
    candidates.append((line_index, anchor.start))
    for row, offset in candidates:
        if (row, offset) <= minimum:
            continue
        if offset not in allowed or is_protected(offset, protected_spans, quote_spans):
            continue
        return row, offset
    return None


def all_page_data():
    corpus = load_js(ROOT / "dist/corpus.js", "window.ARVASI = ")
    riyaz = load_js(ROOT / "dist/riyaz.js", "window.ARVASI_RIYAZ = ")
    pages = [page for page in corpus["pages"] + riyaz["pages"] if not page.get("scanOnly")]
    return corpus, riyaz, pages


def section_starts(corpus, riyaz):
    starts = defaultdict(list)
    for entry in corpus["sections"] + riyaz["sections"]:
        starts[entry["page"]].append(entry)
    return starts


def align_section_starts(page_id, cuts, sections, latin_lines, ottoman_lines):
    """Move each next comparison cut to the start of its section heading."""
    allowed_offsets = set()
    ordered = sorted(sections, key=lambda item: (item.get("paragraph", 0), item.get("ottomanParagraph", 0)))
    for section in ordered:
        latin_row = section.get("paragraph", 0)
        ottoman_row = section.get("ottomanParagraph", latin_row)
        offset = section.get("ottomanOffset", 0)
        if latin_row == 0:
            if ottoman_row != 0 or offset != 0:
                raise ValueError(f"{page_id}: page-start section has a nonzero Ottoman anchor: {section['id']}")
            continue
        if not (0 < latin_row < len(latin_lines)):
            raise ValueError(f"{page_id}: invalid section Latin start {latin_row}: {section['id']}")
        if not (0 <= ottoman_row < len(ottoman_lines)):
            raise ValueError(f"{page_id}: invalid section Ottoman start {ottoman_row}: {section['id']}")
        source_text = line_text(ottoman_lines[ottoman_row])
        if not (0 <= offset <= len(source_text)):
            raise ValueError(f"{page_id}: invalid section Ottoman offset {ottoman_row}:{offset}: {section['id']}")

        target = (ottoman_row, offset)
        allowed_offsets.add((ottoman_row, offset))
        index = next((i for i, cut in enumerate(cuts) if cut[0] >= latin_row), len(cuts))
        if index < len(cuts) and cuts[index] == [latin_row, ottoman_row, offset]:
            continue

        previous = cuts[index - 1] if index else [0, 0, 0]
        following = cuts[index + 1] if index < len(cuts) - 1 else None
        if not (latin_row > previous[0] and target > (previous[1], previous[2])
                and (following is None or (latin_row < following[0]
                                           and target < (following[1], following[2])))):
            raise ValueError(
                f"{page_id}: section start cannot be aligned without crossing another cut: "
                f"{section['id']} at {latin_row}/{ottoman_row}:{offset}"
            )

        # Keep the number of comparison passages stable: the existing cut
        # following the title becomes the start cut for title plus definition.
        if index < len(cuts):
            cuts[index] = [latin_row, ottoman_row, offset]
        else:
            cuts.append([latin_row, ottoman_row, offset])

    cuts.sort(key=lambda cut: cut[0])
    return allowed_offsets


def build():
    wn = load_word_notes()
    corpus, riyaz, pages = all_page_data()
    starts_by_page = section_starts(corpus, riyaz)
    annotations = load_js(ROOT / "dist/text-annotations.js", "window.ARVASI_TEXT_ANNOTATIONS = ")
    word_notes = load_js(ROOT / "dist/word-notes.js", "window.ARVASI_WORD_NOTES = ")
    output = {}
    metrics = {"pages": 0, "cuts": 0, "structural": 0, "lexical": 0, "skipped_inline": 0}

    for page in pages:
        page_id = page["id"]
        latin_lines = page.get("latince", {}).get("text", [])
        ottoman_lines = page.get("osmanlica", {}).get("text", [])
        if not latin_lines or not ottoman_lines:
            continue
        latin_text = list(map(wn.paragraph_text, latin_lines))
        ottoman_text = list(map(wn.paragraph_text, ottoman_lines))
        if any(any(ord(char) > 0xFFFF for char in text) for text in latin_text + ottoman_text):
            raise ValueError(f"{page_id}: astral characters break JavaScript UTF-16 offsets")

        source_words = wn.text_words(ottoman_lines, True)
        target_words = wn.text_words(latin_lines, False)
        matches = wn.align(source_words, target_words)
        target_links, strong_pairs = row_anchor_evidence(source_words, target_words, matches, wn.supported)
        blocked = blocked_latin_boundaries(latin_lines)
        protected = protected_ranges(page_id, ottoman_lines, annotations, word_notes)
        row_positions = defaultdict(list)
        for index, word in enumerate(target_words):
            row_positions[word.line].append(index)

        cuts = []
        last_ottoman = (0, 0)
        checked_starts = CHECKED_STARTS.get(page_id)
        checked_overrides = CHECKED_OVERRIDES.get(page_id, {})
        for latin_row in range(1, len(latin_lines)):
            if (latin_row in blocked or line_kind(latin_lines[latin_row - 1]) == "term"):
                metrics["skipped_inline"] += 1
                continue
            candidate = None
            structural = aligned_row_boundary(latin_row, latin_lines, ottoman_lines, strong_pairs)
            if checked_starts is not None:
                if latin_row in checked_starts:
                    source_row, anchor = checked_starts[latin_row]
                    source = ottoman_text[source_row]
                    if source.count(anchor) != 1:
                        raise ValueError(f"{page_id}: checked paragraph start no longer matches: {anchor!r}")
                    candidate = (source_row, source.index(anchor))
            elif latin_row in checked_overrides:
                source_row, anchor = checked_overrides[latin_row]
                source = ottoman_text[source_row]
                if source.count(anchor) != 1:
                    raise ValueError(f"{page_id}: checked paragraph start no longer matches: {anchor!r}")
                candidate = (source_row, source.index(anchor))
            elif structural:
                candidate = (latin_row, 0)
            else:
                anchor_row = latin_row
                # A glossary headword is styled separately from its definition;
                # keep the pair together and use the following script row as
                # evidence for the group's Ottoman start when needed.
                if (line_kind(latin_lines[latin_row]) == "term" and latin_row + 1 < len(latin_lines)
                        and line_kind(latin_lines[latin_row + 1]) == "script"
                        and not any(target_links.get(index) for index in row_positions[latin_row])):
                    anchor_row += 1
                cluster = token_cluster(target_words, row_positions[anchor_row], target_links)
                if cluster:
                    candidate = make_source_cut(source_words, cluster[0], cluster[1], ottoman_lines, protected, last_ottoman)
            if candidate is None or candidate <= last_ottoman:
                continue
            row, offset = candidate
            # Convert a cut exactly at the end of a raw line to the next raw
            # row boundary where possible. This is the canonical row-edge form.
            if isinstance(ottoman_lines[row], str) and offset == len(line_text(ottoman_lines[row])) and row + 1 < len(ottoman_lines):
                row, offset = row + 1, 0
            if (row, offset) <= last_ottoman:
                continue
            cuts.append([latin_row, row, offset])
            last_ottoman = (row, offset)
            metrics["structural" if structural else "lexical"] += 1

        heading_offsets = align_section_starts(
            page_id, cuts, starts_by_page.get(page_id, ()), latin_lines, ottoman_lines
        )

        if cuts:
            output[page_id] = cuts
            metrics["pages"] += 1
            metrics["cuts"] += len(cuts)
        validate_page(
            page_id, cuts, latin_lines, ottoman_lines, source_words, protected, blocked,
            heading_offsets,
        )

    payload = "window.ARVASI_COMPARE_CUTS = " + json.dumps(output, ensure_ascii=False, separators=(",", ":")) + ";\n"
    return output, payload, metrics, pages, annotations, word_notes


def validate_page(page_id, cuts, latin_lines, ottoman_lines, source_words, protected, blocked,
                  heading_offsets=()):
    last_latin = 0
    last_ottoman = (0, 0)
    for latin_row, ottoman_row, offset in cuts:
        if not (0 < latin_row < len(latin_lines)):
            raise ValueError(f"{page_id}: invalid Latin row boundary {latin_row}")
        if not (0 <= ottoman_row < len(ottoman_lines)):
            raise ValueError(f"{page_id}: invalid Ottoman row {ottoman_row}")
        raw = ottoman_lines[ottoman_row]
        text = line_text(raw)
        if not (0 <= offset <= len(text)):
            raise ValueError(f"{page_id}: invalid Ottoman offset {ottoman_row}:{offset}")
        if offset and not isinstance(raw, str):
            raise ValueError(f"{page_id}: styled Ottoman row was split at {ottoman_row}:{offset}")
        if latin_row <= last_latin:
            raise ValueError(f"{page_id}: Latin boundaries are not strictly increasing")
        if latin_row in blocked or line_kind(latin_lines[latin_row - 1]) == "term":
            raise ValueError(f"{page_id}: cut splits a rendered inline group")
        if (ottoman_row, offset) <= last_ottoman:
            raise ValueError(f"{page_id}: Ottoman boundaries are not strictly increasing")
        if isinstance(raw, str) and offset:
            # Every interior offset is a recorded token boundary. Sentence
            # punctuation is accepted only when it meets that same boundary.
            boundaries = {point for word in source_words if word.line == ottoman_row
                          for point in (word.start, word.end)}
            overlaps_word = any(word.line == ottoman_row and word.start < offset < word.end
                                for word in source_words)
            if offset not in boundaries and not ((ottoman_row, offset) in heading_offsets
                                                  and not overlaps_word):
                raise ValueError(f"{page_id}: cut is not an Ottoman token boundary at {ottoman_row}:{offset}")
            spans = protected.get(ottoman_row, ())
            if is_protected(offset, spans, paired_quote_spans(text)):
                raise ValueError(f"{page_id}: cut falls inside an annotation or paired quote")
        last_latin = latin_row
        last_ottoman = (ottoman_row, offset)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="fail if the generated file is stale")
    args = parser.parse_args()
    output, payload, metrics, pages, annotations, word_notes = build()
    if args.check:
        if not OUT.exists() or OUT.read_text() != payload:
            raise SystemExit("dist/compare-alignment.js is stale; run tools/compare-alignment.py")
    else:
        OUT.write_text(payload)
    print(f"{metrics['cuts']} cuts across {metrics['pages']} pages "
          f"({metrics['structural']} structural, {metrics['lexical']} lexical; "
          f"{metrics['skipped_inline']} inline-quote boundaries protected).")
    for page_id in ("14-b", "20", "riyaz-103", "riyaz-137", "riyaz-153"):
        if page_id in output:
            print(page_id, json.dumps(output[page_id], ensure_ascii=False))
        else:
            print(page_id, "no confirmed internal cuts")


if __name__ == "__main__":
    main()
