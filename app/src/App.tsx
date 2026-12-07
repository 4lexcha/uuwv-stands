import { useEffect, useMemo, useState } from 'react';
import standsData from '../../data/stands-v2.json';
import airportsArpData from '../../data/airports-arp.json';
import mockStreamData from '../../data/mock-stream.json';
import notamsCache from '../../data/notams-cache.json';
import type { AirportData, Pilot, StandsData, Variant, VatsimData } from './types';
import { useVatsim } from './lib/vatsim';
import {
  classifyOccupancy,
  collectSpecTypes,
  detectCharter,
  notamCloses,
  recommendFor,
  resolveAircraft,
  wakeCategory,
} from './lib/logic';
import type { WakeCat } from './lib/logic';
import { parseNotamBrief } from './lib/notam';
import { distNm } from './lib/geo';

// Глобальный тип текстом: метки только для Light / Heavy / Jumbo;
// Medium — обычный тип, без метки (решение владельца 05.12.2026)
const WAKE_LABEL: Record<WakeCat, string> = { L: 'light', M: '', H: 'heavy', J: 'jumbo' };

const DATA = standsData as unknown as StandsData;
// КТА (ARP) любого порта мира — справочник OurAirports (public domain), data/airports-arp.json
const AIRPORTS_ARP = (airportsArpData as unknown as { airports: Record<string, [number, number]> }).airports;
const AIRPORT_ICAO = 'UUWW'; // v1 — один порт, контракт под список (ТЗ §5)
const LS_ASSIGN = `standsfinder:assign:${AIRPORT_ICAO}`;
const LS_TEST_ON = `standsfinder:test:on:${AIRPORT_ICAO}`;
const LS_TEST_ICAO = `standsfinder:test:icao:${AIRPORT_ICAO}`;
const LS_NOTAM_AUTO = `standsfinder:notam-auto:${AIRPORT_ICAO}`;
const NOTAM_CACHE: Record<string, { checked: string; brief?: string }> = notamsCache.airports;

interface SavedNotam {
  updated: string;
  designators: string[];
  ids: string[];
  brief?: string;
}

interface Assignment {
  placeId: string;
  designator: string;
  ts: number;
}

const APRON_SHORT: Record<string, string> = {
  VNKOVO1: 'Внуково-1 (Main)',
  VNKOVO3: 'Внуково-3',
  VNKOVO2: 'Внуково-2',
  SLO: 'СЛО Россия',
  VNKOVO5: 'Внуково-5 (МЧС)',
};
const APRON_CODE: Record<string, string> = {
  VNKOVO1: 'В1',
  VNKOVO2: 'В2',
  VNKOVO3: 'В3',
  VNKOVO5: 'В5',
  SLO: 'СЛО',
};

function assignmentLabel({ placeId, designator }: Assignment, airport: AirportData): string {
  const apron = airport.places.find((place) => place.id === placeId)?.apron;
  const code = apron && APRON_CODE[apron];
  return code ? `${code} — ${designator}` : designator;
}

function ls<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function StandTags({ variant }: { variant: Variant }) {
  return (
    <>
      {variant.scope === 'intl' && <span className="tag tag-international">межд.</span>}
      {variant.scope === 'dom' && <span className="tag tag-domestic">местн.</span>}
      {variant.temporary && <span className="tag">врем.</span>}
      {variant.seasonal && <span className="tag">сезон.</span>}
    </>
  );
}

export default function App() {
  const { data, error, fetchedAt, paused, setPaused, loading, refresh } = useVatsim(20000);
  const airport: AirportData = DATA.airports[AIRPORT_ICAO];
  const specTypes = useMemo(() => collectSpecTypes(airport), [airport]);

  // Режим «симуляция прибытия»: поток из data/mock-stream.json вместо живого VATSIM
  const [simMode, setSimMode] = useState(false);
  const effective = simMode ? (mockStreamData as unknown as VatsimData) : data;

  const [selected, setSelected] = useState<string | null>(null);
  const [assignments, setAssignments] = useState<Record<string, Assignment>>(() => ls(LS_ASSIGN, {}));
  const [radiusOnly, setRadiusOnly] = useState(true);
  const [testMode, setTestMode] = useState(() => ls(LS_TEST_ON, false));
  const [testIcao, setTestIcao] = useState(() => ls<string>(LS_TEST_ICAO, 'EGGL'));
  const [apronOverride, setApronOverride] = useState<string | null>(null);
  const [ignoreApronFilter, setIgnoreApronFilter] = useState(false);
  const [notamMode, setNotamMode] = useState(false);
  const [notamPaste, setNotamPaste] = useState('');
  const defaultNotamBrief = NOTAM_CACHE[AIRPORT_ICAO]?.brief ?? '';
  const [notamError, setNotamError] = useState('');
  const [autoNotam, setAutoNotam] = useState(() => ls<SavedNotam | null>(LS_NOTAM_AUTO, null));
  const activeNotamBrief = autoNotam?.brief ?? defaultNotamBrief;
  const savedNotices = useMemo(() => parseNotamBrief(activeNotamBrief), [activeNotamBrief]);
  const [notamClock, setNotamClock] = useState(Date.now);
  const notamStale = savedNotices.some(({ expiresAt }) => expiresAt !== undefined && expiresAt <= notamClock);
  const [activePanel, setActivePanel] = useState<'left' | 'center' | 'right'>('center');

  useEffect(() => {
    const timer = window.setInterval(() => setNotamClock(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => localStorage.setItem(LS_ASSIGN, JSON.stringify(assignments)), [assignments]);
  useEffect(() => localStorage.setItem(LS_TEST_ON, JSON.stringify(testMode)), [testMode]);
  useEffect(() => localStorage.setItem(LS_TEST_ICAO, JSON.stringify(testIcao)), [testIcao]);

  const notamSet = useMemo(
    () => new Set(autoNotam?.designators ?? []),
    [autoNotam],
  );
  const arp = airport.arp ?? [0, 0];
  const radiusNm = airport.arrival_radius_nm ?? 15;

  const occupancy = useMemo(
    () => (effective ? classifyOccupancy(effective.pilots, airport, arp, radiusNm) : null),
    [effective, airport, arp, radiusNm],
  );

  const arrivalIcao = testMode ? testIcao.trim().toUpperCase() : AIRPORT_ICAO;
  // КТА тест-порта — из справочника OurAirports (любой ICAO мира); нет в справочнике — без радиуса
  const radiusCenter: [number, number] | null = testMode
    ? AIRPORTS_ARP[arrivalIcao] ?? null
    : arp;

  const arrivals = useMemo(() => {
    if (!effective) return [];
    const base = effective.pilots.filter((p) => p.flight_plan?.arrival === arrivalIcao);
    if (!radiusCenter) {
      // нет КТА — без фильтра радиуса; первыми стоящие (GS меньше — ближе к делу)
      return base
        .map((pilot) => ({ pilot, dist: NaN }))
        .sort((a, b) => Number(a.pilot.groundspeed) - Number(b.pilot.groundspeed));
    }
    return base
      .map((p) => ({
        pilot: p,
        dist: distNm(radiusCenter[0], radiusCenter[1], p.latitude, p.longitude),
      }))
      .filter((x) => (radiusOnly ? x.dist <= radiusNm : true))
      .sort((a, b) => a.dist - b.dist);
  }, [effective, arrivalIcao, radiusCenter, radiusNm, radiusOnly]);

  const selectedPilot = arrivals.find(({ pilot }) => pilot.callsign === selected)?.pilot ?? null;
  const selectedPlan = selectedPilot?.flight_plan;
  useEffect(() => {
    if (selected !== null && selectedPilot === null) setSelected(null);
  }, [selected, selectedPilot]);

  const recs = useMemo(
    () =>
      selectedPilot && occupancy
        ? recommendFor(
            selectedPilot,
            airport,
            specTypes,
            occupancy.occupied,
            notamSet,
            airport.ops_rules ?? {},
            assignments,
          )
        : null,
    [selectedPilot, airport, specTypes, occupancy, notamSet, assignments],
  );
  const apronFilter = apronOverride ?? recs?.preferredApron ?? 'VNKOVO1';
  const visibleApron = ignoreApronFilter ? 'ALL' : apronFilter;

  // Вылеты: борта с departure нашего порта, стоящие (GS < 15) на валидных стоянках
  const departures = useMemo(() => {
    if (!occupancy) return [];
    return [...occupancy.occupied.values()].filter(
      (o) =>
        o.pilot.flight_plan?.departure === AIRPORT_ICAO &&
        Number(o.pilot.groundspeed ?? 99) < 15,
    );
  }, [occupancy]);

  // Панель «Стоянки»: места перрона со статусами (занятость/назначения/закрытия)
  const standsList = useMemo(() => {
    const places =
      visibleApron === 'ALL'
        ? airport.places
        : airport.places.filter((p) => p.apron === visibleApron);
    return [...places].sort((a, b) => {
      const na = parseInt(a.label, 10);
      const nb = parseInt(b.label, 10);
      if (Number.isNaN(na) || Number.isNaN(nb)) return a.label.localeCompare(b.label);
      return na - nb;
    });
  }, [airport, visibleApron]);

  // Доступные стоянки для выбранного борта (правый список — рабочая область назначения)
  const recRows = recs
    ? recs.recs.filter((r) => visibleApron === 'ALL' || r.place.apron === visibleApron)
    : [];

  const assign = (callsign: string, placeId: string, designator: string) => {
    setAssignments((prev) => ({
      ...prev,
      [callsign]: { placeId, designator, ts: Date.now() },
    }));
  };

  const selectPilot = (pilot: Pilot) => {
    if (selected === pilot.callsign) {
      setApronOverride(apronFilter);
      setSelected(null);
      return;
    }
    setApronOverride(null);
    setIgnoreApronFilter(false);
    setSelected(pilot.callsign);
  };

  const saveNotam = (value: SavedNotam | null) => {
    try {
      if (value) localStorage.setItem(LS_NOTAM_AUTO, JSON.stringify(value));
      else localStorage.removeItem(LS_NOTAM_AUTO);
    } catch {
      setNotamError('Не удалось обновить сохранённый НОТАМ в браузере.');
      return false;
    }
    setAutoNotam(value);
    setNotamError('');
    return true;
  };

  const applyNotam = () => {
    const notices = parseNotamBrief(notamPaste);
    if (!notices.length) {
      setNotamError('В брифинге не найдены номера НОТАМ.');
      return;
    }
    const closures = notices.filter(({ designators }) => designators.length > 0);
    const saved = saveNotam({
      updated: new Date().toISOString(),
      designators: [...new Set(closures.flatMap(({ designators }) => designators))],
      ids: [...new Set(closures.map(({ id }) => id))],
      brief: notamPaste,
    });
    if (saved) {
      setNotamPaste('');
      setNotamMode(false);
    }
  };

  const release = (callsign: string) => {
    setAssignments((prev) => {
      const next = { ...prev };
      delete next[callsign];
      return next;
    });
  };

  const dataAge = fetchedAt ? Math.round((Date.now() - fetchedAt) / 1000) : null;
  const utc = new Date().toISOString().slice(11, 19);

  return (
    <div className="app">
      <header className="header">
        <h1>Stands Finder <span className="dim">UUWV</span></h1>
        <select value={AIRPORT_ICAO} disabled title="v1 — UUWW; добавление порта = файл данных">
          <option>{AIRPORT_ICAO} — {airport.name}</option>
        </select>
        <div className="header-right">
          <label className="test-toggle" title="тестовые прибытия и стоящие борта вместо живого потока VATSIM">
            <input
              type="checkbox"
              checked={simMode}
              onChange={(e) => setSimMode(e.target.checked)}
            />{' '}
            симуляция прибытия
          </label>
          <label className="test-toggle" title="тест: прибытия чужого порта обрабатываются как прибытия в Внуково">
            <input
              type="checkbox"
              checked={testMode}
              onChange={(e) => setTestMode(e.target.checked)}
            />{' '}
            тест-порт
          </label>
          {testMode && (
            <input
              className="icao"
              maxLength={4}
              value={testIcao}
              onChange={(e) => setTestIcao(e.target.value.toUpperCase())}
              title="ICAO любого порта: прибытия фильтруются в радиусе 15 NM от его КТА (справочник OurAirports, 19 тыс. портов). Неизвестный КТА — без радиус-фильтра."
            />
          )}
          <span className="dim">UTC {utc}</span>
          <span className={dataAge != null && dataAge > 40 ? 'warn' : 'dim'}>
            данные: {dataAge != null ? `${dataAge} с назад` : '—'}
          </span>
          <button onClick={refresh} disabled={loading}>{loading ? '…' : '↻'}</button>
          <button onClick={() => setPaused(!paused)}>{paused ? '▶' : '⏸'}</button>
        </div>
      </header>

      {error && <div className="error">Ошибка загрузки потока: {error}</div>}

      <nav className="panel-nav" aria-label="Панели">
        <button type="button" aria-controls="settings-panel" aria-pressed={activePanel === 'left'} onClick={() => setActivePanel('left')}>
          Параметры
        </button>
        <button type="button" aria-controls="arrivals-panel" aria-pressed={activePanel === 'center'} onClick={() => setActivePanel('center')}>
          Прибытия
        </button>
        <button type="button" aria-controls="stands-panel" aria-pressed={activePanel === 'right'} onClick={() => setActivePanel('right')}>
          Стоянки
        </button>
      </nav>

      <main className="main" data-panel={activePanel}>
        <aside className="col left" id="settings-panel">
          <section>
            <h2>НОТАМ-закрытия</h2>
            <p className="hint">
              НОТАМ: загружено {airport.notam_cache?.checked ?? '—'}
              {(airport.notam_cache?.closures?.length ?? 0) > 0 &&
                ` · закрытий в датасете: ${airport.notam_cache!.closures!.length}`}
              {autoNotam &&
                ` · локальное обновление: ${autoNotam.updated.slice(0, 10)} (${autoNotam.designators.length})`}
              {notamStale && <> · <span className="notam-stale" role="status">устаревший</span></>}
            </p>
            <div className="row notam-controls">
              <button
                type="button"
                className="toggle-button"
                aria-pressed={notamMode}
                onClick={() => {
                  if (!notamMode) setNotamPaste(activeNotamBrief);
                  setNotamMode(!notamMode);
                  setNotamError('');
                }}
              >
                режим загрузки НОТАМ
              </button>
            </div>
            {notamMode && (
              <div>
                <textarea
                  className="notam-paste"
                  rows={12}
                  spellCheck={false}
                  aria-label="Брифинг НОТАМ"
                  placeholder="вставь полный брифинг НОТАМ порта"
                  value={notamPaste}
                  onChange={(e) => setNotamPaste(e.target.value)}
                />
                <div className="row">
                  <button onClick={applyNotam}>применить</button>
                  {autoNotam && (
                    <button onClick={() => {
                      if (saveNotam(null)) setNotamPaste(defaultNotamBrief);
                    }}>сбросить локальное</button>
                  )}
                </div>
                {notamError && <p className="warn" role="alert">{notamError}</p>}
              </div>
            )}
          </section>

          <section>
            <h2>Назначения</h2>
            {Object.keys(assignments).length === 0 && <p className="dim">нет</p>}
            <ul className="assign-list" tabIndex={Object.keys(assignments).length ? 0 : undefined}>
              {Object.entries(assignments).map(([cs, a]) => (
                <li key={cs}>
                  <b>{cs}</b> → {assignmentLabel(a, airport)}
                  <button className="mini" onClick={() => release(cs)}>освоб.</button>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h2>Вылеты</h2>
            {departures.length === 0 && <p className="dim">нет</p>}
            <ul className="assign-list" tabIndex={departures.length ? 0 : undefined}>
              {departures.map((d) => (
                <li key={d.pilot.callsign}>
                  <b>{d.pilot.callsign}</b> → {d.designator}{' '}
                  <span className="dim">
                    ({d.pilot.flight_plan?.aircraft_short ?? '?'}, {Math.round(Number(d.pilot.groundspeed))} kt)
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h2>Параметры</h2>
            <label>
              <input
                type="checkbox"
                checked={radiusOnly}
                onChange={(e) => setRadiusOnly(e.target.checked)}
              />{' '}
              только ≤ {radiusNm} NM от КТА
            </label>
            {occupancy && (
              <p className="hint">
                занято мест: {occupancy.occupied.size} · вне разметки: {occupancy.unclassified.length}
              </p>
            )}
          </section>
        </aside>

        <section className="col center" id="arrivals-panel">
          <h2>
            Прибытия {testMode ? `${arrivalIcao} → ${AIRPORT_ICAO} ` : ''}
            ({arrivals.length}
            {radiusOnly && radiusCenter ? `, ≤${radiusNm} NM` : ''}
            {testMode && !radiusCenter ? ', КТА нет в карте — без радиуса' : ''})
          </h2>
          <div className="list-scroll" tabIndex={0} role="region" aria-label="Список прибытий">
            <table className="list arrivals-list">
              <thead>
                <tr>
                  <th>позывной</th>
                  <th>тип</th>
                  <th>метки</th>
                  <th>вылет</th>
                  <th>дист.</th>
                  <th>GS</th>
                  <th>назн.</th>
                </tr>
              </thead>
              <tbody>
                {arrivals.map(({ pilot, dist }) => {
                  const res = resolveAircraft(pilot.flight_plan?.aircraft_short, specTypes);
                  const a = assignments[pilot.callsign];
                  const cat = wakeCategory(pilot);
                  const wake = WAKE_LABEL[cat];
                  const tagTone = res.code === 'A' || res.code === 'B' ? 'light' : 'heavy';
                  const tag =
                    res.via === 'code'
                      ? `класс ${res.code}`
                      : res.via === 'alias'
                        ? 'алиас'
                        : res.via === 'manual'
                          ? 'ручной'
                          : res.via === 'rotor'
                            ? 'верт.'
                            : '';
                  return (
                    <tr
                      key={pilot.callsign}
                      className={selectedPilot?.callsign === pilot.callsign ? 'selected' : ''}
                      onClick={() => selectPilot(pilot)}
                    >
                      <td>
                        <button type="button" className="pilot-select" aria-pressed={selectedPilot?.callsign === pilot.callsign}>
                          {pilot.callsign}
                        </button>
                      </td>
                      <td>{pilot.flight_plan?.aircraft_short || '?'}</td>
                      <td>
                        <div className="arrival-tags">
                          {wake && <span className={`tag tag-${wake}`}>{wake}</span>}
                          {tag && <span className={res.via === 'code' ? `tag tag-${tagTone}` : 'tag'}>{tag}</span>}
                        </div>
                      </td>
                      <td>{pilot.flight_plan?.departure || '—'}</td>
                      <td>{Number.isNaN(dist) ? '—' : dist.toFixed(1)}</td>
                      <td>{Math.round(Number(pilot.groundspeed))}</td>
                      <td>{a ? assignmentLabel(a, airport) : ''}</td>
                    </tr>
                  );
                })}
                {arrivals.length === 0 && (
                  <tr>
                    <td colSpan={7} className="dim">
                      нет прибывающих бортов
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Карточка борта — динамическим окном под списком прибытий (владелец, 05.12.2026) */}
          {selectedPilot && recs && (
            <div className="card" tabIndex={0}>
              <div className="callsign">{selectedPilot.callsign}</div>
              <div>
                тип {selectedPlan?.aircraft_short || selectedPlan?.aircraft?.split('/')[0] || '?'}
              </div>
              <div className="dim">
                {recs.resolved.via === 'exact' &&
                  `сопоставление: точное (${recs.resolved.specType})`}
                {recs.resolved.via === 'alias' &&
                  `сопоставление: алиас ${recs.resolved.short} → ${recs.resolved.specType}`}
                {recs.resolved.via === 'code' &&
                  `сопоставление: класс ${recs.resolved.code} по размаху (тип вне спеков)`}
                {recs.resolved.via === 'manual' && 'тип вне справочника — выбор стоянки вручную'}
                {recs.resolved.via === 'rotor' && 'вертолёт — рекомендаций нет'}
              </div>
              <div className="dim">
                вылет {selectedPlan?.departure || '—'} · GS{' '}
                {Math.round(Number(selectedPilot.groundspeed))} kt · ALT{' '}
                {selectedPilot.altitude} ft
              </div>
              {selectedPilot.callsign.startsWith('RSD') && (
                <div className="dim">RSD-борт: да</div>
              )}
              {(() => {
                const c = detectCharter(selectedPilot, airport.ops_rules ?? {});
                return c.charter ? <div className="dim">чартер: да ({c.via})</div> : null;
              })()}
              {recs.resolved.via === 'manual' && (
                <div className="warn">
                  тип вне справочника — выбери стоянку вручную из перрона
                </div>
              )}
              {recs.resolved.via === 'rotor' && (
                <div className="warn">вертолёт — автоматических рекомендаций нет</div>
              )}
            </div>
          )}

        </section>

        <section className="col right" id="stands-panel">
          <h2>Стоянки</h2>
          <div className="row stand-filters">
            <select
              aria-label="Перрон"
              value={visibleApron}
              onChange={(e) => {
                setApronOverride(e.target.value);
                setIgnoreApronFilter(false);
              }}
            >
              <option value="ALL">все перроны</option>
              {airport.aprons.map((a) => (
                <option key={a.id} value={a.id}>
                  {APRON_SHORT[a.id] ?? a.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="toggle-button"
              aria-pressed={ignoreApronFilter}
              onClick={() => setIgnoreApronFilter((ignored) => !ignored)}
            >
              Сбросить фильтры
            </button>
          </div>
          {selectedPilot && recs && (
            <p className="hint stand-context">
              доступные для <b>{selectedPilot.callsign}</b> (
              {selectedPlan?.aircraft_short ?? '?'}) — «занять» назначает
            </p>
          )}
          <div className="list-scroll" tabIndex={0} role="region" aria-label="Список стоянок">
            {selectedPilot && recs ? (
                  <table className="list">
                    <tbody>
                      {recRows.map((r) => {
                        const occ = occupancy?.occupied.get(r.place.id);
                        return (
                          <tr key={r.place.id + r.variant.designator} className={occ ? 'occ' : ''}>
                            <td className="dim">{APRON_SHORT[r.place.apron] ?? r.place.apron}</td>
                            <td>
                              <span className="dim">{r.variant.kind ?? r.place.kind ?? '—'}</span>{' '}
                              <b>{r.variant.designator}</b>
                              <StandTags variant={r.variant} />
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              {occ ? (
                                <span className="occ-label">занят {occ.pilot.callsign}</span>
                              ) : (
                                <button
                                  className="mini"
                                  onClick={() =>
                                    assign(selectedPilot.callsign, r.place.id, r.variant.designator)
                                  }
                                >
                                  занять
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                      {recRows.length === 0 && (
                        <tr>
                          <td colSpan={3} className="dim">
                            нет доступных — заняты/закрыты или тип не совпадает
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                ) : (
              <table className="list">
                <thead>
                  <tr>
                    <th>перрон</th>
                    <th>ст.</th>
                    <th>вид</th>
                    <th>варианты</th>
                    <th>статус</th>
                  </tr>
                </thead>
                <tbody>
                  {standsList.map((p) => {
                    const occ = occupancy?.occupied.get(p.id);
                    const assignedCs = Object.entries(assignments).find(
                      ([, a]) => a.placeId === p.id,
                    )?.[0];
                    let status = <span className="ok">свободна</span>;
                    if (p.closed) {
                      status = <span className="occ-label">закрыта ({p.closed_source ?? 'АИП'})</span>;
                    } else if (p.closed_notam || p.variants.every((v) => v.closed_notam || notamCloses(v, p, notamSet))) {
                      status = <span className="occ-label">закрыта (НОТАМ)</span>;
                    } else if (occ) {
                      status = <span className="occ-label">занята {occ.pilot.callsign}</span>;
                    } else if (assignedCs) {
                      status = <span className="warn">назначена {assignedCs}</span>;
                    }
                    return (
                      <tr key={p.id}>
                        <td className="dim">{APRON_SHORT[p.apron] ?? p.apron}</td>
                        <td>
                          <b>{p.label}</b>
                          {p.access === 'RSD' && <span className="tag">RSD</span>}
                        </td>
                        <td>{p.kind ?? '—'}</td>
                        <td className="dim">
                          {p.variants.map((v) => (
                            <span className="stand-variant" key={v.designator}>
                              {v.designator}
                              <StandTags variant={v} />
                            </span>
                          ))}
                        </td>
                        <td>{status}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </main>

      <footer className="footer">
        <span>
          Данные: <a href="https://data.vatsim.net/" target="_blank" rel="noreferrer">VATSIM Data API v3</a>
          {data?.general?.update_timestamp ? ` (обновлено ${data.general.update_timestamp.slice(11, 19)}Z)` : ''}
          {' · '}датасет стоянок {DATA.meta.version} от {DATA.meta.generated}
        </span>
        <span>фан-проект для VATSIM · не для реальной навигации · <a href="https://github.com/4lexcha/uuwv-stands" target="_blank" rel="noreferrer">repo</a></span>
      </footer>
    </div>
  );
}
