import sys, json, math, urllib.request
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

d = json.load(open(r"D:\AI-Workspace\personal\games\vatsim\uuwv-stands\data\stands-v2.json", encoding="utf-8"))
ap = d["airports"]["UUWW"]
ops = ap["ops_rules"]
ARP = (ap["arp"][0], ap["arp"][1])
order = ["A", "B", "C", "D", "E", "F"]
wing = json.load(open(r"D:\AI-Workspace\personal\games\vatsim\uuwv-stands\data\type-reference.json", encoding="utf-8"))["wing_code"]

req = urllib.request.Request("https://data.vatsim.net/v3/vatsim-data.json", headers={"User-Agent": "uuwv-stands-check"})
live = json.load(urllib.request.urlopen(req, timeout=30))

def dist_nm(a, b):
    return math.sqrt(((b[0]-a[0])*60)**2 + ((b[1]-a[1])*60*math.cos(math.radians(a[0])))**2)
def dist_m(a, b):
    return dist_nm(a, b) * 1852

RADIUS = {"gate": 30, "remote": 70, "cargo": 60}
occ = {}
for p in live["pilots"]:
    lat2, lon2 = float(p["latitude"]), float(p["longitude"])
    if dist_nm(ARP, (lat2, lon2)) > 15: continue
    best = None
    for pl in ap["places"]:
        if pl.get("closed") or pl.get("closed_notam") or pl["lat"] is None: continue
        for v in pl["variants"]:
            vlat = v.get("lat") or pl["lat"]; vlon = v.get("lon") or pl["lon"]
            dm = dist_m((lat2, lon2), (vlat, vlon))
            r = RADIUS.get(pl.get("kind"), 50)
            if dm <= r and (best is None or dm < best[0]): best = (dm, pl["id"], v["designator"])
    if best: occ.setdefault(best[1], []).append((best[2], p["callsign"], round(best[0])))

print("Занятые места сейчас (кто стоит):")
for pid in sorted(occ):
    for des, cs, dm in occ[pid]: print("  ", pid, "вариант", des, ":", cs, f"({dm} м)")

KIND_RANK = {"gate": 0, "remote": 1, "cargo": 2}

def simulate(callsign, short, dep, plat, plon):
    prefix = callsign[:3]
    is_rsd = callsign.startswith("RSD")
    forced_apron = ops.get("operator_apron", {}).get(prefix)
    forced_kind = ops.get("operator_kind", {}).get(prefix)
    is_cargo_flight = prefix in ops.get("cargo", {}).get("operators", [])
    is_regular = prefix in ops.get("regular_operators", [])
    is_charter = prefix in ops.get("charter", {}).get("operators", [])
    is_dom = dep.startswith("U")
    recs, skipped = [], {}
    for p in ap["places"]:
        if p.get("closed"): skipped[p["id"]] = "закрыта"; continue
        if p["id"] in occ: skipped[p["id"]] = "занята (стоят)"; continue
        if forced_apron and p["apron"] != forced_apron: skipped[p["id"]] = "чужой перрон (forcedApron)"; continue
        if p.get("access") == "RSD" and not is_rsd: skipped[p["id"]] = "RSD-only"; continue
        if p["lat"] is None: skipped[p["id"]] = "нет геометрии"; continue
        dn = dist_nm((plat, plon), (p["lat"], p["lon"]))
        for v in p["variants"]:
            if v.get("closed") or v.get("closed_notam"): continue
            kind = v.get("kind") or p.get("kind")
            is_gate = v.get("kind") == "gate" or (not v.get("kind") and p.get("kind") == "gate")
            if is_gate:
                if is_charter: skipped[p["id"]] = "чартер — гейты"; continue
                if forced_kind and forced_kind != "gate": skipped[p["id"]] = "forcedKind"; continue
                scope = v.get("scope")
                if scope and dep:
                    if scope == "dom" and not is_dom: skipped[p["id"]] = "scope dom"; continue
                    if scope == "intl" and is_dom: skipped[p["id"]] = "scope intl"; continue
            else:
                if forced_kind and forced_kind != kind: skipped[p["id"]] = "forcedKind"; continue
            is_cargo = kind == "cargo" or v.get("ops") == "cargo"
            if is_cargo and not is_cargo_flight: skipped[p["id"]] = "cargo место не cargo-борту"; continue
            if is_cargo_flight and not is_cargo: skipped[p["id"]] = "cargo борт не cargo-место"; continue
            # слои типов
            tmax = None
            for t in v.get("types", []):
                c = wing.get(t)
                if c and (tmax is None or order.index(c) > order.index(tmax)): tmax = c
            vmax = tmax or p.get("max_code")
            code = wing.get(short)
            if v.get("types"):
                if short not in v["types"]:
                    if not (vmax and code and order.index(vmax) >= order.index(code)):
                        continue
            else:
                if not vmax or not code or order.index(vmax) < order.index(code): continue
            recs.append((p["apron"], kind, v["designator"], dn, vmax))
            break

    recs.sort(key=lambda r: (r[1] != "remote" and (r[1] != "gate") and 1 or (0 if r[1] == "gate" else 1), r[4]))
    recs.sort(key=lambda r: 0 if r[1] == "gate" else (1 if r[1] == "remote" else 2))
    return recs, skipped

import urllib.request as _ur
_req = _ur.Request("https://data.vatsim.net/v3/vatsim-data.json", headers={"User-Agent": "uuwv-stands-check"})
_live = json.load(_ur.urlopen(_req, timeout=30))
_u = next((x for x in _live["pilots"] if x["callsign"] == "UTA456"), None)
if not _u:
    print("UTA456 ушёл из потока — симуляция по последней позиции недоступна"); sys.exit()
uta_rec, uta_skip = simulate("UTA456", "B738", "USRO", float(_u["latitude"]), float(_u["longitude"]))
print(f"\nUTA456 (B738, местный): {len(uta_rec)} рекомендаций")
for r in uta_rec: print("  ", r[0], r[1], r[2], f"{r[3]:.1f} NM", "max", r[4])
print("skipped:", uta_skip)
