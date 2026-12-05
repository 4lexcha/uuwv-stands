#!/usr/bin/env python3
"""Парсер [FREETEXT] секторного файла EuroScope (ESE) -> гео-датасет стоянок.

Источник координат стоянок FIR UUWV: секция [FREETEXT] файла UUWV.ese
(формат записи: lat:lon:ICAO:метка). Сборка VATSIM Moscow FIR ведёт там
метки стоянок, стартовых точек и рулёжных дорожек; ASR дисплея лишь
включает их видимость группами.

Принцип слияния источников (ТЗ 1.2, решение владельца 05.12.2026):
  - АИП (stands.json v1, курируется владельцем) = правила: разрешено/запрещено,
    терминал, гейт/удалённая, груз, закрытия;
  - ese (игровой мир сборки) = геометрия и рабочие метки стоянок;
  - пересечение = целевая выборка рекомендаций v1.

Использование:
  python tools/parse_ese_freetext.py --ese <path.to.UUWV.ese> \
      --icao UUWW --v1 stands.json --out draft-UUWW.json
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import defaultdict

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ESE_PATH_DEFAULT = r"C:\Users\achay\OneDrive\Documents\EuroScope\UUWV\sct\UUWV.ese"
CLUSTER_LINK_M = 1500  # точки ближе этого расстояния — один кластер (терминальная зона)

# lat:lon:ICAO:метка — только 4 поля, координаты в формате N055.36.08.614
LINE_RE = re.compile(
    r"^([NS]\d{2,3}\.\d{2}\.\d{2}\.\d{3}):([EW]\d{2,3}\.\d{2}\.\d{2}\.\d{3}):"
    r"([A-Z]{4}):(.+?)\s*$"
)
STARTUP_RE = re.compile(r"^\(\d+[A-Z]?\)$")
TAXIWAY_RE = re.compile(r"^(?:[WMZX]|[ABCM]\d{1,2})$")
STAND_RE = re.compile(r"^\d{1,3}[A-Z]?$")
SUBSTAND_RE = re.compile(r"^(\d{1,3})[A-Z]$")  # 12A -> родитель 12


def dms_to_decimal(coord: str) -> float:
    """N055.36.08.614 -> 55 + 36/60 + 8.614/3600 (знак по полушарию)."""
    hemi = coord[0]
    deg, minute, sec, sec_frac = coord[1:].split(".")
    seconds = int(sec) + int(sec_frac) / 1000
    value = int(deg) + int(minute) / 60 + seconds / 3600
    return value if hemi in ("N", "E") else -value


def classify(label: str, icao: str) -> str:
    if label == icao:
        return "airport"
    if STARTUP_RE.fullmatch(label):
        return "startup"
    if TAXIWAY_RE.fullmatch(label):
        return "taxiway"
    if STAND_RE.fullmatch(label):
        return "stand"
    return "unknown"


def distance_m(a: tuple[float, float], b: tuple[float, float]) -> float:
    """Грубая евклидова дистанция в метрах (широта/долгота Московской широты)."""
    dlat = (a[0] - b[0]) * 111_320
    dlon = (a[1] - b[1]) * 111_320 * 0.566  # cos(55.6°)
    return (dlat * dlat + dlon * dlon) ** 0.5


def assign_clusters(recs: list[dict]) -> None:
    """Связные компоненты по порогу CLUSTER_LINK_M: rec['cluster'] = номер."""
    parent = list(range(len(recs)))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i in range(len(recs)):
        for j in range(i + 1, len(recs)):
            if distance_m((recs[i]["lat"], recs[i]["lon"]), (recs[j]["lat"], recs[j]["lon"])) < CLUSTER_LINK_M:
                parent[find(i)] = find(j)
    roots = {}
    for i in range(len(recs)):
        root = find(i)
        roots.setdefault(root, len(roots) + 1)
        recs[i]["cluster"] = roots[root]


def collect_v1_stands(v1: dict, icao: str) -> set[str]:
    """Все номера стоянок из stands.json v1 (списки gate/remote/cargo/closed/типы ВС)."""
    stands: set[str] = set()
    terminals = v1.get("airports", {}).get(icao, {}).get("terminals", {})
    for terminal in terminals.values():
        for key, value in terminal.items():
            if isinstance(value, list):
                stands.update(x for x in value if isinstance(x, str))
            elif isinstance(value, dict):  # passenger.gate.{international, domestic}
                for sub in value.values():
                    if isinstance(sub, list):
                        stands.update(x for x in sub if isinstance(x, str))
    return stands


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ese", default=ESE_PATH_DEFAULT)
    parser.add_argument("--icao", default="UUWW")
    parser.add_argument("--v1", help="stands.json v0.1 для отчёта пересечения")
    parser.add_argument("--out", required=True, help="путь чернового JSON")
    args = parser.parse_args()

    section = None
    records: list[dict] = []
    with open(args.ese, encoding="cp1251", errors="replace") as fh:
        for raw in fh:
            line = raw.strip()
            if line.startswith("["):
                section = line.upper()
                continue
            if section == "[FREETEXT]":
                m = LINE_RE.match(line)
                if m and m.group(3) == args.icao:
                    label = m.group(4).strip()
                    records.append(
                        {
                            "label": label,
                            "kind": classify(label, args.icao),
                            "lat": dms_to_decimal(m.group(1)),
                            "lon": dms_to_decimal(m.group(2)),
                        }
                    )

    by_kind: dict[str, list] = defaultdict(list)
    for rec in records:
        by_kind[rec["kind"]].append(rec)

    # группы меток и географические кластеры (терминальные зоны)
    groups: dict[str, list] = defaultdict(list)
    for rec in by_kind["stand"]:
        groups[rec["label"]].append(rec)
    assign_clusters(by_kind["stand"])
    cluster_stats: dict[int, list] = defaultdict(list)
    for rec in by_kind["stand"]:
        cluster_stats[rec["cluster"]].append(rec)

    draft = {
        "source": args.ese,
        "generated": "tools/parse_ese_freetext.py",
        "icao": args.icao,
        "stands": by_kind["stand"],
        "startups": by_kind["startup"],
        "taxiways": by_kind["taxiway"],
        "unknown": by_kind["unknown"],
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(draft, fh, ensure_ascii=False, indent=1)

    # --- отчёт ---
    v1 = None
    if args.v1:
        with open(args.v1, encoding="utf-8") as fh:
            v1 = json.load(fh)
    v1_stands = collect_v1_stands(v1, args.icao) if v1 else set()
    ese_labels = set(groups)

    print(f"# Сводка {args.icao} (ese: {args.ese})\n")
    print(f"записей всего: {len(records)}")
    for kind in ("stand", "startup", "taxiway", "airport", "unknown"):
        n = len(by_kind.get(kind, []))
        uniq = len({r["label"] for r in by_kind.get(kind, [])})
        print(f"  {kind}: {n} записей / {uniq} уникальных меток")
    unknown_labels = sorted({r["label"] for r in by_kind.get("unknown", [])})
    if unknown_labels:
        print(f"  unknown-метки: {unknown_labels}")

    print("\n## Географические кластеры (терминальные зоны)")
    for cid in sorted(cluster_stats):
        recs = cluster_stats[cid]
        lats = [r["lat"] for r in recs]
        lons = [r["lon"] for r in recs]
        labels = sorted({r["label"] for r in recs}, key=lambda x: (len(x), x))
        print(f"  кластер {cid}: {len(recs)} записей / {len(labels)} меток, "
              f"бокс {min(lats):.4f}-{max(lats):.4f} N, {min(lons):.4f}-{max(lons):.4f} E")
        print(f"    метки: {' '.join(labels)}")

    # дубли меток ВНУТРИ кластера — подозрительные; между кластерами — норма
    cross = [l for l, rs in groups.items() if len({r["cluster"] for r in rs}) > 1]
    inner = [l for l, rs in groups.items() if len(rs) > 1 and len({r["cluster"] for r in rs}) == 1]
    print(f"\n## Метки в нескольких кластерах (нумерация повторяется по терминалам): {len(cross)}")
    print(f"    {' '.join(sorted(cross, key=lambda x: (len(x), x)))}")
    print(f"## Метки с >1 точки ВНУТРИ одного кластера (требуют сверки): {len(inner)}")
    for label in sorted(inner, key=lambda x: (len(x), x)):
        coords = " | ".join(f"{r['lat']:.5f},{r['lon']:.5f}" for r in groups[label])
        print(f"    {label}: {coords}")

    if v1:
        both = ese_labels & v1_stands
        only_ese = sorted(ese_labels - v1_stands, key=lambda x: (len(x), x))
        only_v1 = sorted(v1_stands - ese_labels, key=lambda x: (len(x), x))
        mappable = {
            v: SUBSTAND_RE.match(v).group(1)
            for v in only_v1
            if SUBSTAND_RE.match(v) and SUBSTAND_RE.match(v).group(1) in ese_labels
        }
        unmapped = [v for v in only_v1 if v not in mappable]
        print("\n## Пересечение АИП (v1, union терминалов) × игра (ese)")
        print(f"  A | в обоих (целевая выборка v1): {len(both)}")
        print(f"  B | только в ese (нет АИП-верификации): {len(only_ese)} -> {only_ese}")
        print(f"  C | только в v1 (нет игровой геометрии): {len(only_v1)} -> {only_v1}")
        print(f"    авто-маппинг суб-стоянок на родителя: {len(mappable)} -> {mappable}")
        print(f"    без маппинга (вручную): {unmapped}")
        print("  (точный per-terminal матч — после назначения кластеров терминалам)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
