// Логика рекомендаций — ТЗ §6: прибытия, матчинг типов, занятость, кандидаты.
import type {
  AirportData,
  Pilot,
  Place,
  TypeReference,
  Variant,
} from '../types';
import { distM, distNm, standRadiusM, STARTUP_RADIUS_M } from './geo';
import typeRef from '../../../data/type-reference.json';

const tr = typeRef as unknown as TypeReference;
const CODE_ORDER = ['A', 'B', 'C', 'D', 'E', 'F'];

export interface ResolvedType {
  short: string;
  // тип из списков стоянок, если совпал точно/через алиас
  specType: string | null;
  via: 'exact' | 'alias' | 'code' | 'rotor' | 'manual' | 'unknown';
  code: string | null;
}

// Слой 1: точное; 2: алиас; 3: код ИКАО по размаху; 4: rotor/manual (ручной выбор).
export function resolveAircraft(short: string | undefined, specTypes: Set<string>): ResolvedType {
  if (!short) return { short: '', specType: null, via: 'unknown', code: null };
  if (specTypes.has(short)) return { short, specType: short, via: 'exact', code: tr.wing_code[short] ?? null };
  const alias = tr.aliases[short];
  if (alias && specTypes.has(alias)) {
    return { short, specType: alias, via: 'alias', code: tr.wing_code[alias] ?? tr.wing_code[short] ?? null };
  }
  if (tr.rotorcraft.includes(short)) return { short, specType: null, via: 'rotor', code: null };
  const code = tr.wing_code[short] ?? null;
  if (code) return { short, specType: null, via: 'code', code };
  return { short, specType: null, via: 'manual', code: null };
}

export function variantMaxCode(v: Variant): string | null {
  let best: string | null = null;
  for (const t of v.types) {
    const c = tr.wing_code[t];
    if (c && (best === null || CODE_ORDER.indexOf(c) > CODE_ORDER.indexOf(best))) best = c;
  }
  return best;
}

function codeAccepts(variantMax: string | null, pilotCode: string): boolean {
  if (!variantMax) return false;
  return CODE_ORDER.indexOf(variantMax) >= CODE_ORDER.indexOf(pilotCode);
}

// --- занятость ---

export interface Occupancy {
  occupied: Map<string, { pilot: Pilot; designator: string }>; // placeId -> борт + дескриптор места
  atStartup: Pilot[];
  unclassified: Pilot[];
}

// Борт в радиусе стоянки занимает её (решение владельца 05.12.2026: без порога GS),
// ЕСЛИ он не на точке запуска (выталкивание: на стартовой точке стоянка уже свободна).
export function classifyOccupancy(
  pilots: Pilot[],
  airport: AirportData,
  arp: [number, number],
  radiusNm: number,
): Occupancy {
  const occupied = new Map<string, { pilot: Pilot; designator: string }>();
  const atStartup: Pilot[] = [];
  const unclassified: Pilot[] = [];
  for (const p of pilots) {
    if (distNm(arp[0], arp[1], p.latitude, p.longitude) > radiusNm) continue;
    let bestPlace: { id: string; d: number; des: string } | null = null;
    for (const place of airport.places) {
      if (place.lat == null || place.lon == null || place.closed) continue;
      // матч по вариантам: у суб-стоянок свои координаты (точнее родителя)
      for (const v of place.variants) {
        const vlat = v.lat ?? place.lat;
        const vlon = v.lon ?? place.lon;
        const d = distM(p.latitude, p.longitude, vlat, vlon);
        if (d <= standRadiusM(place.kind) && (!bestPlace || d < bestPlace.d)) {
          bestPlace = { id: place.id, d, des: v.designator };
        }
      }
    }
    let startupD = Infinity;
    for (const s of airport.startups) {
      const d = distM(p.latitude, p.longitude, s.lat, s.lon);
      if (d <= STARTUP_RADIUS_M && d < startupD) startupD = d;
    }
    if (startupD <= STARTUP_RADIUS_M && (!bestPlace || startupD <= bestPlace.d)) {
      atStartup.push(p);
      continue;
    }
    if (bestPlace) {
      occupied.set(bestPlace.id, { pilot: p, designator: bestPlace.des });
    } else {
      unclassified.push(p);
    }
  }
  return { occupied, atStartup, unclassified };
}

// --- НОТАМ (ручные закрытия, метки применяются ко всем перронам) ---

export function notamCloses(variant: Variant, place: Place, tokens: Set<string>): boolean {
  if (tokens.has(place.label) || tokens.has(place.id)) return true;
  return tokens.has(variant.designator);
}

// --- правила операций (data/ops-rules-UUWW.json) ---

export interface OpsRules {
  gate_scope?: { dom_prefix?: string };
  operator_kind?: Record<string, string>;
  operator_apron?: Record<string, string>;
  charter?: { remarks_keywords?: string[]; operators?: string[] };
  cargo?: { operators?: string[]; types?: string[] };
  regular_operators?: string[];
}

export function operatorPrefix(callsign: string): string {
  const m = callsign.match(/^[A-Z]{1,3}/);
  return m ? m[0] : callsign;
}

export function detectCharter(pilot: Pilot, ops: OpsRules): { charter: boolean; via: string | null } {
  const op = operatorPrefix(pilot.callsign);
  if (ops.charter?.operators?.includes(op)) {
    return { charter: true, via: `эксплуатант ${op}` };
  }
  const rem = (pilot.flight_plan?.remarks ?? "").toUpperCase();
  for (const kw of ops.charter?.remarks_keywords ?? []) {
    if (rem.includes(kw.toUpperCase())) return { charter: true, via: `remarks: ${kw}` };
  }
  return { charter: false, via: null };
}

// --- рекомендации ---

export interface Recommendation {
  place: Place;
  variant: Variant;
  distanceNm: number;
  reason: string;
  apronPriority: number;
}

const KIND_RANK: Record<string, number> = { gate: 0, remote: 1, cargo: 2 };

function seasonOpen(seasonal: string | undefined): boolean {
  if (!seasonal) return true;
  // формат: "только 15 APR - 15 OCT"
  const m = seasonal.match(/(\d{1,2})\s*([A-Z]{3})\s*-\s*(\d{1,2})\s*([A-Z]{3})/i);
  if (!m) return true;
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const from = months.indexOf(m[2].toUpperCase());
  const to = months.indexOf(m[4].toUpperCase());
  if (from < 0 || to < 0) return true;
  const now = new Date().getUTCMonth();
  return from <= now && now <= to;
}

export function recommendFor(
  pilot: Pilot,
  airport: AirportData,
  specTypes: Set<string>,
  occupied: Map<string, { pilot: Pilot; designator: string }>,
  notamTokens: Set<string>,
  ops: OpsRules,
  assignments: Record<string, { placeId: string; designator: string; ts: number }>,
): { recs: Recommendation[]; resolved: ResolvedType; debug: { raw: number; unique: number; fallback?: boolean } } {
  const resolved = resolveAircraft(pilot.flight_plan?.aircraft_short, specTypes);
  const isRsd = pilot.callsign.startsWith('RSD');
  const isRff = pilot.callsign.startsWith('RFF');
  const { charter, via: charterVia } = detectCharter(pilot, ops);
  const opPrefix = operatorPrefix(pilot.callsign);
  const forcedKind = ops.operator_kind?.[opPrefix] ?? null;
  const forcedApron = ops.operator_apron?.[opPrefix] ?? null;
  const dep = (pilot.flight_plan?.departure ?? '').toUpperCase();
  const domPrefix = ops.gate_scope?.dom_prefix ?? 'U';
  const isDomestic = dep.startsWith(domPrefix);
  // занятые назначения исчезают из списка доступных (требуемое поведение, владелец 05.12.2026)
  const assignedPlaceIds = new Set(Object.values(assignments).map((a) => a.placeId));
  const recs: Recommendation[] = [];
  for (const place of airport.places) {
    if (place.closed) continue;
    // занятая (реально стоящим бортом) и назначенная стоянки исчезают из доступных
    if (occupied.has(place.id) || assignedPlaceIds.has(place.id)) continue;
    // доступ по перрону (владелец 06.12.2026): Внуково-2 и СЛО — только RSD,
    // Внуково-5 — только RFF; все остальные перроны — без ограничения доступа
    if (place.access === 'RSD' && !isRsd) continue;
    if (place.access === 'RFF' && !isRff) continue;
    if (place.lat == null || place.lon == null) continue;
    const d = distNm(pilot.latitude, pilot.longitude, place.lat, place.lon);
    for (const v of place.variants) {
      if (v.closed || v.closed_notam) continue;
      if (notamCloses(v, place, notamTokens)) continue;
      if (!seasonOpen(v.seasonal)) continue;
      // правила операций: у гейтов только регулярные; эксплуатант с фиксированным видом
      // стоянки (PBD → перрон); гейты делятся на местные/международные по departure
      const kind = v.kind ?? place.kind ?? null;
      if (v.kind === 'gate' || (!v.kind && place.kind === 'gate')) {
        if (charter) continue;
        if (forcedKind && forcedKind !== 'gate') continue;
        if (v.scope && dep) {
          if (v.scope === 'dom' && !isDomestic) continue;
          if (v.scope === 'intl' && isDomestic) continue;
        }
      } else {
        if (charter && charterVia) {
          // чартеры идут на перрон/удалённые — гейты уже отфильтрованы выше
        }
        if (forcedKind && kind && kind !== forcedKind) continue;
      }
      // сепарация cargo (владелец 05.12.2026) — на местах БЕЗ строки АИП;
      // где АИП-строка есть, она правит: pax-типы на 32A/33-37A разрешены строкой
      // АИП (06.12: «перечень доступных стоянок В737-800» включает 32A, 33-37A),
      // cargo-типы получают свои удалённые (An-124: 32, 38A, 38C, 63)
      // грузовой рейс — по эксплуатанту ИЛИ по всегда-грузовому типу (06.12):
      // тип открывает cargo-места (RFF/RSD Ил-76), но операторная изоляция
      // «только cargo-стоянки» остаётся у грузовых эксплуатантов
      const isCargo = kind === 'cargo' || v.ops === 'cargo';
      const isCargoFlightOp = (ops.cargo?.operators ?? []).includes(opPrefix);
      const cargoTypes = ops.cargo?.types ?? [];
      const isCargoFlight =
        isCargoFlightOp ||
        cargoTypes.includes(resolved.specType ?? '') ||
        cargoTypes.includes(resolved.short);
      const typed = v.types.length > 0;
      if (!typed) {
        if (isCargo && !isCargoFlight) continue;
        if (isCargoFlightOp && !isCargo) continue;
      }
      // приоритет перрона (владелец 06.12.2026): RSD — Внуково-2/СЛО первыми,
      // RFF — Внуково-5 первым (операторный перрон — приоритет, не эксклюзив:
      // RFF/RSD могут вставать на Внуково-1/Внуково-3 по типу и размеру);
      // классы A/B и бизнес-авиация — Внуково-3 первым делом; Внуково-1 —
      // для регулярных перевозок
      const isRegular = (ops.regular_operators ?? []).includes(opPrefix);
      let apronPriority = 0; // 0 — без приоритета (после приоритетных)
      if (isRsd) {
        apronPriority = place.apron === 'VNKOVO2' || place.apron === 'SLO' ? -1 : 1;
      } else if (isRff) {
        apronPriority = place.apron === 'VNKOVO5' ? -1 : 1;
      } else if (forcedApron) {
        apronPriority = place.apron === forcedApron ? -1 : 1;
      } else if (isRegular) {
        // регулярный эксплуатант выше класс-правила A/B (владелец 06.12: RLU188
        // CRJ2 — класс B, но Руслайн регулярная пассажирская -> Внуково-1 первым)
        apronPriority = place.apron === 'VNKOVO1' ? -1 : 1;
      } else if (resolved.code === 'A' || resolved.code === 'B') {
        apronPriority = place.apron === 'VNKOVO3' ? -1 : 1;
      } else {
        apronPriority = place.apron === 'VNKOVO3' ? -1 : 1;
      }
      let reason = '';
      if (resolved.via === 'exact' || resolved.via === 'alias') {
        if (v.types.length) {
          if (!v.types.includes(resolved.specType!)) continue;
        } else {
          // пустые списки типов: на спецперронах (Внуково-2/СЛО/Внуково-5) спеков
          // нет по АИП — «RSD сами решают» (владелец 05.12), показываем без класс-гейта;
          // на обычных перронах без спека класс места решает
          const vmax = variantMaxCode(v) ?? place.max_code ?? null;
          if (vmax && resolved.code && !codeAccepts(vmax, resolved.code)) continue;
          if (!vmax && !place.access) continue;
        }
        reason = resolved.via === 'alias' ? `алиас ${resolved.short} → ${resolved.specType}` : '';
      } else if (resolved.via === 'code') {
        const vmax = variantMaxCode(v) ?? place.max_code ?? null;
        if (vmax && !codeAccepts(vmax, resolved.code!)) continue;
        if (!vmax && !place.access) continue; // без спека — только спецперроны (RSD/RFF сами решают)
        reason = `по классу ${resolved.code} (тип вне спеков)`;
      } else {
        continue; // rotor/manual — ручной выбор
      }
      if (charter && charterVia) reason = reason ? `${reason}; чартер (${charterVia})` : `чартер (${charterVia})`;
      recs.push({
        place,
        variant: v,
        distanceNm: d,
        reason,
        apronPriority,
      });
    }
  }
  recs.sort((a, b) => {
    if (a.apronPriority !== b.apronPriority) return a.apronPriority - b.apronPriority;
    const ka = KIND_RANK[a.place.kind ?? ''] ?? 3;
    const kb = KIND_RANK[b.place.kind ?? ''] ?? 3;
    if (ka !== kb) return ka - kb;
    return a.distanceNm - b.distanceNm;
  });
  // дедупликация по месту: лучший вариант (первый после сортировки)
  const seen = new Set<string>();
  const unique = recs.filter((r) => {
    // дедуп по месту И варианту: 38A и 38C — разные позиции одного места,
    // обе должны попадать в список (владелец 06.12)
    const key = `${r.place.id}/${r.variant.designator}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // фулпруф: пусто после всех фильтров — весь свободный пул вне типовых ограничений;
  // без среза топ-N: приоритетные места спецперронов съедали бюджет и прятали
  // остальные перроны (RSD088: В2 9 + СЛО 4 = 13 >= 12 — В1/В3 не видны;
  // владелец 06.12) — список сортированный, сужение через фильтр перрона
  let finalRecs = unique;
  if (finalRecs.length === 0) {
    finalRecs = fallbackRecs(pilot, airport, occupied, assignedPlaceIds, notamTokens);
  }
  return {
    recs: finalRecs,
    resolved,
    debug: { raw: recs.length, unique: unique.length, fallback: finalRecs.length > 0 && unique.length === 0 },
  };
}

// --- глобальный тип (wake): из суффикса флейтплана /L /M /H /J, иначе из кода ИКАО ---

export type WakeCat = 'L' | 'M' | 'H' | 'J';

export function wakeCategory(p: Pilot): WakeCat {
  const acft = (p.flight_plan?.aircraft ?? '').toUpperCase();
  const m = acft.match(/\/([LMHJ])\s*$/);
  if (m) return m[1] as WakeCat;
  const short = p.flight_plan?.aircraft_short ?? '';
  const code = tr.wing_code[short];
  if (code === 'A' || code === 'B') return 'L';
  if (code === 'F') return 'J';
  if (code === 'D' || code === 'E') return 'H';
  return 'M';
}

// --- фулпруф: если после всех фильтров пусто — весь свободный пул (вне типовых ограничений) ---

function fallbackRecs(
  pilot: Pilot,
  airport: AirportData,
  occupied: Map<string, { pilot: Pilot; designator: string }>,
  assignedPlaceIds: Set<string>,
  notamTokens: Set<string>,
): Recommendation[] {
  const recs: Recommendation[] = [];
  for (const place of airport.places) {
    if (place.closed) continue;
    if (occupied.has(place.id) || assignedPlaceIds.has(place.id)) continue;
    if (place.access === 'RSD' && !pilot.callsign.startsWith('RSD')) continue;
    if (place.lat == null || place.lon == null) continue;
    const d = distNm(pilot.latitude, pilot.longitude, place.lat, place.lon);
    for (const v of place.variants) {
      if (v.closed || v.closed_notam) continue;
      if (notamCloses(v, place, notamTokens)) continue;
      if (!seasonOpen(v.seasonal)) continue;
      recs.push({ place, variant: v, distanceNm: d, reason: 'вне типовых ограничений', apronPriority: 0 });
      break;
    }
  }
  recs.sort((a, b) => {
    const ka = KIND_RANK[a.place.kind ?? ''] ?? 3;
    const kb = KIND_RANK[b.place.kind ?? ''] ?? 3;
    if (ka !== kb) return ka - kb;
    return a.distanceNm - b.distanceNm;
  });
  return recs;
}

export function collectSpecTypes(airport: AirportData): Set<string> {
  const s = new Set<string>();
  for (const p of airport.places) {
    for (const v of p.variants) {
      for (const t of v.types) s.add(t);
    }
  }
  return s;
}
