"""Finds dates in text that an OCR service read from a package, and says which days they can mean."""
import re
from datetime import date

MONTHS = {}
for number, names in enumerate([
    "JAN JANV JANVIER JANUARY JANUAR ENE ENERO GEN GENNAIO JANEIRO STY LED ЯНВ OCAK",
    "FEB FEV FEVR FEVRIER FEBRUARY FEBRUAR FEBRERO FEBBRAIO FEVEREIRO LUT UNO ФЕВ SUBAT",
    "MAR MARS MARCH MARZ MAERZ MRZ MARZO MARCO MAART MRT BRE МАР MART",
    "APR AVR AVRIL APRIL ABR ABRIL APRILE KWI DUB АПР NISAN",
    "MAY MAI MAYO MAG MAGGIO MAIO MEI MAJ KVE МАЙ MAYIS",
    "JUN JUIN JUNE JUNI JUNIO GIU GIUGNO JUNHO CZE CVN ИЮН HAZIRAN",
    "JUL JUIL JUILLET JULY JULI JULIO LUG LUGLIO JULHO LIP CVC ИЮЛ TEMMUZ",
    "AUG AOUT AOU AUGUST AGO AGOSTO AUGUSTUS SIE SRP АВГ AGUSTOS",
    "SEP SEPT SEPTEMBRE SEPTEMBER SEPTIEMBRE SET SETTEMBRE SETEMBRO WRZ ZAR СЕН EYLUL",
    "OCT OCTOBRE OCTOBER OKT OKTOBER OCTUBRE OTT OTTOBRE OUT OUTUBRO PAZ RIJ ОКТ EKIM",
    "NOV NOVEMBRE NOVEMBER NOVIEMBRE NOVEMBRO LIS НОЯ KASIM",
    "DEC DECEMBRE DECEMBER DEZ DEZEMBER DIC DICIEMBRE DICEMBRE DEZEMBRO GRU PRO ДЕК ARALIK",
], 1):
    for name in names.split():
        MONTHS[name] = number
NAME = "(" + "|".join(sorted(MONTHS, key=len, reverse=True)) + ")"
SEP = r"\s?[./\-,·•'’|\\]\s?"

WORDS = re.compile(r"""best\s*(before|by|if\s*used|bef|b/f)|use\s*(by|before)|sell\s*by|\bbbe?d?\b|\bb\.b\.?|\bb/b|\bexp\b|\bexp[.:\s]|expir|\bexpd?t?\b|consume\s*(by|before)|
enjoy\s*by|freshest|fresh\s*until|freeze\s*by|display\s*until|\bpkd\b|\bpacked\b|packed\s*on|\bprod\b|\bmf[gd]\b|\bmfg?\s*date|manufactur|
consommer|consom\.|\bavant\s*(le|fin|:)|date\s*limite|\bdluo\b|\bddm\b|\bdlc\b|
haltbar|\bmhd\b|verbrauchen\s*bis|mind\.|
prefer(en|ib)|\bcons\.?\s*pref|caduc|\bcad\b|\bcad[.:]|\bvenc|vence|consumir|\belab|fecha|f\.\s*(cad|elab|venc)|
consumar|\bscad|\bentro\b|valid(ade|ez|ity)|\bval[.:]|\bfab[.:\s]|preferência|preferencia|
houdbaar|\btht\b|gebruiken\s*tot|
spoży|ważności|termin|trvanliv|spot[rř]ebujte|minim[aá]lna|
b[aä]st\s*f[oö]re|bedst\s*f[oø]r|best\s*f[oø]r|holdbar|f[oö]rbrukning|
parasta\s*ennen|käyttöpäivä|parim\s*enne|geriausi|ieteicams|
megőrzi|fogyaszthat|
expir[aă]|consuma\s*de|
upotrij|upotreb|rok\s*(tra|upo)|uporab|
годен|употреб|изготов|срок|най-добър|до:|
ανάλωση|κατά\s*προτίμηση|
\btett\b|\bstt\b|tüketim|
賞味|消費期限|保质|保質|生产日期|生産日期|有效|此日期前|製造|유통기한|소비기한|까지|제조|
انتهاء|صلاحية|إنتاج|לשימוש|עדיף|ควรบริโภค|หมดอายุ|ผลิต|\bhsd\b|\bnsx\b|baik\s*digunakan|sebelum""".replace("\n", ""), re.I)

PATTERNS = [
    ("ymd", re.compile(r"(?<![\d./\-])(20[0-3]\d|25[5-7]\d)(" + SEP + r")(\d{1,2})(?:" + SEP + r")(\d{1,2})(?!\d)"), (1, 3, 4)),
    ("ymd", re.compile(r"(?<![\d./\-])(?<!\d\s)(20[0-3]\d|25[5-7]\d)(\s)(\d{1,2})\s(\d{1,2})(?!\d)"), (1, 3, 4)),
    ("dmy", re.compile(r"(?<![\d./\-,])(\d{1,2})(" + SEP + r"|\s)(\d{1,2})(?:" + SEP + r"|\s)(20[0-3]\d|25[5-7]\d|\d{2})(?!\d|[.,\-]\d|/\d(?!\d:)|\s?%)"), (4, 3, 1)),
    ("cjk", re.compile(r"(20[0-3]\d)\s?[年년]\s?(\d{1,2})\s?[月월](?:\s?(\d{1,2})\s?[日일])?"), (1, 2, 3)),
    ("dny", re.compile(r"(?<!\d)(\d{1,2})\s?[./\- ]?\s?" + NAME + r"\.?\s?[./\-,' ]?\s?(20[0-3]\d|\d{2})(?!\d)"), (3, 2, 1)),
    ("ndy", re.compile(r"(?<![A-Z])" + NAME + r"\.?\s?[./\-]?\s?(\d{1,2})(?:\s?[,./\-']\s?|\s)(20[0-3]\d|\d{2})(?!\d)"), (3, 1, 2)),
    ("ynd", re.compile(r"(?<!\d)(20[0-3]\d)\s?[./\- ]?\s?" + NAME + r"\.?\s?[./\- ]?\s?(\d{1,2})(?!\d)"), (1, 2, 3)),
    ("ny", re.compile(r"(?<![A-Z\d])" + NAME + r"\.?\s?[./\-,' ]?\s?(20[0-3]\d)(?!\d)"), (2, 1, None)),
    ("my", re.compile(r"(?<![\d./\-,])(0?[1-9]|1[0-2])\s?[./\-]\s?(20[0-3]\d)(?!\d|[./\-]\d)"), (2, 1, None)),
    ("ym", re.compile(r"(?<![\d./\-,])(20[0-3]\d)\s?[./\-]\s?(0[1-9]|1[0-2])(?!\d|[./\-]\d)"), (1, 2, None)),
    ("ymd8", re.compile(r"(?<!\d)(20[12]\d)(0[1-9]|1[0-2])([0-3]\d)(?!\d)"), (1, 2, 3)),
    ("dmy8", re.compile(r"(?<!\d)([0-3]\d)(0[1-9]|1[0-2])(20[12]\d)(?!\d)"), (3, 2, 1)),
]
# These say too little by themselves: they count only next to a word such as EXP.
WEAK = [
    ("six", re.compile(r"(?<!\d)(\d{2})(\d{2})(\d{2})(?!\d)"), (3, 2, 1)),
    ("my2", re.compile(r"(?<![\d./\-,])(0[1-9]|1[0-2])\s?[./\-]\s?([123]\d)(?!\d|[./\-,]\d|\s?%)"), (2, 1, None)),
    ("ny2", re.compile(r"(?<![A-Z\d])" + NAME + r"\.?\s?[./\-,' ]?\s?([123]\d)(?!\d)"), (2, 1, None)),
    ("dn", re.compile(r"(?<!\d)(\d{1,2})\s?[./\- ]?\s?" + NAME + r"(?![A-Z])"), (None, 2, 1)),
    ("nd", re.compile(r"(?<![A-Z\d])" + NAME + r"\.?\s?[./\- ]?\s?(\d{1,2})(?!\d)"), (None, 1, 2)),
    ("dm", re.compile(r"(?<![\d./\-,])([0-3]\d)\s?[./]\s?(0[1-9]|1[0-2])(?!\d|[./\-,]\d|\s?%)"), (None, 2, 1)),
]


def fold(text):
    """Upper case without accents, with the same number of letters."""
    out = []
    for c in text.upper() if len(text.upper()) == len(text) else (x.upper() if len(x.upper()) == 1 else x for x in text):
        out.append({"É": "E", "È": "E", "Ê": "E", "Û": "U", "Ù": "U", "Ä": "A", "Å": "A", "Ç": "C", "Ş": "S", "Ğ": "G", "Ü": "U", "Í": "I", "Á": "A", "Ú": "U", "Ý": "Y"}.get(c, c))
    return "".join(out)


def number(text):
    return MONTHS[text] if text in MONTHS else int(text)


def days(kind, year, month, day):
    """All days that this can mean, as 2027-03-31, 2027-03 or 03-31."""
    is_short = year is not None and year < 100
    if year is not None:
        year = year - 543 if year > 2500 else year + 2000 if year < 100 else year
    tries = [(year, month, day)]
    if kind in ("dmy", "dm") and month != day:
        tries.append((year, day, month))
    if kind in ("dmy", "six") and is_short and day is not None:
        tries.append((day + 2000, month, year - 2000))
    found = []
    for y, m, d in tries:
        if m is None or not 1 <= m <= 12 or (y is not None and not 2006 <= y <= 2036):
            continue
        try:
            date(y or 2024, m, 1 if d is None else d)
        except ValueError:
            continue
        name = "-".join(f"{part:0{size}}" for part, size in ((y, 4), (m, 2), (d, 2)) if part is not None)
        if name not in found:
            found.append(name)
    return found


def is_clean(kind, text, after=""):
    """Numbers of a table stand next to each other too, but with other marks between them than a date has."""
    if kind not in ("dmy", "ymd"):
        return True
    if re.fullmatch(r"\d\d \d\d \d\d", text) and re.match(r" \d\d(?!\d)", after):
        # "22 06 27 92" is a telephone number.
        return False
    marks = [part.strip() for part in re.findall(r"\D+", text)]
    if "" in marks and len(set(marks)) > 1 and re.match(r"\d ", text):
        # "A1 10/2017" is a machine and a month.
        return False
    return "," not in marks and (len(set(marks)) == 1 or "" in marks and re.search(r"\d{4}", text) is not None)


def find(text, is_date=False):
    """Dates in the text as (start, end, kind, days, is there a word such as EXP near it). With is_date it is known that there is one."""
    plain, taken, found = fold(text), [], []
    marks = [m.span() for m in WORDS.finditer(text)]
    lines = [0] + [m.end() for m in re.finditer("\n", text)] + [len(text) + 1]
    for weak, patterns in ((False, PATTERNS), (True, WEAK)):
        for kind, pattern, (y, m, d) in patterns:
            for hit in pattern.finditer(plain):
                start, end = hit.span()
                if "\n" in plain[start:end] or not is_clean(kind, plain[start:end], plain[end:]) or any(start < b and end > a for a, b in taken):
                    continue
                row = next(i for i in range(len(lines) - 1) if lines[i] <= start < lines[i + 1])
                low, high = lines[max(0, row - 1)], lines[min(len(lines) - 1, row + 2)]
                near = any(a < high and b > low for a, b in marks)
                same = any(a < lines[row + 1] and b > lines[row] for a, b in marks)
                if weak and not same and not is_date:
                    continue
                try:
                    possible = days(kind, *(None if g is None or hit.group(g) is None else number(hit.group(g)) for g in (y, m, d)))
                except ValueError:
                    continue
                if possible:
                    taken.append((start, end))
                    found.append((start, end, kind, possible, near))
    return sorted(found)


if __name__ == "__main__":
    for line in ["EXP 12.05.24 L123", "BEST BY SEP 12 2024 1", "20240512", "à consommer avant fin: 03/2025", "2024년 05월 12일까지", "BB 05/24", "12 05 2024 09:30",
                 "Tel 01.23.45.67.89", "1,5 12,3 24,0", "31AOÛT25", "MHD: 30.02.25", "11/2024", "E 24-SEP-2026", "JUL 04 25 B2", "BBE 250131"]:
        print(line, find(line))
