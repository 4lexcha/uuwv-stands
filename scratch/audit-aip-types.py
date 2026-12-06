#!/usr/bin/env python3
"""Аудит сопоставлений ICAO-ACFT type по всем строкам АИП-таблицы Внуково-1
(владелец 06.12.2026, data/aip-stand-types-raw.txt).

Три слоя проверки на каждый тип:
  1. АИП-строка -> ICAO-коды (DOC 8643, знания аудита) — что выведено;
  2. v1-датасет (stands.json, слой АИП-правил) — числится ли код и совпадает
     ли список стоянок с АИП-строкой;
  3. resolvability в приложении: wing_code (класс крыла) или aliases.
Выход: подтверждённые / расхождения v1<->АИП / нет сопоставления.
"""
import json
import re
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

RAW = "data/aip-stand-types-raw.txt"
V1 = "stands.json"
REF = "data/type-reference.json"

# Строка АИП -> ICAO-коды DOC 8643 (аудит 06.12.2026)
AIP_TO_ICAO = [
    ("А-220-300", ["BCS3"]),
    ("А-300-600, A-300-600R", ["A306"]),
    ("А-310-222, -200, -300", ["A310"]),
    ("А-318", ["A318"]),
    ("А-319-100", ["A319"]),
    ("A-319 Sharklet, NEO", ["A19N"]),  # neo; Sharklets код не меняют (A319)
    ("А-320-100", ["A320"]),
    ("А-320-200", ["A320"]),            # строка АИП «1» — артефакт вёрстки
    ("А-320-210", ["A320"]),
    ("A-320 Sharklet, NEO", ["A20N"]),
    ("А-321-100, -200", ["A321"]),
    ("A-321 Sharklet", ["A321"]),
    ("A-321 NEO", ["A21N"]),
    ("А-330-200", ["A332"]),
    ("А-330-300", ["A333"]),
    ("А-330-8000", ["A338"]),           # A330-800; «8000» — опечатка АИП
    ("А-340-200, -300, -300E", ["A342", "A343"]),
    ("А-340-500", ["A345"]),
    ("А-340-600", ["A346"]),
    ("А-350-900", ["A359"]),
    ("А-380-700, -800", ["A388"]),      # -700 не существует, только A380-800
    ("ATR-42-300, -320, -500", ["AT43", "AT45"]),
    ("ATR-72-200, -210, -500", ["AT72", "AT75"]),
    ("В727-200", ["B722"]),
    ("В737-200", ["B732"]),
    ("В737-300, -300W", ["B733"]),
    ("В737-400", ["B734"]),
    ("В737-500, -500W", ["B735"]),
    ("В737-600", ["B736"]),
    ("B737-600W", ["B736"]),
    ("В737-700", ["B737"]),
    ("B737-700W, -700BBJ", ["B737"]),
    ("В737-800", ["B738"]),
    ("B737-800W, -800BBJ2", ["B738"]),
    ("B737-800SSW", ["B738"]),
    ("В737-900, -900ER", ["B739"]),
    ("B737-900W, -900ERW", ["B739"]),
    ("B737 MAX 8", ["B38M"]),
    ("B737 MAX 9", ["B39M"]),
    ("В747-100", ["B741"]),
    ("В747-400", ["B744"]),
    ("В747SP", ["B74S"]),
    ("В747-8", ["B748"]),
    ("В757-200, В757-200 Freighter", ["B752"]),
    ("В757-200W", ["B752"]),
    ("В757-300", ["B753"]),
    ("В767-200", ["B762"]),
    ("В767-300", ["B763"]),
    ("В767-300W", ["B763"]),
    ("В767-200ER, -300ER", ["B762", "B763"]),  # строка АИП «66» — артефакт?
    ("В767-400ER", ["B764"]),
    ("В777-200, -200ER", ["B772"]),
    ("В777-200LR", ["B77L"]),
    ("В777-300", ["B773"]),
    ("В777-300ER", ["B77W"]),
    ("В777 Freighter", ["B778"]),
    ("B787-8, B787-9", ["B788", "B789"]),
    ("С-130Н, C-130J, C-17A", ["C130", "C17"]),
    ("CRJ-100, CRJ-200", ["CRJ1", "CRJ2"]),
    ("An-12", ["AN12"]),
    ("Аn-22", ["AN22"]),
    ("Аn-72, Аn-74", ["AN72", "AN74"]),
    ("An-124-100", ["A124"]),           # ICAO AN124 — алиас в справочнике
    ("Il-62", ["IL62"]),
    ("Il-76", ["IL76"]),
    ("Il-96-300", ["IL96"]),
    ("Il-96-400Т", ["IL96"]),
    ("RRJ-95", ["SU95"]),               # также RRJ95 — алиас
    ("Tu-204, Tu-214", ["T204", "T214"]),
    ("Yak-40", ["YK40"]),
]

CYR2LAT = str.maketrans({"А": "A", "В": "B", "С": "C", "Е": "E", "М": "M",
                         "Н": "H", "К": "K", "О": "O", "Р": "P", "Т": "T", "Х": "X"})


TYPE_START_RE = re.compile(r"^(?=А-\d|Аn-\d|В\d|С-\d|[A-Za-z])")
STANDS_TAIL_RE = re.compile(r"^[\d,\s\-АВСЕМНКРОТХA-Z]+$")


def split_type_line(line):
    """Тип и инлайн-стоянки: разрез на ПОСЛЕДнем пробеле, где голова не
    кончается запятой, а хвост — только стоянки («B737 MAX 8 1, 3, ...» ->
    («B737 MAX 8», «1, 3, ...»); «А-340-200, -300, -300E» -> (строка, ''))."""
    best = None
    for i in range(1, len(line)):
        if line[i] != " ":
            continue
        head, tail = line[:i], line[i + 1:]
        if head.endswith(",") or not tail or tail[0] not in "-0123456789":
            continue
        if not STANDS_TAIL_RE.match(tail):
            continue
        best = (head, tail)
    return best


def parse_raw(path):
    """АИП-строки в порядке следования -> [(тип-строка, стоянки-вербатим)].

    Тип-старт = строка, начинающаяся с А-/Аn-/ВN/С-/латиницы; список стоянок
    может быть в хвосте той же строки или на следующих строках.
    """
    lines = [l.strip() for l in open(path, encoding="utf-8").read().splitlines()]
    lines = [l for l in lines if l and l != "STANDS"]
    rows, cur_type, cur_stands = [], None, []

    def flush():
        nonlocal cur_type, cur_stands
        if cur_type is not None:
            rows.append((cur_type, " ".join(cur_stands)))
        cur_type, cur_stands = None, []

    for l in lines:
        if TYPE_START_RE.match(l):
            flush()
            split = split_type_line(l)
            if split:
                cur_type, cur_stands = split[0], [split[1]]
            else:
                cur_type, cur_stands = l, []
        else:
            cur_stands.append(l)
    flush()
    return rows


def expand_stands(blob):
    out = set()
    for token in blob.split(","):
        t = token.strip()
        if not t:
            continue
        m = re.fullmatch(r"(\d{1,3})-(\d{1,3})([A-Z])?", t.translate(CYR2LAT))
        if m:
            lo, hi = int(m.group(1)), int(m.group(2))
            suf = m.group(3) or ""
            for n in range(lo, hi + 1):
                out.add(f"{n}{suf}")
        else:
            out.add(t.translate(CYR2LAT))
    return out


def main():
    raw_rows = parse_raw(RAW)
    v1 = json.load(open(V1, encoding="utf-8"))
    t1 = v1["airports"]["UUWW"]["terminals"]["terminal1"]
    ref = json.load(open(REF, encoding="utf-8"))
    wing, aliases = ref["wing_code"], ref.get("aliases", {})

    def resolve(code):
        """Код -> (класс крыла, как разрешён)."""
        if code in wing:
            return wing[code], "wing_code"
        if code in aliases:
            tgt = aliases[code]
            if tgt in wing:
                return wing[tgt], f"alias->{tgt}"
        return None, None

    # v1: тип -> стоянки
    skip = {"name", "passenger", "closed", "closed_notam", "remote", "cargo"}
    v1_types = {k: set(v) for k, v in t1.items() if k not in skip and isinstance(v, list)}

    # выравниваем строки raw с таблицей знаний по порядку
    if len(raw_rows) != len(AIP_TO_ICAO):
        print(f"ВНИМАНИЕ: строк в raw {len(raw_rows)}, в таблице знаний {len(AIP_TO_ICAO)}")
    n_ok = n_diff = 0
    missing_map, unresolved, v1_missed = [], [], []
    print(f"{'АИП-строка':38} {'ICAO':16} {'v1':4} {'сходится':9} прим.")
    for (raw_type, blob), (lbl, codes) in zip(raw_rows, AIP_TO_ICAO):
        aip_stands = expand_stands(blob)
        notes = []
        for code in codes:
            cls, how = resolve(code)
            if cls is None:
                unresolved.append((lbl, code, "нет в wing_code/aliases"))
            v1_set = v1_types.get(code)
            if v1_set is None:
                v1_missed.append((lbl, code))
                notes.append(f"{code}: НЕТ в v1")
            elif aip_stands != v1_set:
                only_aip = sorted(aip_stands - v1_set)
                only_v1 = sorted(v1_set - aip_stands)
                notes.append(f"{code}: АИП-only={only_aip} v1-only={only_v1}")
            else:
                n_ok += 1
        tag = "OK" if not notes else "; ".join(notes)
        if notes:
            n_diff += 1
        print(f"{lbl[:38]:38} {','.join(codes):16} "
              f"{'да' if all(c in v1_types for c in codes) else '—':4} "
              f"{'да' if not notes else 'НЕТ':9} {tag[:60]}")

    print(f"\nСовпало стоянок-списков: {n_ok} кодов из {len(AIP_TO_ICAO)} строк; строк с расхождением: {n_diff}")
    if unresolved:
        print("\n## НЕТ сопоставления в справочнике (нужны ICAO-коды):")
        for lbl, code, why in unresolved:
            print(f"  {lbl} -> {code}: {why}")
    else:
        print("\n## Незаполненных сопоставлений НЕТ — все строки АИП покрыты ICAO-кодами.")
    if v1_missed:
        print("\n## Код отсутствует в v1-датасете:")
        for lbl, code in v1_missed:
            print(f"  {lbl} -> {code}")


if __name__ == "__main__":
    main()
