#!/usr/bin/env python3
"""Сборка stands.json v2: пересечение АИП (v1) x игра (ese draft).

Принцип ТЗ 1.2: АИП = правила (разрешено/запрещено, терминал, гейт/удалённая,
груз, закрытия), ese = геометрия и рабочие метки, пересечение = выборка v1.
Суб-стоянки АИП (67A) — сдвинутые позиции разных типов ВС в рамках одного
парковочного места (67): занятость считается на место, дескриптор рекомендации
выбирается по типу ВС.

Вход:  draft (tools/parse_ese_freetext.py), stands.json v1, zones-UUWW.json
Выход: data/stands-v2.json + отчёт в stdout
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import defaultdict
from datetime import date

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

SUBSTAND_RE = re.compile(r"^(\d{1,3})[A-Z]$")


def load_v1_section(v1: dict, icao: str, section: str):
    """Номер v1 -> атрибуты; тип ВС -> [номера]."""
    t = v1["airports"][icao]["terminals"][section]
    numbers: dict[str, dict] = {}

    def put(des: str, **attrs) -> None:
        numbers.setdefault(des, {}).update(attrs)

    for des in t.get("passenger", {}).get("gate", {}).get("international", []):
        put(des, kind="gate", scope="intl", ops="pax")
    for des in t.get("passenger", {}).get("gate", {}).get("domestic", []):
        put(des, kind="gate", scope="dom", ops="pax")
    # remote лежит на разных уровнях: passenger.remote (terminal1) или в корне (terminal3)
    for des in t.get("passenger", {}).get("remote", []) or t.get("remote", []):
        put(des, kind="remote", ops="pax")
    for des in t.get("cargo", []):
        put(des, kind="cargo", ops="cargo")
    for des in t.get("closed", []):
        put(des, closed=True)
    for des in t.get("closed_notam", []):
        put(des, closed_notam=True)

    skip = {"name", "passenger", "closed", "closed_notam", "remote", "cargo"}
    types_by_des: dict[str, list[str]] = defaultdict(list)
    for key, val in t.items():
        if isinstance(val, list) and key not in skip:
            for des in val:
                types_by_des[des].append(key)
    return numbers, types_by_des


def zone_of(lat: float, lon: float, zones: list[dict]) -> str | None:
    for z in zones:
        lat_min, lat_max, lon_min, lon_max = z["box"]
        if lat_min <= lat <= lat_max and lon_min <= lon <= lon_max:
            return z["id"]
    return None


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--draft", required=True, help="выход parse_ese_freetext.py")
    ap.add_argument("--v1", required=True)
    ap.add_argument("--zones", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    draft = json.load(open(args.draft, encoding="utf-8"))
    v1 = json.load(open(args.v1, encoding="utf-8"))
    zcfg = json.load(open(args.zones, encoding="utf-8"))
    icao = zcfg["icao"]
    zones = {z["id"]: z for z in zcfg["zones"]}

    # кэш секций v1 по зоне
    sections: dict[str, tuple[dict, dict]] = {}
    for z in zones.values():
        sec = z.get("v1_section")
        sections[z["id"]] = load_v1_section(v1, icao, sec) if sec else ({}, {})

    # группы ese-записей: (зона, метка) -> записи
    grouped: dict[tuple[str, str], list] = defaultdict(list)
    unassigned: list[dict] = []
    for rec in draft["stands"]:
        zid = zone_of(rec["lat"], rec["lon"], zcfg["zones"])
        if zid is None:
            unassigned.append(rec)
        else:
            grouped[(zid, rec["label"])].append(rec)

    places: list[dict] = []
    stats = defaultdict(int)
    within_zone_dups: list[str] = []

    for (zid, label), recs in sorted(grouped.items()):
        if len(recs) > 1:
            # одна метка в одной зоне должна быть одной точкой; иначе на сверку
            within_zone_dups.append(f"{zid}/{label} x{len(recs)}")
        lat = sum(r["lat"] for r in recs) / len(recs)
        lon = sum(r["lon"] for r in recs) / len(recs)
        z = zones[zid]
        v1_nums, v1_types = sections[zid]

        variants: list[dict] = []
        if v1_nums:
            for des, attrs in sorted(v1_nums.items()):
                parent = SUBSTAND_RE.match(des)
                if des == label or (parent and parent.group(1) == label):
                    variants.append(
                        {
                            "designator": des,
                            "types": sorted(v1_types.get(des, [])),
                            "aip_verified": True,
                            **attrs,
                        }
                    )
        if not variants:
            # игровая метка без АИП (B-ведро: СЛО, МЧС) или нет списка правил
            variants.append(
                {"designator": label, "types": [], "aip_verified": False}
            )
            stats["game_only"] += 1
        stats["places"] += 1

        kinds = {v.get("kind") for v in variants if v.get("kind")}
        kind = "cargo" if "cargo" in kinds else "gate" if "gate" in kinds else "remote" if "remote" in kinds else None
        places.append(
            {
                "id": f"{zid}/{label}",
                "label": label,
                "zone": zid,
                "zone_name": z["name"],
                "lat": round(lat, 6),
                "lon": round(lon, 6),
                "kind": kind,
                "variants": variants,
            }
        )

    # АИП-номера без игровой геометрии (C-ведро, кроме смаппенных суб-стоянок)
    mapped_v1: set[str] = set()
    for zid in sections:
        v1_nums, _ = sections[zid]
        for des in v1_nums:
            mapped_v1.add(f"{zid}:{des}")
    used_v1: set[str] = set()
    for p in places:
        zid = p["zone"]
        for v in p["variants"]:
            used_v1.add(f"{zid}:{v['designator']}")
    aip_only = sorted(u for u in mapped_v1 - used_v1)

    out = {
        "meta": {
            "version": "2.0-draft1",
            "generated": str(date.today()),
            "sources": {
                "aip": args.v1,
                "geometry": "UUWV.ese [FREETEXT] (VATSIM Moscow FIR build)",
                "principle": "ТЗ 1.2: АИП = правила, ese = геометрия, пересечение = выборка v1",
            },
        },
        "airports": {
            icao: {
                "name": v1["airports"][icao]["name"],
                "zones": {
                    zid: {"name": z["name"], "v1_section": z.get("v1_section")}
                    for zid, z in zones.items()
                },
                "places": places,
                "startups": draft["startups"],
                "aip_only_no_geometry": aip_only,
                "unassigned_geometry": unassigned,
            }
        },
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=1)

    verified = sum(
        1
        for p in places
        for v in p["variants"]
        if v["aip_verified"] and v["designator"] == p["label"]
    )
    subs = sum(1 for p in places for v in p["variants"] if v["designator"] != p["label"])
    closed = sum(
        1 for p in places for v in p["variants"] if v.get("closed") or v.get("closed_notam")
    )
    print(f"# stands v2 {icao}: {stats['places']} мест, {len(places)} id\n")
    print(f"  мест с АИП-вариантом (пересечение): {verified}")
    print(f"  суб-стоянок (вариантов-дескрипторов): {subs}")
    print(f"  закрытых вариантов (closed/closed_notam): {closed}")
    print(f"  игровых меток без АИП (СЛО, МЧС — флаг): {stats['game_only']}")
    print(f"  АИП-номеров без геометрии (не в рекомендациях): {len(aip_only)} -> {aip_only}")
    print(f"  geometry вне зон: {len(unassigned)} -> {[r['label'] for r in unassigned]}")
    if within_zone_dups:
        print(f"  !!! дубли метки внутри зоны (на сверку): {within_zone_dups}")
    empty_types = [
        f"{p['id']}/{v['designator']}"
        for p in places
        for v in p["variants"]
        if v["aip_verified"] and not v["types"]
    ]
    print(f"  АИП-вариантов без списков типов: {len(empty_types)} -> {empty_types[:20]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
