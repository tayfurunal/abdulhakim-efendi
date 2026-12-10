"""Run after updating either corpus: python3 tools/word-notes.py.

The glossary has a headword, a Turkish explanation, and optional | separated forms.
The reading variants record reviewed spellings and their Latin forms in context.
Page-specific overrides restore reviewed readings where automatic matching misses a source span.
The generated ranges include their source text so cached editions cannot mark the wrong word.
"""

import argparse
from collections import Counter, defaultdict
from dataclasses import dataclass
from functools import lru_cache
import json
from pathlib import Path
import re
import unicodedata


ROOT = Path(__file__).resolve().parents[1]
ARABIC_LETTER = "\u0620-\u063f\u0641-\u064a\u066e-\u066f\u0671-\u06d3\u06fa-\u06fc\u0750-\u077f\u08a0-\u08c9\ufb50-\ufdff\ufe80-\ufefc"
ARABIC_WORD = rf"[{ARABIC_LETTER}][{ARABIC_LETTER}\u0640\u064b-\u065f\u0670\u200c\u200d]*"
LATIN_LETTER = "A-Za-zÀ-ÖØ-öø-žḀ-ỿ"
LATIN_WORD = rf"[ʿʾ]?[{LATIN_LETTER}]+(?:(?:[’'‘ʼʿʾ]|-[ʿʾ]?)[{LATIN_LETTER}]+)*[‘’ʿʾ]?"
WORDS = re.compile(rf"{ARABIC_WORD}|{LATIN_WORD}")
PLAIN_LATIN = re.compile(LATIN_WORD)
ARABIC_START = re.compile(rf"^[{ARABIC_LETTER}]")
TRANSCRIPTION_ABBREVIATION = re.compile(
    rf"(?<![{LATIN_LETTER}])(?:"
    r"(?:s\.\s*a\.\s*v\.|a\.\s*s\.|r\.\s*a\.(?:\s*e\.)?|k\.\s*s\.)"
    r"|\((?:sav|as|ra|ks)\)|(?:Hz|b)\.(?=\s))",
    re.IGNORECASE,
)
TURKISH = str.maketrans("âîûêôāīū‘’ʼʿʾ‐‑", "aiueoaiu'''''--")
ARABIC_KEY = str.maketrans("کڪیيىېۀەةأإآٱ", "ككييييهههاااا")
CONSONANTS = {
    **dict.fromkeys("حخه", "h"), **dict.fromkeys("صسث", "s"), **dict.fromkeys("ظذز", "z"),
    **dict.fromkeys("تط", "t"), **dict.fromkeys("كق", "k"), **dict.fromkeys("غگ", "g"),
    "ب": "b", "پ": "p", "ف": "f", "ج": "c", "چ": "ç", "ژ": "j", "ش": "ş", "ض": "d",
    "د": "d", "ر": "r", "ل": "l", "م": "m", "ن": "n", "ڭ": "n", "و": "v", "ي": "y",
}
FREQUENT = {
    "و": {"ve", "u", "ü", "vü", "vu"}, "بر": {"bir"}, "بو": {"bu"}, "اول": {"ol"},
    "كه": {"ki"}, "كه‌": {"ki"}, "نه": {"ne"}, "يا": {"ya", "yâ"}, "ايله": {"ile"},
    "برابر": {"beraber"}, "ايسه": {"ise"}, "ده": {"de", "da"}, "بله": {"bile"},
    "ايچون": {"içün", "için"}, "دخي": {"dahi"}, "هر": {"her"}, "بويله": {"böyle"},
    "صكره": {"sonra"}, "صونره": {"sonra"}, "صوڭره": {"sonra"}, "چوق": {"çok"},
    "آنك": {"anın"}, "اونك": {"onun"}, "آنه": {"ana", "aña"}, "اونه": {"ona"},
    "دكلدر": {"değildir"}, "دكل": {"değil"}, "انجق": {"ancak"}, "يوقدر": {"yokdur", "yoktur"},
    "يوق": {"yok"}, "بودر": {"budur"}, "ايمك": {"imek"},
    "رابطه": {"rabıta"}, "الله": {"allah", "allahu"}, "ذكر": {"zikr", "zikir"},
    "نعنى": {"yani"}, "يعنى": {"yani"}, "كبى": {"gibi"}, "كبي": {"gibi"},
    "وجود": {"vücud", "vücut"}, "اولان": {"olan"}, "اولور": {"olur"}, "حق": {"hak", "hakk"},
    "ائمه": {"eimme", "e'imme"}, "ختم": {"hatm", "hatim"}, "خواجگان": {"hacegan", "hvacegan"},
    "اضاعه": {"izâ‘a"},
}
SUFFIXES = (
    "lerinden", "larından", "lerine", "larına", "lerinin", "larının", "lerden", "lardan",
    "lerin", "ların", "leri", "ları", "lere", "lara", "lerde", "larda", "ler", "lar",
    "sinden", "sından", "sine", "sına", "sinin", "sının", "inden", "ından", "undan", "ünden",
    "ini", "ını", "unu", "ünü", "ine", "ına", "una", "üne", "den", "dan", "ten", "tan",
    "dir", "dır", "dur", "dür", "tir", "tır", "tur", "tür", "nin", "nın", "nun", "nün",
    "in", "ın", "un", "ün", "nde", "nda", "ne", "na", "de", "da", "te", "ta",
    "si", "sı", "su", "sü", "yi", "yı", "yu", "yü", "le", "la", "i", "ı", "u", "ü", "a", "e",
)
IZAFET_SUFFIXES = frozenset({"i", "ı", "u", "ü", "yi", "yı", "yu", "yü"})


def latin_key(word):
    return unicodedata.normalize("NFC", word).replace("I", "ı").replace("İ", "i").lower().translate(TURKISH).strip("'")


LATIN_BASIC = frozenset(map(latin_key, ("Râbıta", "Râbıta-i şerîfe", "Zikr", "Zikir", "Dua", "Namaz", "Hadis", "Âyet")))
LATIN_CONJUNCTIONS = frozenset({"ve", "u", "ü", "vü", "vu"})


def arabic_key(word):
    return "".join(c for c in unicodedata.normalize("NFKC", word).translate(ARABIC_KEY)
                   if c.isalpha() and c != "ـ")


def repeated_letters(key):
    return re.sub(r"(.)\1+", r"\1", key)


@lru_cache(maxsize=None)
def latin_skeleton(word):
    key = latin_key(word).translate(str.maketrans("qğñx", "kgnx"))
    return "".join(c for c in repeated_letters(key) if c not in "aeıioöuü'-").replace("x", "ks")


@lru_cache(maxsize=None)
def arabic_skeletons(word):
    result = {""}
    spelling = repeated_letters(word)
    for index, char in enumerate(spelling):
        sound = CONSONANTS.get(char, "")
        silent = char in "وي" or (char == "ه" and index >= len(spelling) - 3)
        if char == "ض":
            choices = ("d", "z")
        else:
            choices = ("", sound) if silent else (sound,)
        result = {prefix + tail for prefix in result for tail in choices}
    return result | {s[:-1] + "n" for s in result if s.endswith("k")}


FREQUENT = {arabic_key(key): {latin_key(value) for value in values} for key, values in FREQUENT.items()}

READING_VARIANTS = {
    "او": "o", "آ": "a", "ابو": "ebû ebu", "ايجون": "içün için", "كى": "ki gibi",
    "كيدير": "gibidir", "يكرمى": "yirmi", "عين": "ayn aynen", "عينا": "aynen",
    "قلبا": "kalben", "امتثالا": "imtisâlen", "معنى": "ma‘nâ ma‘nen",
    "لغة": "lugat lugaten", "بعضا": "ba‘zan bazen bâzen", "مفصل": "mufassal mufassalan",
    "و": "ve u ü vü vu", "ايچون": "içün için", "شو": "şu", "دحى": "dahî de",
    "آن": "an ân", "عن": "an", "مع": "ma‘a", "لا": "lâ", "ابا": "ebâ", "ابى": "ebî",
    "ايدى": "idi", "ادى": "idi", "اوله": "ola", "ايكى": "iki", "يكى": "iki",
    "اوچ": "üç", "اوج": "üç", "اون": "on", "اين": "în", "آسا": "âsâ", "جو": "cû",
    "عائد": "âid âit", "عدد": "aded adet", "عددى": "adedi", "عد": "add",
    "ياڭلز": "yalnız", "يالكز": "yalnız", "بالكز": "yalnız", "ابله": "ile",
    "آنكله": "onunla anınla ânınla", "اوڭا": "ona", "اوكا": "ona", "آكا": "ona",
    "اعطا": "i‘tâ", "اندرية": "içeriye", "نفسير": "tefsîr", "يعضا": "ba‘zan bazen bâzen",
    "یعفی": "ya‘nî yani", "خوب": "hûb iyi", "نجيسى": "ikincisi üçüncüsü dördüncüsü beşincisi",
    "ثانيا": "sâniyen", "تماما": "tamâmen", "تأكيدا": "te’kîden", "جوابا": "cevâben",
    "ذوقا": "zevken", "اولمغه": "olmağa olmaya", "ايتديرمكه": "etdirmeğe etdirmeye ettirmeye",
    "ايتمكه": "etmeğe etmeye", "نا": "nâ", "انا": "ana anâ", "آنى": "anı ânı",
    "عالى": "âlî", "على": "alâ alî", "اعلا": "a‘lâ âlâ", "كيمه": "kime kimse",
    "الرياض التصوفية": "erriyâzü’ttasavvufiyye",
    "بسم الله الرحمن الرحيم": "bismillâhirraḥmânirraḥîm bismillâhirrahmânirrahîm",
    "على الدوام": "ale’ddevâm alâ’ddevâm", "على العاده": "alelâde", "اولقدر": "okadar",
    "فى الشيخنك": "fi’şşeyhin", "خلوة خانه": "halvethâne", "لائق": "lâyık",
    "مقربين": "mukarrabîn mukarrabîndir", "طه": "tâhâ tâhâ’ya", "حافظك": "hâfızasından",
    "بهاء الدين": "bahâüddîn", "ما وراء النهر": "mâverâünnehir",
    "عليه الصلاة والسلام": "aleyhi’ssalâtüve’sselâm",
    "مشار اليه": "müşârunileyh", "خليفة الله": "halîfetullâh",
    "بالخصوص": "bilhusûs bâhusûs", "بالقوه": "bilkuvve", "الى الله": "ilallâh",
}
READING_VARIANTS = {arabic_key(key): {latin_key(word) for word in words.split()}
                    for key, words in READING_VARIANTS.items()}

# These formulas have fixed readings and are often abbreviated in the transcription.
FORMULA_READINGS = {
    arabic_key(spelling + ending): reading + suffix
    for spelling, reading, genitive in (
        ("صلى الله عليه وسلم", "sallallâhu aleyhi ve sellem", "in"),
        ("صلى الله تعالى عليه وسلم", "sallallâhu teâlâ aleyhi ve sellem", "in"),
        ("عليه الصلاة والسلام", "aleyhi’s-salâtü ve’s-selâm", "ın"),
        ("عليه الصلوة والسلام", "aleyhi’s-salâtü ve’s-selâm", "ın"),
        ("عليهم الصلاة والسلام", "aleyhimü’s-salâtü ve’s-selâm", "ın"),
        ("عليهم الصلوة والسلام", "aleyhimü’s-salâtü ve’s-selâm", "ın"),
    )
    for ending, suffix in (("", ""), ("ك", genitive), ("ڭ", genitive))
}
FORMULA_READINGS.update({
    arabic_key(spelling): reading
    for spelling, reading in (
        ("صلى الله عليه وسلمه", "sallallâhu aleyhi ve selleme"),
        ("صلى الله تعالى عليه وسلمه", "sallallâhu teâlâ aleyhi ve selleme"),
        ("صلى الله عليه وسلمى", "sallallâhu aleyhi ve sellemi"),
        ("صلى الله عليه وسلمدن", "sallallâhu aleyhi ve sellemden"),
        ("صلى الله عليه وسلمدر", "sallallâhu aleyhi ve sellemdir"),
        ("عليهم السلام", "aleyhimüsselâm"),
        ("عليه السلام", "aleyhisselâm"),
        ("عليه السلامك", "aleyhisselâmın"),
        ("عليه السلامى", "aleyhisselâmı"),
        ("قدس سره", "kuddise sirruhû"),
        ("قدس سرهدن", "kuddise sirruhûdan"),
        ("قدس سرهم", "kuddise sirruhum"),
        ("قدس اسرارهم", "kuddise esrâruhum"),
        ("رضى الله عنه", "radıyallâhu anh"),
        ("رضى الله تعالى عنه", "radıyallâhu teâlâ anh"),
        ("رضى الله عنهم", "radıyallâhu anhum"),
        ("رضى الله تعالى عنهم", "radıyallâhu teâlâ anhum"),
        ("رضى الله عنهما", "radıyallâhu anhumâ"),
        ("رضوان الله عليهم اجمعين", "rıdvânullâhi aleyhim ecma‘în"),
        ("رضوان الله تعالى عليهم اجمعيندن", "rıdvânullâhi teâlâ aleyhim ecma‘înden"),
    )
})
CONSONANT_FOLD = str.maketrans("gbdc", "kptç")
SUN_LETTERS = "تثدذرزسشصضطظلن"
ATTACHED_ARTICLES = frozenset({
    "el", "ed", "en", "er", "es", "eş", "et", "ez", "fi'ş", "fi's", "bi'l", "bi't",
    "ale'd", "ala'd", "ale'l", "ala'l",
})


@dataclass
class Word:
    line: int
    start: int
    end: int
    surface: str
    key: str
    arabic: bool
    quoted: bool = False
    suffix: str = ""


def paragraph_text(line):
    return line if isinstance(line, str) else line["text"]


def can_gloss_latin(line):
    if isinstance(line, str):
        return True
    kind = line.get("kind")
    return kind not in {"break", "epigraph", "basmala"} and (
        kind != "script" or line.get("lang", "").endswith("-Latn")
    )


def text_words(lines, ottoman, transcribed_rows=(), references=None):
    words = []
    for index, line in enumerate(lines):
        text = paragraph_text(line)
        kind = line.get("kind") if isinstance(line, dict) else None
        language = line.get("lang") if isinstance(line, dict) else None
        if kind == "break":
            continue
        # Recorded positions are also JavaScript string positions for this corpus.
        assert not any(ord(c) > 0xffff for c in text)
        quote_ranges = [m.span() for m in re.finditer(r"\[[^\]]+\]|﴿[^﴾]+﴾|«[^»]+»", text)
                        if re.search(ARABIC_WORD, m.group()) and not re.search(PLAIN_LATIN, m.group())]
        quoted_row = kind in {"basmala", "script"} or (kind == "epigraph" and (not quote_ranges or language in {"ar", "fa"}))
        quote_ranges.extend((references or {}).get(index, ()))
        for match in WORDS.finditer(text):
            value = match.group()
            is_arabic = bool(ARABIC_START.match(value))
            if is_arabic:
                quoted = quoted_row and index not in transcribed_rows and language != "ota-Arab"
                quoted = quoted or any(begin <= match.start() < end for begin, end in quote_ranges)
                words.append(Word(index, match.start(), match.end(), value, arabic_key(value), True, quoted))
            elif not ottoman:
                for part in value.split("-"):
                    if part in IZAFET_SUFFIXES and words and part != value.split("-")[0]:
                        words[-1].suffix += "-" + part
                    else:
                        words.append(Word(index, match.start(), match.end(), part, latin_key(part), False))
    return words


def quote_references(annotations, page_id, lines):
    """Use the same Arabic quotation boundaries as the reader."""
    ranges = defaultdict(list)
    for family in ("quran", "hadith"):
        for index, notes in annotations.get(family, {}).get(page_id, {}).get("osmanlica", {}).items():
            row = int(index)
            text = paragraph_text(lines[row])
            for start, surface, *_ in notes:
                if text.startswith(surface, start):
                    ranges[row].append((start, start + len(surface)))
    for note in annotations.get("quotations", {}).get(page_id, ()):
        if note.get("modes") and "osmanlica" not in note["modes"]:
            continue
        for row, line in enumerate(lines):
            text = paragraph_text(line)
            surface = note["text"] if note["text"] in text else note.get("anchor")
            if surface:
                ranges[row].extend(match.span() for match in re.finditer(re.escape(surface), text))
    return ranges


def load_reading_variants(path):
    variants = defaultdict(set)
    for number, line in enumerate(path.read_text().splitlines(), 1):
        if not line.strip() or line.startswith("#"):
            continue
        spelling, separator, reading = line.partition("\t")
        ottoman = text_words([spelling], True)
        latin = text_words([reading], False)
        if (not separator or "\t" in reading or not ottoman or not latin or any(word.arabic for word in latin)
                or len(ottoman) > 4 or len(latin) > 4):
            raise ValueError(f"{path.name}:{number}: geçersiz okunuş kaydı")
        key = "".join(word.key for word in ottoman)
        value = "".join(word.key for word in latin)
        variants[key].add(value)
    return variants


def load_reading_overrides(path):
    overrides = []
    if not path.exists():
        return overrides
    for number, line in enumerate(path.read_text().splitlines(), 1):
        if not line.strip() or line.startswith("#"):
            continue
        fields = line.split("\t")
        if len(fields) != 5:
            raise ValueError(f"{path.name}:{number}: sayfa, satır, başlangıç, yazım ve okunuş bekleniyor")
        page, row, start, spelling, reading = fields
        spelling = spelling.replace(r"\n", "\n")
        source = text_words([spelling], True)
        target = text_words([reading], False)
        if (not page or not row.isdigit() or not start.isdigit() or not source or len(source) > 4
                or not target or any(word.arabic for word in target)):
            raise ValueError(f"{path.name}:{number}: geçersiz okunuş düzeltmesi")
        overrides.append((page, int(row), int(start), spelling, reading))
    return overrides


def one_edit(first, second):
    if abs(len(first) - len(second)) > 1:
        return False
    if len(first) > len(second):
        first, second = second, first
    for i, pair in enumerate(zip(first, second)):
        if pair[0] != pair[1]:
            return first[i + (len(first) == len(second)):] == second[i + 1:]
    return True


@lru_cache(maxsize=160_000)
def similarity(ottoman, latin, latin_is_arabic):
    if latin_is_arabic:
        return 6 if ottoman == latin else -4
    if latin in FREQUENT.get(ottoman, ()):
        return 7
    key = latin_skeleton(latin)
    variants = arabic_skeletons(ottoman)
    if key in variants:
        return 5 if len(key) >= 3 else 3.6 if len(key) == 2 else 1.1 if key else -4
    if len(key) >= 4 and any(s[:2] == key[:2] and s[-1] == key[-1] and one_edit(s, key) for s in variants):
        return 1.5
    return -4


def joined(words, i):
    if i < 1 or words[i].line != words[i - 1].line or words[i].quoted or words[i - 1].quoted:
        return ""
    return words[i - 1].key + words[i].key


def align(ottoman, latin):
    """A monotone alignment lets skipped OCR fragments and editorial additions fall into gaps."""
    width = len(latin) + 1
    trace = [bytearray(width) for _ in range(len(ottoman) + 1)]
    latin_forms = [latin_skeleton(w.key) if not w.arabic else "" for w in latin]
    latin_pairs = [latin_skeleton(joined(latin, j)) if j and latin_forms[j - 1] and latin_forms[j] and w.start != latin[j - 1].start else ""
                   for j, w in enumerate(latin)]
    gap = 1.65
    earlier = None
    previous = [-gap * j for j in range(width)]
    for i, source in enumerate(ottoman, 1):
        row = [-gap * i] + [0.0] * (width - 1)
        source_forms = arabic_skeletons(source.key)
        after_conjunction = arabic_skeletons(source.key[1:]) if source.key.startswith("و") and len(source.key) > 2 else ()
        merged = joined(ottoman, i - 1)
        past_forms = arabic_skeletons(ottoman[i - 2].key) if merged else set()
        merged_forms = arabic_skeletons(merged) - source_forms - past_forms if len(merged) >= 4 else ()
        for j, target in enumerate(latin, 1):
            diagonal = previous[j - 1] + similarity(source.key, target.key, target.arabic)
            up = previous[j] - gap
            left = row[j - 1] - gap
            best, step = (diagonal, 1) if diagonal >= max(up, left) else (up, 2) if up >= left else (left, 3)
            pair = latin_pairs[j - 1]
            if (pair and after_conjunction and not source.quoted
                and latin[j - 2].key in LATIN_CONJUNCTIONS and latin_forms[j - 1] in after_conjunction):
                alternative = previous[j - 2] + 6
                if alternative > best:
                    best, step = alternative, 4
            elif (len(pair) >= 4 and pair in source_forms and not source.quoted
                  and latin_forms[j - 2] not in source_forms and latin_forms[j - 1] not in source_forms):
                alternative = previous[j - 2] + 4.5
                if alternative > best:
                    best, step = alternative, 4
            if merged_forms and not target.arabic:
                target_form = latin_forms[j - 1]
                if len(target_form) >= 4 and target_form in merged_forms:
                    alternative = earlier[j - 1] + 4.5
                    if alternative > best:
                        best, step = alternative, 5
            row[j], trace[i][j] = best, step
        earlier, previous = previous, row
    matches = []
    i, j = len(ottoman), len(latin)
    while i and j:
        step = trace[i][j]
        if step == 1:
            value = similarity(ottoman[i - 1].key, latin[j - 1].key, latin[j - 1].arabic)
            if value > 0:
                matches.append((i - 1, i, j - 1, j, value))
            i, j = i - 1, j - 1
        elif step == 2:
            i -= 1
        elif step == 3:
            j -= 1
        elif step == 4:
            matches.append((i - 1, i, j - 2, j, 4.5))
            i, j = i - 1, j - 2
        else:
            matches.append((i - 2, i, j - 1, j, 4.5))
            i, j = i - 2, j - 1
    return matches[::-1]


def supported(matches, index):
    i, end_i, j, end_j, score = matches[index]
    if score >= 5:
        return True
    before = matches[max(0, index - 3):index]
    after = matches[index + 1:index + 4]
    left = any(s >= 3.6 and i - ei <= 3 and j - ej <= 3 for _, ei, _, ej, s in before)
    right = any(s >= 3.6 and si - end_i <= 3 and sj - end_j <= 3 for si, _, sj, _, s in after)
    return (left or right) if score >= 3.6 else (left and right)


@lru_cache(maxsize=None)
def reading_skeleton(word):
    plain = "".join(
        letter if letter in "çğöşü" else "".join(
            char for char in unicodedata.normalize("NFD", letter) if unicodedata.category(char) != "Mn"
        )
        for letter in word
    )
    return repeated_letters(latin_skeleton(plain).translate(CONSONANT_FOLD))


@lru_cache(maxsize=None)
def reading_skeletons(spelling):
    stems = {spelling}
    # The printed edition uses kef for both k and the old nasal sound,
    # and writes vowel he in words which have no h in the transcription.
    if spelling.startswith("ال") and len(spelling) > 2 and spelling[2] in SUN_LETTERS:
        stems.add(spelling[2:])
    if "ه" in spelling:
        stems.update({spelling.replace("ه", ""), spelling.replace("ه", "ت")})
    if "ڭك" in spelling or "نك" in spelling:
        stems.update(stem.replace("ڭك", "ن").replace("نك", "ن") for stem in list(stems))
    forms = set().union(*(arabic_skeletons(stem) for stem in stems))
    if spelling.endswith("كك"):
        forms.update(form + "n" for form in arabic_skeletons(spelling[:-1]))
    return {repeated_letters(form.translate(CONSONANT_FOLD)) for form in forms}


@lru_cache(maxsize=100_000)
def recovery_score(spelling, reading):
    if reading in FREQUENT.get(spelling, ()) or reading in READING_VARIANTS.get(spelling, ()):
        return 8
    standard = similarity(spelling, reading, False)
    form = reading_skeleton(reading)
    if standard >= 3.6:
        return 7
    if len(form) >= 2 and form in reading_skeletons(spelling):
        return 6
    return 0


def gap_score(spelling, reading, reviewed):
    if reading in reviewed.get(spelling, ()):
        return 9
    score = recovery_score(spelling, reading)
    if not score and spelling.startswith("و") and reading.startswith("ve"):
        score = recovery_score(spelling[1:], reading[2:])
    return score


def close_reading(word, target):
    """Allow a minor spelling difference when both immediate neighbors already align."""
    form = reading_skeleton(target.key)
    forms = reading_skeletons(word.key)
    if word.quoted or target.arabic or len(form) < 3:
        return False
    if "\u064b" in word.surface and form.endswith("n") and form[:-1] in forms:
        return True
    for candidate in forms:
        if len(candidate) >= 3 and candidate[0] == form[0] and candidate[-1] == form[-1] and one_edit(candidate, form):
            return True
        if len(form) >= 4 and len(candidate) == len(form) and (candidate[1:] == form[1:] or candidate[:-1] == form[:-1]):
            return True
    return False


def word_groups(words, lines, limit):
    """List candidate spans without crossing a paragraph or intervening punctuation."""
    groups = []
    for i, first in enumerate(words):
        spans = []
        for j in range(i, min(i + limit, len(words))):
            word = words[j]
            if word.line != first.line or word.quoted or word.arabic != first.arabic:
                break
            if j > i:
                previous = words[j - 1]
                between = lines[word.line][previous.end:word.start]
                if not between.isspace() and (first.arabic or between):
                    break
            spans.append((j + 1, "".join(part.key for part in words[i:j + 1])))
        groups.append(spans)
    return groups


def complete_formulas(words, lines, notes_by_row):
    """Produce complete readings for formulas with missing or partial markers."""
    consumed = 0
    for start, candidates in enumerate(word_groups(words, lines, 5)):
        if start < consumed:
            continue
        for end, spelling in reversed(candidates):
            reading = FORMULA_READINGS.get(spelling)
            if not reading:
                continue
            first, last = words[start], words[end - 1]
            notes = notes_by_row.setdefault(first.line, [])
            intersecting = [note for note in notes if note[0] < last.end and first.start < note[0] + len(note[1])]
            if any(offset < first.start or offset + len(surface) > last.end for offset, surface, _ in intersecting):
                break
            if not all(any(offset <= word.start and word.end <= offset + len(surface)
                           for offset, surface, _ in intersecting) for word in words[start:end]):
                notes[:] = [note for note in notes if note not in intersecting]
                yield first.line, first.start, lines[first.line][first.start:last.end], reading
            consumed = end
            break


def recover_matches(source, target, original, modern, score_for):
    """Find spelling matches in a gap, preferring individual words."""
    if not source or not target:
        return []
    starts = word_groups(source, original, 4)
    readings = word_groups(target, modern, 4)
    width = len(target) + 1
    best = [[0] * width for _ in range(len(source) + 1)]
    chosen = {}
    for i in range(len(source) - 1, -1, -1):
        for j in range(len(target) - 1, -1, -1):
            best[i][j] = max(best[i + 1][j], best[i][j + 1])
            if target[j].arabic:
                continue
            for end_i, spelling in starts[i]:
                for end_j, reading in readings[j]:
                    extra = end_i - i + end_j - j - 2
                    # Longer spans need more spelling evidence.
                    score = score_for(spelling, reading)
                    if not score or (score < 8 and extra > 1 and len(reading_skeleton(reading)) < extra + 1):
                        continue
                    value = best[end_i][end_j] + score - extra
                    if value > best[i][j]:
                        best[i][j] = value
                        chosen[i, j] = end_i, end_j
    matches = []
    i = j = 0
    while i < len(source) and j < len(target):
        match = chosen.get((i, j))
        if match:
            end_i, end_j = match
            matches.append((i, source[i:end_i], j, target[j:end_j]))
            i, j = match
        elif best[i + 1][j] >= best[i][j + 1]:
            i += 1
        else:
            j += 1
    return matches


def recover_gap(source, target, original, modern, score_for):
    matches = recover_matches(source, target, original, modern, recovery_score)
    result = []
    previous_source = previous_target = 0
    for i, source_span, j, target_span in [*matches, (len(source), [], len(target), [])]:
        source_gap = source[previous_source:i]
        target_gap = target[previous_target:j]
        if len(source_gap) == len(target_gap) == 1 and close_reading(source_gap[0], target_gap[0]):
            result.append((previous_source, source_gap, target_gap))
        else:
            for start, words, _, readings in recover_matches(source_gap, target_gap, original, modern, score_for):
                result.append((previous_source + start, words, readings))
        if source_span:
            result.append((i, source_span, target_span))
        previous_source, previous_target = i + len(source_span), j + len(target_span)
    return result


def target_reading(target, line):
    parts = [target[0].surface + target[0].suffix]
    for previous, word in zip(target, target[1:]):
        separator = "-" if word.start == previous.start else line[previous.end:word.start]
        parts.append(separator + word.surface + word.suffix)
    return "".join(parts).rstrip("’")


def restore_compound_readings(aligned, ottoman, latin, original, modern, covered, untranscribed, reviewed):
    """Extend a partial match to a reviewed compound in the same passage."""
    latin_positions = {id(word): position for position, word in enumerate(latin)}
    latin_groups = word_groups(latin, modern, 4)
    source_matches = {}
    target_matches = {}
    for index, (start, source, target) in enumerate(aligned):
        for position in range(start, start + len(source)):
            source_matches[position] = index
        for word in target:
            target_matches[id(word)] = index

    replacements = []
    replaced = set()
    for start, groups in enumerate(word_groups(ottoman, original, 4)):
        for stop, spelling in groups:
            if spelling not in reviewed:
                continue
            positions = set(range(start, stop))
            if positions & untranscribed:
                continue
            matches = {source_matches[position] for position in positions if position in source_matches}
            if len(matches) != 1 or matches & replaced:
                continue
            index = next(iter(matches))
            anchor, source, target = aligned[index]
            if anchor < start or anchor + len(source) > stop:
                continue
            first = latin_positions[id(target[0])]
            last = latin_positions[id(target[-1])]
            choices = [
                latin[left:right]
                for left in range(max(0, last - 3), first + 1)
                for right, reading in latin_groups[left]
                if right > last and reading in reviewed[spelling]
                and all(target_matches.get(id(token), index) == index for token in latin[left:right])
            ]
            if len(choices) != 1:
                continue
            tokens = choices[0]
            if len(source) == stop - start and len(target) == len(tokens):
                continue
            replacements.append((start, ottoman[start:stop], tokens))
            replaced.add(index)
            covered.update(positions)
            source_matches.update(dict.fromkeys(positions, index))
            target_matches.update((id(token), index) for token in tokens)
    return [match for index, match in enumerate(aligned) if index not in replaced] + replacements


def transcribed_rows(original, modern):
    return {
        i for i, (source, target) in enumerate(zip(original, modern))
        if isinstance(source, dict) and isinstance(target, dict)
        and source.get("kind") == target.get("kind")
        and target.get("lang") in {"ar-Latn", "fa-Latn"}
        and source.get("lang") in {None, target["lang"].removesuffix("-Latn")}
    }


def load_glossary(paths):
    glossary = {}
    aliases_by_key = {}
    for path in paths:
        for row in path.read_text().splitlines():
            if not row.strip() or row.startswith("#"):
                continue
            lemma, meaning, *aliases = row.split("\t")
            if not lemma.strip() or not meaning.strip() or len(aliases) > 1:
                raise ValueError(f"Geçersiz sözlük satırı ({path.name}): {row}")
            key = tuple(latin_key(w.group()) for w in PLAIN_LATIN.finditer(lemma))
            glossary.setdefault(key, (lemma, meaning))
            for alias in filter(str.strip, aliases[0].split("|") if aliases else ()):
                key = tuple(latin_key(w.group()) for w in PLAIN_LATIN.finditer(alias))
                if key:
                    aliases_by_key.setdefault(key, (lemma, meaning))
    return {**aliases_by_key, **glossary}, len(glossary)


def glosses(text, glossary, max_words):
    words = list(PLAIN_LATIN.finditer(text))
    keys = [latin_key(w.group()) for w in words]
    start = 0
    while start < len(words):
        end = start + 1
        while end < min(start + max_words, len(words)) and text[words[end - 1].end():words[end].start()].isspace():
            end += 1
        for past in range(end, start, -1):
            key = tuple(keys[start:past])
            note = glossary.get(key)
            if not note:
                final = key[-1]
                for suffix in SUFFIXES:
                    if len(final) >= len(suffix) + 4 and final.endswith(suffix):
                        stem = final[:-len(suffix)].rstrip("'")
                        if suffix in IZAFET_SUFFIXES:
                            stem = stem.removesuffix("-")
                        note = glossary.get((*key[:-1], stem))
                        if note:
                            break
            if note:
                begin, stop = words[start].start(), words[past - 1].end()
                yield begin, text[begin:stop], note
                break
        start = past if note else start + 1


def word_notes_for_span(matches, original, modern, note_spans):
    """Project a glossary phrase only where every word has a contiguous source match."""
    by_start = {(target[0].line, target[0].start): index for index, (_, _, target) in enumerate(matches)}
    phrases = {}
    for line, spans in note_spans.items():
        for start, surface, (_, meaning) in spans:
            first = by_start.get((line, start))
            if first is None:
                continue
            stop = start + len(surface)
            source_start, source, target = matches[first]
            source_end = source_start + len(source)
            last = first
            while target[-1].end < stop and last + 1 < len(matches):
                next_start, next_source, next_target = matches[last + 1]
                if (next_start != source_end or next_source[0].line != source[0].line or next_target[0].line != line
                    or not modern[line][target[-1].end:next_target[0].start].isspace()
                    or not original[source[0].line][source[-1].end:next_source[0].start].isspace()):
                    break
                source_end += len(next_source)
                source = [*source, *next_source]
                target = next_target
                last += 1
            if target[-1].line == line and target[-1].end == stop:
                phrases[first] = (last, source, surface, meaning)
    return phrases


def build(glossary_paths, review_path):
    reviewed_variants = load_reading_variants(ROOT / "tools/reading-variants.tsv")
    reading_overrides = load_reading_overrides(ROOT / "tools/reading-overrides.tsv")

    @lru_cache(maxsize=100_000)
    def score_for_gap(spelling, reading):
        return gap_score(spelling, reading, reviewed_variants)

    corpus = json.loads((ROOT / "dist/corpus.js").read_text().removeprefix("window.ARVASI = ").strip().removesuffix(";"))
    riyaz = ROOT / "dist/riyaz.js"
    if riyaz.exists():
        addition = json.loads(riyaz.read_text().removeprefix("window.ARVASI_RIYAZ = ").strip().removesuffix(";"))
        corpus["pages"].extend(page for page in addition["pages"] if not page.get("scanOnly"))
    annotations_path = ROOT / "dist/text-annotations.js"
    annotations = json.loads(annotations_path.read_text().removeprefix("window.ARVASI_TEXT_ANNOTATIONS = ").strip().removesuffix(";"))

    glossary, count = load_glossary(glossary_paths)
    max_words = max((len(key) for key in glossary), default=1)
    entries = {}
    records = {}
    observations = defaultdict(Counter)
    candidates = {}
    review = []

    def record(mode, page, line, start, text, note):
        entry = entries.setdefault(note, len(entries))
        records.setdefault(page, {}).setdefault(mode, {}).setdefault(line, []).append([start, text, entry])

    for page in corpus["pages"]:
        page_id = page["id"]
        original = page["osmanlica"]["text"]
        modern = page["latince"]["text"]
        original_text = list(map(paragraph_text, original))
        modern_text = list(map(paragraph_text, modern))
        for index, text in enumerate(modern_text):
            if abbreviation := TRANSCRIPTION_ABBREVIATION.search(text):
                raise ValueError(f"{page_id}, transkripsiyon satırı {index + 1}: {abbreviation.group()} kısaltmasını açın")
        note_spans = {}
        for i, line in enumerate(modern):
            if not can_gloss_latin(line):
                continue
            note_spans[i] = list(glosses(modern_text[i], glossary, max_words))
            for start, surface, note in note_spans[i]:
                if latin_key(note[0]) not in LATIN_BASIC:
                    record("latince", page_id, i, start, surface, note)

        ottoman = text_words(original, True, transcribed_rows(original, modern), quote_references(annotations, page_id, original))
        latin = text_words(modern, False)
        matches = align(ottoman, latin)
        source_is_ocr = page["osmanlica"]["status"] == "ocr"
        covered = set()
        untranscribed = set()
        aligned = []
        anchors = []
        candidates[page_id] = (ottoman, covered, untranscribed, original_text)
        for index, (begin, end, latin_start, latin_end, score) in enumerate(matches):
            source = ottoman[begin:end]
            target = latin[latin_start:latin_end]
            if any(w.arabic for w in target):
                untranscribed.update(range(begin, end))
                anchors.append((begin, end, latin_start, latin_end))
                continue
            if any(w.quoted for w in source) or (source_is_ocr and score < 3.6) or not supported(matches, index):
                continue
            if (latin_start > 0 and latin[latin_start - 1].line == target[0].line
                and latin[latin_start - 1].start == target[0].start
                and latin[latin_start - 1].key in ATTACHED_ARTICLES):
                continue
            if len(source) > 1 and not original_text[source[0].line][source[0].end:source[-1].start].isspace():
                continue
            aligned.append((begin, source, target))
            anchors.append((begin, end, latin_start, latin_end))
            covered.update(range(begin, end))
            if len(source) == len(target) == 1 and score >= 5:
                observations[source[0].key][target[0].surface + target[0].suffix] += 1

        previous_source = previous_target = 0
        for begin, end, latin_start, latin_end in [*anchors, (len(ottoman), len(ottoman), len(latin), len(latin))]:
            for offset, source, target in recover_gap(ottoman[previous_source:begin], latin[previous_target:latin_start],
                                                      original_text, modern_text, score_for_gap):
                start = previous_source + offset
                aligned.append((start, source, target))
                covered.update(range(start, start + len(source)))
            previous_source, previous_target = end, latin_end
        aligned = restore_compound_readings(aligned, ottoman, latin, original_text, modern_text,
                                            covered, untranscribed, reviewed_variants)
        aligned.sort(key=lambda match: match[0])

        phrases = word_notes_for_span(aligned, original_text, modern_text, note_spans)
        consumed = -1
        for index, (_, source, target) in enumerate(aligned):
            if index <= consumed:
                continue
            if index in phrases:
                consumed, source, reading, meaning = phrases[index]
                note = (reading, meaning)
            else:
                reading = target_reading(target, modern_text[target[0].line])
                note = (reading,)
                for start, surface, (_, meaning) in glosses(reading, glossary, max_words):
                    if start == 0 and surface == reading:
                        note = (reading, meaning)
            line, left = source[0].line, source[0].start
            surface = original_text[line][left:source[-1].end]
            record("osmanlica", page_id, line, left, surface, note)
            review.append(f"{page_id}\t{line}\t{surface}\t{reading}")

    known = {}
    for key, evidence in observations.items():
        if len({latin_key(reading) for reading in evidence}) == 1 and sum(evidence.values()) >= 2:
            known[key] = evidence.most_common(1)[0][0]
    unambiguous = {key: next(iter(readings)) for key, readings in FREQUENT.items() if len(readings) == 1}
    for key, reading in unambiguous.items():
        known.setdefault(key, reading)

    for page_id, (words, covered, untranscribed, original_text) in candidates.items():
        for i, word in enumerate(words):
            if i in covered or i in untranscribed or word.quoted or word.key not in known:
                continue
            if len(word.key) < 3 and word.key not in unambiguous:
                continue
            if not ({i - 1, i + 1} & covered):
                continue
            reading = known[word.key]
            inferred = next((note[1] for left, surface, note in glosses(reading, glossary, max_words)
                             if left == 0 and surface == reading), None)
            record("osmanlica", page_id, word.line, word.start, word.surface, (reading, inferred) if inferred else (reading,))
            review.append(f"{page_id}\t{word.line}\t{word.surface}\t{reading}\tkayıtlı")
        notes_by_row = records.setdefault(page_id, {}).setdefault("osmanlica", {})
        for line, start, surface, reading in complete_formulas(words, original_text, notes_by_row):
            record("osmanlica", page_id, line, start, surface, (reading,))
            review.append(f"{page_id}\t{line}\t{surface}\t{reading}\tkalıp")

    page_text = {
        page["id"]: list(map(paragraph_text, page["osmanlica"]["text"]))
        for page in corpus["pages"] if page.get("osmanlica", {}).get("text")
    }
    for page_id, line, start, spelling, reading in reading_overrides:
        if page_id not in page_text or line >= len(page_text[page_id]) or not page_text[page_id][line].startswith(spelling, start):
            raise ValueError(f"Okunuş düzeltmesi kaynak metinle eşleşmiyor: {page_id} satır {line} ofset {start} {spelling!r}")
        end = start + len(spelling)
        notes = records.setdefault(page_id, {}).setdefault("osmanlica", {}).setdefault(line, [])
        notes[:] = [item for item in notes if item[0] + len(item[1]) <= start or item[0] >= end]
        record("osmanlica", page_id, line, start, spelling, (reading,))
        review.append(f"{page_id}\t{line}\t{spelling}\t{reading}\tmatbu-düzeltmesi")

    for variants in records.values():
        for lines in variants.values():
            for notes in lines.values():
                notes.sort()
    result = {"entries": list(entries), "pages": records}
    (ROOT / "dist/word-notes.js").write_text("window.ARVASI_WORD_NOTES = " + json.dumps(result, ensure_ascii=False, separators=(",", ":")) + ";\n")
    print(f"{count} sözlük maddesi, {len(entries)} açıklama ve okunuş.")
    for mode in ("osmanlica", "latince"):
        print(mode, len([p for p in records.values() if p.get(mode)]), sum(len(notes) for p in records.values() for notes in p.get(mode, {}).values()))
    if review_path:
        review_path.write_text("\n".join(review) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("glossaries", nargs="*", type=Path, default=[ROOT / "tools/glossary.tsv"])
    parser.add_argument("--review", type=Path)
    options = parser.parse_args()
    build(options.glossaries, options.review)
