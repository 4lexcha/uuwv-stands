#!/usr/bin/env python3
"""Сборка stands.json v2: АИП-геометрия где есть, ese где нет; правила из v1.

Приоритет источников (ТЗ 1.2, решение владельца):
  геометрия: таблица АИП > метки ese (игровой мир);
  правила:   АИП (v1-списки + таблица АИП) — разрешено/запрещено.
Перроны (реальная структура, data/aip-UUWW.json):
  Внуково-1  — геометрия АИП (111 дескрипторов, суб-стоянки со сдвигом);
  Внуково-2  — геометрия АИП (2-10; 1,1A без координат), доступ RSD;
  Внуково-3  — геометрия ese, перроны 1-4 по диапазонам АИП;
  СЛО Россия — геометрия ese (АИП-координат нет), доступ RSD;
  Внуково-5  — геометрия и классы АИП (переопределение ese).
Суб-стоянки (67A) — позиции разных типов ВС в рамках одного места: занятость
на место (по любому из дескрипторов), дескриптор рекомендации — по типу ВС.
Датум АИП — PZ-90.11 (~1 м от WGS-84, пренебрежимо для радиусов занятости).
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
DMS_RE = re.compile(r"^(\d{2,3})(\d{2})(\d{2}\.\d+)([NSE])$")
APRON3_RANGES = [("APRON1", 32, 34), ("APRON2", 1, 11), ("APRON3", 12, 31),
                 ("APRON4", 35, 78), ("APRON4", 90, 98)]
# v0.1 парсился из АИП с кириллическими суффиксами (66А, 32В) — нормализуем к латинице
CYR2LAT = str.maketrans({"А": "A", "В": "B", "С": "C", "Е": "E", "М": "M",
                         "Н": "H", "К": "K", "О": "O", "Р": "P", "Т": "T", "Х": "X"})


def norm_des(d: str) -> str:
    return d.translate(CYR2LAT)


def dec_dms(s: str) -> float:
    m = DMS_RE.match(s)
    v = int(m.group(1)) + int(m.group(2)) / 60 + float(m.group(3)) / 3600
    return v if m.group(4) in "NE" else -v


def load_v1_section(v1: dict, icao: str, section: str):
    """Номер v1 -> атрибуты; тип ВС -> [номера]."""
    t = v1["airports"][icao]["terminals"][section]
    numbers: dict[str, dict] = {}

    def put(des: str, **attrs) -> None:
        numbers.setdefault(norm_des(des), {}).update(attrs)

    for des in t.get("passenger", {}).get("gate", {}).get("international", []):
        put(des, kind="gate", scope="intl", ops="pax")
    for des in t.get("passenger", {}).get("gate", {}).get("domestic", []):
        put(des, kind="gate", scope="dom", ops="pax")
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
                types_by_des[norm_des(des)].append(key)
    return numbers, types_by_des


def in_box(lat: float, lon: float, box: list) -> bool:
    lat_min, lat_max, lon_min, lon_max = box
    return lat_min <= lat <= lat_max and lon_min <= lon <= lon_max


def v3_apron(label: str) -> str | None:
    m = re.fullmatch(r"(\d{1,3})", label)
    if not m:
        return None
    n = int(m.group(1))
    for name, lo, hi in APRON3_RANGES:
        if lo <= n <= hi:
            return name
    return None


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--draft", required=True, help="выход parse_ese_freetext.py")
    ap.add_argument("--v1", required=True)
    ap.add_argument("--aip", required=True)
    ap.add_argument("--ops", default="data/ops-rules-UUWW.json")
    ap.add_argument("--notams", default="data/notams-cache.json")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    draft = json.load(open(args.draft, encoding="utf-8"))
    v1 = json.load(open(args.v1, encoding="utf-8"))
    aip = json.load(open(args.aip, encoding="utf-8"))
    icao = aip["icao"]
    aprons = {a["id"]: a for a in aip["aprons"]}
    ops_rules = {}
    try:
        ops_rules = json.load(open(args.ops, encoding="utf-8"))
    except FileNotFoundError:
        print(f"  (ops-файл {args.ops} не найден — правила операций не включены)")
    notam_cache = {}
    try:
        notam_cache = json.load(open(args.notams, encoding="utf-8"))
    except FileNotFoundError:
        print(f"  (notams-файл {args.notams} не найден — НОТАМ-кеш не включён)")

    sections: dict[str, tuple[dict, dict]] = {}
    for aid, a in aprons.items():
        sec = a.get("v1_section")
        sections[aid] = load_v1_section(v1, icao, sec) if sec else ({}, {})

    # --- ese-записи по перронам с геометрией ese (VNKOVO2, VNKOVO3, SLO) ---
    ese_boxes = {
        "VNKOVO2": [55.5930, 55.5960, 37.2820, 37.2930],
        "VNKOVO3": [55.5910, 55.5982, 37.2390, 37.2605],
        "SLO": [55.5995, 55.6030, 37.2620, 37.2660],
        "VNKOVO5": [55.5955, 55.5985, 37.2950, 37.3000],
    }
    ese_grouped: dict[tuple[str, str], list] = defaultdict(list)
    unassigned: list[dict] = []
    for rec in draft["stands"]:
        for aid, box in ese_boxes.items():
            if in_box(rec["lat"], rec["lon"], box):
                ese_grouped[(aid, rec["label"])].append(rec)
                break
        else:
            unassigned.append(rec)

    places: list[dict] = []
    stats = defaultdict(int)

    def mk_place(place: dict) -> None:
        # вариант-уровневый kind (пассажирские позиции на грузовом перроне,
        # АИП: pax-типы на 32B/32C при cargo-перроне 32-35A, WARNING #32)
        for v in place["variants"]:
            vk = aip.get("variant_kind_overrides", {}).get(place["id"], {}).get(v["designator"])
            if vk:
                v["kind"] = vk
                v["kind_source"] = "aip"
                v["ops"] = "pax"  # пассажирская позиция: cargo-исключение не применяется
                stats["variant_kinds"] += 1
        kinds = {v.get("kind") for v in place["variants"] if v.get("kind")}
        place["kind"] = ("cargo" if "cargo" in kinds else "gate" if "gate" in kinds
                         else "remote" if "remote" in kinds else None)
        places.append(place)

    # --- 1. Внуково-1: геометрия из таблицы АИП ---
    v1_stands = {k: (v[0], v[1]) for k, v in aip["v1_stands"].items()}
    parents: dict[str, list[str]] = defaultdict(list)
    for des in v1_stands:
        m = SUBSTAND_RE.match(des)
        parents[m.group(1) if m else des].append(des)
    v1_nums, v1_types = sections["VNKOVO1"]
    cargo_lo, cargo_hi = 32, 35
    for parent in sorted(parents, key=lambda x: (len(x), x)):
        des_set = set(parents[parent])
        # + дескрипторы правил v1 этого места без собственных координат в АИП-таблице
        for des in v1_nums:
            m = SUBSTAND_RE.match(des)
            if (m.group(1) if m else des) == parent:
                des_set.add(des)
        variants = []
        for des in sorted(des_set):
            has_geom = des in v1_stands
            lat, lon = v1_stands.get(des, (v1_stands[parent][0], v1_stands[parent][1]))
            variants.append({
                "designator": des,
                "lat": lat,
                "lon": lon,
                "types": sorted(v1_types.get(des, [])),
                "aip_verified": True,
                "coords_inherited": not has_geom,
                **dict(v1_nums.get(des) or {}),
            })
        num = int(re.fullmatch(r"(\d{1,3})", parent).group(1))
        place = {
            "id": f"VNKOVO1/{parent}",
            "label": parent,
            "apron": "VNKOVO1",
            "apron_name": aprons["VNKOVO1"]["name"],
            "terminal": "CARGO" if cargo_lo <= num <= cargo_hi else None,
            "access": None,
            "geometry_source": "aip",
            "lat": v1_stands[parent][0],
            "lon": v1_stands[parent][1],
            "variants": variants,
        }
        mk_place(place)
        stats["v1_places"] += 1

    # --- 2. Ограничения АИП (WARNING) поверх правил v0.1 для Внуково-1 ---
    restr = aip.get("vnukovo1_restrictions", {})
    prohibited = set(restr.get("prohibited_parking", []))
    seasonal = restr.get("seasonal", {})
    temporary = restr.get("temporary", {})
    for p in places:
        if p["apron"] != "VNKOVO1":
            continue
        for v in p["variants"]:
            if v["designator"] in prohibited and not v.get("closed"):
                v["closed"] = True
                v["closed_source"] = "AIP WARNING #22"
            if v["designator"] in seasonal:
                v["seasonal"] = seasonal[v["designator"]]
            if v["designator"] in temporary:
                v["temporary"] = True
                v["temporary_note"] = temporary[v["designator"]]
        if p["label"] in prohibited:
            p["closed"] = True
            p["closed_source"] = "AIP WARNING #22"

    # --- 3-5. Внуково-3, СЛО, Внуково-5: геометрия ese (+ АИП-переопределения) ---
    for (aid, label), recs in sorted(ese_grouped.items()):
        a = aprons[aid]
        lat = sum(r["lat"] for r in recs) / len(recs)
        lon = sum(r["lon"] for r in recs) / len(recs)
        v1_nums, v1_types = sections[aid]
        variants = []
        if v1_nums:
            for des, attrs in sorted(v1_nums.items()):
                parent = SUBSTAND_RE.match(des)
                if des == label or (parent and parent.group(1) == label):
                    variants.append({
                        "designator": des, "types": sorted(v1_types.get(des, [])),
                        "aip_verified": True, **attrs,
                    })
        if not variants:
            # нет v1-правил: верификация по признаку перрона (Внуково-2 - АИП-перрон,
            # верифицирован; СЛО - ждёт переноса в АИП)
            verified = bool(a.get("verified"))
            variants.append({"designator": label, "types": [], "aip_verified": verified})
            if not verified:
                stats["game_only"] += 1
        place = {
            "id": f"{aid}/{label}", "label": label, "apron": aid,
            "apron_name": a["name"],
            "terminal": a["terminals"][0] if a.get("terminals") else None,
            "apron_number": v3_apron(label) if aid == "VNKOVO3" else None,
            "access": a.get("access"), "geometry_source": "ese",
            "lat": round(lat, 6), "lon": round(lon, 6),
            "variants": variants,
        }
        ov = aip.get("stand_overrides", {}).get(place["id"])
        if ov:
            place["lat"], place["lon"] = ov["lat"], ov["lon"]
            place["max_code"] = ov.get("max_code")
            place["classes"] = ov.get("classes")
            place["geometry_source"] = "aip"
            for v in place["variants"]:
                v["aip_verified"] = True
            stats["overrides"] += 1
        mk_place(place)
        stats[f"{aid}_places"] += 1

    # --- 6. НОТАМ-закрытия из локального кеша (решение владельца 05.12.2026) ---
    notam_applied = []
    for n in (notam_cache.get("airports", {}).get(icao, {}) or {}).get("notams", []):
        for des in n.get("standClosures", []):
            target = next((p for p in places if p["label"] == des), None)
            if target is None:
                # дескриптор-вариант (55A/55C/56A/56B) — закрываем вариант места-родителя
                parent = SUBSTAND_RE.match(des)
                parent_label = parent.group(1) if parent else None
                target = next((p for p in places if p["label"] == parent_label), None)
                if target is not None:
                    for v in target["variants"]:
                        if v["designator"] == des:
                            v["closed_notam"] = True
                            v["closed_notam_source"] = f"NOTAM {n['id']}"
                    notam_applied.append(f"{target['id']}/{des}")
                    continue
                continue
            target["closed_notam"] = True
            target["closed_notam_source"] = f"NOTAM {n['id']}"
            for v in target["variants"]:
                v["closed_notam"] = True
                v["closed_notam_source"] = f"NOTAM {n['id']}"
            notam_applied.append(target["id"])
    stats["notam_closed"] = len(notam_applied)

    # --- отчёт ---
    used_v1_rules: set[str] = set()
    for p in places:
        for v in p["variants"]:
            if v.get("kind") or v.get("types") or v.get("closed") or v.get("closed_notam"):
                used_v1_rules.add(f"{p['apron']}:{v['designator']}")
    aip_only = []
    for aid, (v1_nums, _) in sections.items():
        for des in v1_nums:
            if f"{aid}:{des}" not in used_v1_rules:
                aip_only.append(f"{aid}:{des}")
    aip_only.sort()

    # кросс-чек ese против АИП для Внуково-1
    deltas = []
    for rec in draft["stands"]:
        if in_box(rec["lat"], rec["lon"], [55.5985, 55.6080, 37.2740, 37.2930]):
            ref = v1_stands.get(rec["label"])
            if ref:
                d = (((rec["lat"] - ref[0]) * 111320) ** 2 +
                     ((rec["lon"] - ref[1]) * 111320 * 0.566) ** 2) ** 0.5
                deltas.append(d)
    # восточный куст ese: нумерация обратна АИП (ese 1 = Внуково-2 стоянка 10) — справка
    east_deltas = []
    v2_stands = {int(k): v for k, v in aip["v2_stands"].items()}
    for rec in draft["stands"]:
        if in_box(rec["lat"], rec["lon"], [55.5930, 55.5960, 37.2820, 37.2930]):
            m = re.fullmatch(r"(\d{1,2})", rec["label"])
            if m and 11 - int(m.group(1)) in v2_stands:
                ref = v2_stands[11 - int(m.group(1))]
                d = (((rec["lat"] - ref[0]) * 111320) ** 2 +
                     ((rec["lon"] - ref[1]) * 111320 * 0.566) ** 2) ** 0.5
                east_deltas.append(d)

    out = {
        "meta": {
            "version": "2.1-draft4",
            "generated": str(date.today()),
            "sources": {
                "aip_rules": args.v1,
                "aprons": args.aip,
                "geometry": "АИП-таблицы (Внуково-1/2/5) + UUWV.ese [FREETEXT] (Внуково-3, СЛО)",
                "principle": "ТЗ 1.2: АИП = правила и приоритетная геометрия, ese = игровой мир",
            },
        },
        "airports": {
            icao: {
                "name": v1["airports"][icao]["name"],
                "arp": aip.get("airport", {}).get("arp"),
                "arrival_radius_nm": aip.get("airport", {}).get("arrival_radius_nm"),
                "aprons": [
                    {"id": aid, "name": a["name"], "terminals": a.get("terminals", []),
                     "access": a.get("access"), "v1_section": a.get("v1_section"),
                     "note": a.get("note")}
                    for aid, a in aprons.items()
                ],
                "access_rules": aip.get("access_rules", {}),
                "ops_rules": ops_rules,
                "notam_cache": {
                    "updated": notam_cache.get("updated"),
                    "source": notam_cache.get("source"),
                    "checked": notam_cache.get("airports", {}).get(icao, {}).get("checked"),
                    "closures": notam_applied,
                },
                "places": places,
                "startups": draft["startups"],
                "aip_only_no_geometry": aip_only,
                "unused_ese_geometry": unassigned,
            }
        },
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=1)

    total_verified = sum(1 for p in places
                         if p["geometry_source"] in ("aip",) or
                         any(v["aip_verified"] for v in p["variants"]))
    print(f"# stands v2 {icao} (draft4): {len(places)} мест\n")
    for aid in ("VNKOVO1", "VNKOVO2", "VNKOVO3", "SLO", "VNKOVO5"):
        n = sum(1 for p in places if p["apron"] == aid)
        print(f"  {aid}: {n} мест")
    print(f"  мест вне рекомендаций (нет АИП-верификации): {stats['game_only']} -> "
          f"{[p['id'] for p in places if all(not v['aip_verified'] for v in p['variants'])]}")
    print(f"  Внуково-2 без геометрии (1, 1A): {stats.get('v2_no_geometry', 0)}")
    print(f"  АИП-правил без геометрии: {len(aip_only)} -> {aip_only}")
    print(f"  ese-геометрия вне перронов: {len(unassigned)} -> {sorted({r['label'] for r in unassigned})}")
    if deltas:
        print(f"  кросс-чек Внуково-1 ese↔АИП: {len(deltas)} точек, "
              f"дельта средняя {sum(deltas)/len(deltas):.0f} м, макс {max(deltas):.0f} м")
    if east_deltas:
        print(f"  кросс-чек восточный куст (нумерация обратна: ese N ↔ АИП Внуково-2 11−N): "
              f"{len(east_deltas)} точек, дельта средняя {sum(east_deltas)/len(east_deltas):.0f} м, "
              f"макс {max(east_deltas):.0f} м")
    return 0


if __name__ == "__main__":
    sys.exit(main())
