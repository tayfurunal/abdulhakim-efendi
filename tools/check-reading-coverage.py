#!/usr/bin/env python3
"""Audit Arabic-script words without an Ottoman hover marker.

Run with:
    python3 tools/check-reading-coverage.py
    python3 tools/check-reading-coverage.py --check

The TSV defaults to /tmp/arabic-hover-coverage.tsv. Row and offset values are
zero-based. --check fails for a supported word-note alignment or an unquoted,
unannotated low-score match that passes close_reading().
"""

from __future__ import annotations

import argparse
import csv
from collections import Counter, defaultdict
import importlib.util
import json
from pathlib import Path
import re
import sys


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OUTPUT = Path("/tmp/arabic-hover-coverage.tsv")
QUOTE_ANNOTATIONS = frozenset({"quran", "hadith", "quotation"})
FIELDS = (
    "work", "page", "row", "offset", "surface", "quoted_annotation_status",
    "annotations", "coverage_class", "alignment_method", "confidence",
    "alignment_score", "low_score_diagnostic", "low_score_quality", "support_context",
    "latin_target", "check_failure",
)


def load_word_notes_module():
    path = ROOT / "tools/word-notes.py"
    spec = importlib.util.spec_from_file_location("word_notes_for_coverage", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Could not load {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def load_js(path: Path, prefix: str):
    return json.loads(path.read_text().removeprefix(prefix).strip().removesuffix(";"))


def line_text(line):
    return line if isinstance(line, str) else line["text"]


def annotation_ranges(annotations, page_id, lines):
    """Return annotated Ottoman source spans, following the reader's ranges."""
    ranges = defaultdict(list)
    for family in ("quran", "hadith", "errata"):
        records = annotations.get(family, {}).get(page_id, {}).get("osmanlica", {})
        for row_text, items in records.items():
            row = int(row_text)
            if not 0 <= row < len(lines):
                continue
            text = line_text(lines[row])
            for item in items:
                if len(item) < 2 or not isinstance(item[0], int) or not isinstance(item[1], str):
                    continue
                start, surface = item[0], item[1]
                if text.startswith(surface, start):
                    ranges[row].append((start, start + len(surface), family))

    for note in annotations.get("quotations", {}).get(page_id, ()):
        if note.get("modes") and "osmanlica" not in note["modes"]:
            continue
        for row, line in enumerate(lines):
            text = line_text(line)
            surface = note["text"] if note.get("text") in text else note.get("anchor")
            if surface:
                for match in re.finditer(re.escape(surface), text):
                    ranges[row].append((match.start(), match.end(), "quotation"))
    return ranges


def add_evidence(evidence, source_positions, target, method, confidence, score=None):
    rank = {"high": 4, "supported": 3, "contextual": 2}
    for position in source_positions:
        old = evidence.get(position)
        if old is None or rank[confidence] > rank[old["confidence"]]:
            evidence[position] = {
                "target": target,
                "method": method,
                "confidence": confidence,
                "score": score,
            }


def readable_target(word_notes, target, modern_text):
    """Render an aligned Latin span with the project's existing helper."""
    if not target or any(word.arabic for word in target):
        return ""
    pieces = []
    start = 0
    while start < len(target):
        end = start + 1
        while end < len(target) and target[end].line == target[start].line:
            end += 1
        line = target[start].line
        pieces.append(word_notes.target_reading(target[start:end], modern_text[line]))
        start = end
    return " … ".join(pieces)


def annotation_tags_for_word(word, ranges):
    return {
        family for start, end, family in ranges.get(word.line, ())
        if start < word.end and word.start < end
    }


def match_span_issue(word_notes, begin, end, latin_start, latin_end, source, target, original_text, modern_text):
    if not (0 <= begin < end <= len(source) and 0 <= latin_start < latin_end <= len(target)):
        return "invalid-index"
    source_span = source[begin:end]
    target_span = target[latin_start:latin_end]
    if any(word.arabic for word in target_span):
        return "arabic-target"
    if any(not (0 <= word.line < len(original_text)
                and original_text[word.line][word.start:word.end] == word.surface)
           for word in source_span):
        return "invalid-source-span"
    if any(not (0 <= word.line < len(modern_text)
                and 0 <= word.start <= word.end <= len(modern_text[word.line])
                and word.surface in modern_text[word.line][word.start:word.end])
           for word in target_span):
        return "invalid-target-span"
    if (latin_start > 0 and target[latin_start - 1].line == target_span[0].line
            and target[latin_start - 1].start == target_span[0].start
            and target[latin_start - 1].key in word_notes.ATTACHED_ARTICLES):
        return "attached-article"
    if (len(source_span) > 1
            and not original_text[source_span[0].line][source_span[0].end:source_span[-1].start].isspace()):
        return "nonspace-source-span"
    if not any(word.surface for word in target_span):
        return "empty-target"
    return ""


def supporting_matches(word_notes, matches, index, source, target, annotations_by_row, modern_text):
    begin, end, latin_start, latin_end, _ = matches[index]

    def qualifies(candidate):
        source_begin, source_end, target_begin, target_end, score = candidate
        return (score >= 3.6 and begin - source_end <= 3 and latin_start - target_end <= 3)

    left = next((matches[past] for past in range(index - 1, max(-1, index - 4), -1)
                 if qualifies(matches[past])), None)
    right = next((matches[future] for future in range(index + 1, min(len(matches), index + 4))
                  if (matches[future][4] >= 3.6
                      and matches[future][0] - end <= 3
                      and matches[future][2] - latin_end <= 3)), None)

    def describe(match):
        source_begin, source_end, target_begin, target_end, score = match
        source_span = source[source_begin:source_end]
        target_span = target[target_begin:target_end]
        source_text = " ".join(word.surface for word in source_span)
        target_text = readable_target(word_notes, target_span, modern_text)
        tags = set().union(*(annotation_tags_for_word(word, annotations_by_row) for word in source_span))
        flags = []
        if any(word.quoted for word in source_span):
            flags.append("quoted")
        if tags:
            flags.append("annotation=" + ",".join(sorted(tags)))
        if any(word.arabic for word in target_span):
            flags.append("Arabic-target")
        suffix = f" [{';'.join(flags)}]" if flags else ""
        return f"{source_text} → {target_text} (score={score:g}){suffix}"

    pieces = []
    if left:
        pieces.append("left: " + describe(left))
    if right:
        pieces.append("right: " + describe(right))
    return left, right, " | ".join(pieces)


def aligned_evidence(word_notes, page, annotations, reviewed_variants):
    """Map source token indices to supported Latin targets via align/recovery."""
    original = page.get("osmanlica", {}).get("text", [])
    modern = page.get("latince", {}).get("text", [])
    original_text = list(map(word_notes.paragraph_text, original))
    modern_text = list(map(word_notes.paragraph_text, modern))
    references = word_notes.quote_references(annotations, page["id"], original)
    source = word_notes.text_words(
        original,
        True,
        word_notes.transcribed_rows(original, modern),
        references,
    )
    target = word_notes.text_words(modern, False)
    matches = word_notes.align(source, target)
    source_is_ocr = page.get("osmanlica", {}).get("status") == "ocr"
    annotations_by_row = annotation_ranges(annotations, page["id"], original)

    evidence = {}
    low_score = {}
    untranscribed = set()
    anchors = []
    aligned_spans = []
    covered = set()
    for index, (begin, end, latin_start, latin_end, score) in enumerate(matches):
        source_span = source[begin:end]
        target_span = target[latin_start:latin_end]
        target_is_arabic = any(word.arabic for word in target_span)
        match_is_supported = word_notes.supported(matches, index)
        if source_is_ocr and score < 3.6:
            if match_is_supported:
                left, right, support_context = supporting_matches(
                    word_notes, matches, index, source, target, annotations_by_row, modern_text
                )
                issue = match_span_issue(
                    word_notes, begin, end, latin_start, latin_end,
                    source, target, original_text, modern_text,
                )
                source_tags = set().union(*(
                    annotation_tags_for_word(word, annotations_by_row) for word in source_span
                ))
                support_matches = [match for match in (left, right) if match]
                support_source_words = [
                    word
                    for match in support_matches
                    for word in source[match[0]:match[1]]
                ]
                support_target_words = [
                    word
                    for match in support_matches
                    for word in target[match[2]:match[3]]
                ]
                support_tags = set().union(*(
                    annotation_tags_for_word(word, annotations_by_row)
                    for word in support_source_words
                ))
                if target_is_arabic:
                    diagnostic = "excluded-arabic-target"
                elif any(word.quoted for word in source_span):
                    diagnostic = "excluded-quoted-source"
                elif source_tags:
                    diagnostic = "excluded-annotated-source"
                elif issue:
                    diagnostic = "excluded-" + issue
                elif any(word.arabic for word in support_target_words):
                    diagnostic = "excluded-arabic-support"
                elif any(word.quoted for word in support_source_words):
                    diagnostic = "excluded-quoted-support"
                elif support_tags:
                    diagnostic = "excluded-annotated-support"
                else:
                    diagnostic = "reviewable"
                spelling = "".join(word.key for word in source_span)
                reading = "".join(word.key for word in target_span)
                if len(source_span) == len(target_span) == 1 and word_notes.close_reading(source_span[0], target_span[0]):
                    quality = "close-reading"
                elif word_notes.gap_score(spelling, reading, reviewed_variants) >= 8:
                    quality = "reviewed-variant"
                else:
                    quality = "context-only"
                low_evidence = {
                    "target": readable_target(word_notes, target_span, modern_text) if not target_is_arabic else "",
                    "method": "align-low-score",
                    "confidence": "low-score-supported",
                    "score": score,
                    "diagnostic": diagnostic,
                    "quality": quality,
                    "support_context": support_context,
                }
                for position in range(begin, end):
                    low_score[position] = low_evidence

        if target_is_arabic:
            untranscribed.update(range(begin, end))
            anchors.append((begin, end, latin_start, latin_end))
            continue
        if (any(word.quoted for word in source_span)
                or (source_is_ocr and score < 3.6)
                or not match_is_supported):
            continue
        if (latin_start > 0 and target[latin_start - 1].line == target_span[0].line
                and target[latin_start - 1].start == target_span[0].start
                and target[latin_start - 1].key in word_notes.ATTACHED_ARTICLES):
            continue
        if (len(source_span) > 1
                and not original_text[source_span[0].line][source_span[0].end:source_span[-1].start].isspace()):
            continue

        confidence = "high" if score >= 5 else "supported"
        add_evidence(
            evidence,
            range(begin, end),
            readable_target(word_notes, target_span, modern_text),
            "align",
            confidence,
            score,
        )
        aligned_spans.append((begin, source_span, target_span))
        covered.update(range(begin, end))
        anchors.append((begin, end, latin_start, latin_end))

    def score_for_gap(spelling, reading):
        return word_notes.gap_score(spelling, reading, reviewed_variants)

    previous_source = previous_target = 0
    sentinels = [*anchors, (len(source), len(source), len(target), len(target))]
    for begin, end, latin_start, latin_end in sentinels:
        source_gap = source[previous_source:begin]
        target_gap = target[previous_target:latin_start]
        for offset, source_span, target_span in word_notes.recover_gap(
            source_gap, target_gap, original_text, modern_text, score_for_gap
        ):
            absolute_start = previous_source + offset
            spelling = "".join(word.key for word in source_span)
            reading = "".join(word.key for word in target_span)
            recovery_score = word_notes.recovery_score(spelling, reading)
            confidence = "high" if recovery_score >= 6 else "supported"
            add_evidence(
                evidence,
                range(absolute_start, absolute_start + len(source_span)),
                readable_target(word_notes, target_span, modern_text),
                "recover",
                confidence,
                recovery_score,
            )
            aligned_spans.append((absolute_start, source_span, target_span))
            covered.update(range(absolute_start, absolute_start + len(source_span)))
        previous_source, previous_target = end, latin_end

    restored = word_notes.restore_compound_readings(
        aligned_spans, source, target, original_text, modern_text,
        covered, untranscribed, reviewed_variants,
    )
    for start, source_span, target_span in restored:
        positions = range(start, start + len(source_span))
        if any(position not in evidence for position in positions):
            readable = readable_target(word_notes, target_span, modern_text)
            for position in positions:
                evidence[position] = {
                    "target": readable,
                    "method": "compound",
                    "confidence": "high",
                }

    return source, target, evidence, untranscribed, low_score


def all_arabic_words(word_notes, lines, source_words, references):
    """Use the alignment tokenizer and include any Arabic tokens in break rows."""
    words = list(source_words)
    existing = {(word.line, word.start, word.end) for word in words}
    for row, line in enumerate(lines):
        if not (isinstance(line, dict) and line.get("kind") == "break"):
            continue
        text = line_text(line)
        assert not any(ord(char) > 0xFFFF for char in text)
        for match in word_notes.WORDS.finditer(text):
            surface = match.group()
            if not word_notes.ARABIC_START.match(surface):
                continue
            span = (row, match.start(), match.end())
            if span in existing:
                continue
            quoted = any(start <= match.start() < end for start, end in references.get(row, ()))
            words.append(word_notes.Word(
                row,
                match.start(),
                match.end(),
                surface,
                word_notes.arabic_key(surface),
                True,
                quoted,
            ))
    return sorted(words, key=lambda word: (word.line, word.start, word.end))


def coverage_rows(word_notes, corpora, notes, annotations, reviewed_variants):
    rows = []
    counts = Counter()
    failures = []
    for work, edition in corpora:
        for page in edition.get("pages", ()):
            if page.get("scanOnly") or not page.get("osmanlica", {}).get("text"):
                continue
            page_id = page["id"]
            original = page["osmanlica"]["text"]
            modern = page.get("latince", {}).get("text", [])
            references = word_notes.quote_references(annotations, page_id, original)
            alignment_source, _, evidence, untranscribed, low_score = aligned_evidence(
                word_notes, page, annotations, reviewed_variants
            )
            source_words = word_notes.text_words(
                original,
                True,
                word_notes.transcribed_rows(original, modern),
                references,
            )
            source_words = all_arabic_words(
                word_notes, original, source_words, references,
            )

            page_markers = notes.get("pages", {}).get(page_id, {}).get("osmanlica", {})
            marker_ranges = defaultdict(list)
            for row_text, items in page_markers.items():
                row = int(row_text)
                if not 0 <= row < len(original):
                    continue
                text = line_text(original[row])
                for item in items:
                    if len(item) < 2 or not isinstance(item[0], int) or not isinstance(item[1], str):
                        continue
                    start, surface = item[0], item[1]
                    if not text.startswith(surface, start):
                        raise ValueError(f"{page_id} row {row}: stale hover marker at {start}: {surface!r}")
                    marker_ranges[row].append((start, start + len(surface)))

            tags = annotation_ranges(annotations, page_id, original)
            alignment_index = {
                (word.line, word.start, word.end): index
                for index, word in enumerate(alignment_source)
            }
            for word in source_words:
                covered = any(
                    start <= word.start and word.end <= end
                    for start, end in marker_ranges.get(word.line, ())
                )
                if covered:
                    continue

                annotation_tags = sorted({
                    family for start, end, family in tags.get(word.line, ())
                    if start < word.end and word.start < end
                })
                source_index = alignment_index.get((word.line, word.start, word.end))
                low_candidate = low_score.get(source_index) if source_index is not None else None
                is_untranscribed = (
                    word.quoted
                    or (source_index is not None and source_index in untranscribed)
                    or bool(set(annotation_tags) & QUOTE_ANNOTATIONS)
                )
                candidate = evidence.get(source_index) if source_index is not None else None
                display_candidate = candidate or low_candidate
                confidence = display_candidate["confidence"] if display_candidate else "none"
                method = display_candidate["method"] if display_candidate else "none"
                target = display_candidate["target"] if display_candidate else ""
                low_score_failure = (
                    low_candidate is not None
                    and low_candidate["diagnostic"] == "reviewable"
                    and low_candidate["quality"] == "close-reading"
                )
                should_fail = not is_untranscribed and (candidate is not None or low_score_failure)

                if is_untranscribed:
                    coverage_class = "quoted-untranscribed"
                    quote_status = "quoted-untranscribed"
                elif low_candidate:
                    coverage_class = (
                        "low-score-supported" if low_candidate["diagnostic"] == "reviewable"
                        else "low-score-excluded"
                    )
                    quote_status = "eligible"
                elif candidate:
                    coverage_class = "eligible-mapped"
                    quote_status = "eligible"
                else:
                    coverage_class = "eligible-unmapped"
                    quote_status = "eligible"
                if annotation_tags:
                    quote_status += "; " + ",".join(annotation_tags)

                record = {
                    "work": work,
                    "page": page_id,
                    "row": word.line,
                    "offset": word.start,
                    "surface": word.surface,
                    "quoted_annotation_status": quote_status,
                    "annotations": ",".join(annotation_tags),
                    "coverage_class": coverage_class,
                    "alignment_method": method,
                    "confidence": confidence,
                    "alignment_score": (
                        display_candidate.get("score", "") if display_candidate else ""
                    ),
                    "low_score_diagnostic": (
                        low_candidate["diagnostic"] if low_candidate else ""
                    ),
                    "low_score_quality": (
                        low_candidate["quality"] if low_candidate else ""
                    ),
                    "support_context": (
                        low_candidate["support_context"] if low_candidate else ""
                    ),
                    "latin_target": target,
                    "check_failure": "yes" if should_fail else "no",
                }
                rows.append(record)
                counts[coverage_class] += 1
                counts["annotated" if annotation_tags else "no_annotation"] += 1
                if should_fail:
                    failures.append(record)

    return rows, counts, failures


def validate_manual_overrides(word_notes, notes):
    """Ensure every reviewed page-specific reading survives generation exactly."""
    overrides = word_notes.load_reading_overrides(ROOT / "tools/reading-overrides.tsv")
    failures = []
    for page, row, start, spelling, reading in overrides:
        items = notes.get("pages", {}).get(page, {}).get("osmanlica", {}).get(str(row), ())
        marker = next((item for item in items if item[0] == start and item[1] == spelling), None)
        if marker is None:
            failures.append((page, row, start, spelling, reading, "marker-missing"))
            continue
        entry_index = marker[2]
        entries = notes.get("entries", ())
        actual = ""
        if (isinstance(entry_index, int) and 0 <= entry_index < len(entries)
                and entries[entry_index]):
            actual = entries[entry_index][0]
        if actual != reading:
            failures.append((page, row, start, spelling, reading, f"reading-mismatch:{actual}"))
    return len(overrides), failures


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--check",
        action="store_true",
        help="fail on supported alignments and close-reading low-score gaps",
    )
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT, help=f"TSV destination (default: {DEFAULT_OUTPUT})")
    args = parser.parse_args()

    word_notes = load_word_notes_module()
    corpora = [
        ("Râbıta", load_js(ROOT / "dist/corpus.js", "window.ARVASI = ")),
        ("Riyâz", load_js(ROOT / "dist/riyaz.js", "window.ARVASI_RIYAZ = ")),
    ]
    notes = load_js(ROOT / "dist/word-notes.js", "window.ARVASI_WORD_NOTES = ")
    annotations = load_js(ROOT / "dist/text-annotations.js", "window.ARVASI_TEXT_ANNOTATIONS = ")
    reviewed_variants = word_notes.load_reading_variants(ROOT / "tools/reading-variants.tsv")
    rows, counts, failures = coverage_rows(word_notes, corpora, notes, annotations, reviewed_variants)
    override_count, override_failures = validate_manual_overrides(word_notes, notes)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=FIELDS, delimiter="\t", lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)

    print(f"Wrote {len(rows)} uncovered Arabic-script words to {args.output}.")
    for label in (
        "quoted-untranscribed", "eligible-mapped", "eligible-unmapped",
        "low-score-supported", "low-score-excluded", "annotated", "no_annotation",
    ):
        print(f"{label}: {counts[label]}")
    low_rows = [row for row in rows if row["low_score_diagnostic"]]
    print(f"low-score supported unmarked words: {len(low_rows)}")
    for status, count in Counter(row["low_score_diagnostic"] for row in low_rows).most_common():
        print(f"  {status}: {count}")
    reviewable = [row for row in low_rows if row["low_score_diagnostic"] == "reviewable"]
    for quality, count in Counter(row["low_score_quality"] for row in reviewable).most_common():
        print(f"  reviewable {quality}: {count}")
    for row in reviewable[:10]:
        print(
            f"  example {row['work']} {row['page']}:{row['row']}:{row['offset']} "
            f"{row['surface']} → {row['latin_target']} "
            f"(score={row['alignment_score']}, {row['low_score_quality']}); "
            f"{row['support_context']}"
        )
    print(f"--check missing-marker failures: {len(failures)}")
    print(f"manual reading overrides verified: {override_count - len(override_failures)}/{override_count}")
    if args.check and (failures or override_failures):
        sample = ", ".join(
            f"{row['page']}:{row['row']}:{row['offset']} {row['surface']} → {row['latin_target']}"
            for row in failures[:12]
        )
        if failures:
            print(f"--check failed for {len(failures)} confidently aligned words: {sample}", file=sys.stderr)
        if override_failures:
            detail = ", ".join(
                f"{page}:{row}:{start} {spelling} → {reading} ({reason})"
                for page, row, start, spelling, reading, reason in override_failures[:12]
            )
            print(f"--check failed for {len(override_failures)} manual overrides: {detail}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
