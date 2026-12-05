#!/usr/bin/env python3
"""Сборка stands.json v2: пересечение АИП (v1) x игра (ese draft) + АИП-слой.

Принцип ТЗ 1.2: АИП = правила (разрешено/запрещено, терминал, перрон, классы,
закрытия), ese = геометрия и рабочие метки, пересечение = выборка v1.
Слои входа:
  - draft (tools/parse_ese_freetext.py) — игровая геометрия;
  - stands.json v1 — АИП-правила v0.1 (списки gate/remote/cargo/типы ВС);
  - aip-UUWW.json — реальная структура перронов/терминалов (владелец):
    боксы перронов, доступ (RSD), переопределения стоянок (координаты/классы АИП).
Суб-стоянки (67A) — позиции разных типов ВС в рамках одного места: занятость
на место, дескриптор рекомендации — по типу ВС.

Вход:  --draft --v1 --aip --out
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
    # remote на разных уровнях: passenger.remote (terminal1) или в корне (terminal3)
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


def in_box(lat: float, lon: float, box: list) -> bool:
    lat_min, lat_max, lon_min, lon_max = box
    return lat_min <= lat <= lat_max and lon_min <= lon <= lon_max


def apron_of(lat: float, lon: float, aprons: list[dict]):
    for a in aprons:
        if in_box(lat, lon, a["box"]):
            return a["id"], None
        for extra in a.get("extra_boxes", []):
            if in_box(lat, lon, extra["box"]):
                return a["id"], extra["terminal"]
    return None, None


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--draft", required=True, help="выход parse_ese_freetext.py")
    ap.add_argument("--v1", required=True)
    ap.add_argument("--aip", required=True, help="data/aip-UUWW.json (структура перронов)")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    draft = json.load(open(args.draft, encoding="utf-8"))
    v1 = json.load(open(args.v1, encoding="utf-8"))
    aip = json.load(open(args.aip, encoding="utf-8"))
    icao = aip["icao"]
    aprons = {a["id"]: a for a in aip["aprons"]}

    sections: dict[str, tuple[dict, dict]] = {}
    for aid, a in aprons.items():
        sec = a.get("v1_section")
        sections[aid] = load_v1_section(v1, icao, sec) if sec else ({}, {})

    grouped: dict[tuple[str, str], list] = defaultdict(list)
    unassigned: list[dict] = []
    for rec in draft["stands"]:
        aid, terminal_hint = apron_of(rec["lat"], rec["lon"], aip["aprons"])
        if aid is None:
            unassigned.append(rec)
        else:
            area = terminal_hint or aid  # подзона перрона (D) или сам перрон
            grouped[(area, rec["label"])].append(rec)

    places: list[dict] = []
    stats = defaultdict(int)
    within_area_dups: list[str] = []

    for (area, label), recs in sorted(grouped.items()):
        if len(recs) > 1:
            within_area_dups.append(f"{area}/{label} x{len(recs)}")
        lat = sum(r["lat"] for r in recs) / len(recs)
        lon = sum(r["lon"] for r in recs) / len(recs)
        aid = next(
            (a_id for a_id, a in aprons.items()
             if area == a_id or any(e["terminal"] == area for e in a.get("extra_boxes", []))),
            None,
        )
        a = aprons[aid]
        terminal_hint = area if area != aid else None
        v1_nums, v1_types = sections[aid]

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
            variants.append({"designator": label, "types": [], "aip_verified": False})
            stats["game_only"] += 1
        stats["places"] += 1

        kinds = {v.get("kind") for v in variants if v.get("kind")}
        kind = ("cargo" if "cargo" in kinds else "gate" if "gate" in kinds
                else "remote" if "remote" in kinds else None)
        place = {
            "id": f"{area}/{label}",
            "label": label,
            "apron": aid,
            "apron_name": a["name"],
            "terminal": terminal_hint,
            "access": a.get("access"),
            "lat": round(lat, 6),
            "lon": round(lon, 6),
            "kind": kind,
            "variants": variants,
        }
        # АИП-переопределения (координаты/классы таблицы АИП сильнее ese)
        ov = aip.get("stand_overrides", {}).get(place["id"])
        if ov:
            place["lat"] = ov["lat"]
            place["lon"] = ov["lon"]
            place["max_code"] = ov.get("max_code")
            place["classes"] = ov.get("classes")
            for v in place["variants"]:
                v["aip_verified"] = True
                v["aip_source"] = "AIP override"
            stats["overrides"] += 1
        places.append(place)

    used_v1: set[str] = set()
    for p in places:
        for v in p["variants"]:
            used_v1.add(f"{p['apron']}:{v['designator']}")
    aip_only = []
    for aid, (v1_nums, _) in sections.items():
        for des in v1_nums:
            key = f"{aid}:{des}"
            if key not in used_v1:
                aip_only.append(key)
    aip_only.sort()

    out = {
        "meta": {
            "version": "2.0-draft2",
            "generated": str(date.today()),
            "sources": {
                "aip_rules": args.v1,
                "geometry": "UUWV.ese [FREETEXT] (VATSIM Moscow FIR build)",
                "aprons": args.aip,
                "principle": "ТЗ 1.2: АИП = правила, ese = геометрия, пересечение = выборка v1",
            },
        },
        "airports": {
            icao: {
                "name": v1["airports"][icao]["name"],
                "aprons": [
                    {
                        "id": aid,
                        "name": a["name"],
                        "terminals": a.get("terminals", []),
                        "access": a.get("access"),
                        "v1_section": a.get("v1_section"),
                        "note": a.get("note"),
                    }
                    for aid, a in aprons.items()
                ],
                "access_rules": aip.get("access_rules", {}),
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
        1 for p in places for v in p["variants"] if v["aip_verified"]
    )
    per_apron = defaultdict(lambda: [0, 0])
    for p in places:
        per_apron[p["apron"]][0] += 1
        if any(v["aip_verified"] for v in p["variants"]):
            per_apron[p["apron"]][1] += 1

    print(f"# stands v2 {icao} (draft2): {stats['places']} мест\n")
    print(f"  вариантов-дескрипторов с АИП: {verified}")
    print(f"  АИП-переопределений (таблица АИП): {stats.get('overrides', 0)}")
    for aid, (total, ok) in sorted(per_apron.items()):
        print(f"  {aid}: {total} мест / {ok} в пересечении")
    print(f"  игровых мест без АИП: {stats['game_only']} -> "
          f"{[p['id'] for p in places if all(not v['aip_verified'] for v in p['variants'])]}")
    print(f"  АИП без геометрии: {len(aip_only)} -> {aip_only}")
    print(f"  geometry вне перронов: {len(unassigned)} -> {[r['label'] for r in unassigned]}")
    if within_area_dups:
        print(f"  !!! дубли метки внутри зоны: {within_area_dups}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
