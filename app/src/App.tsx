import { useEffect, useMemo, useState } from 'react';
import standsData from '../../data/stands-v2.json';
import airportsArpData from '../../data/airports-arp.json';
import type { AirportData, Pilot, StandsData } from './types';
import { useVatsim } from './lib/vatsim';
import {
  classifyOccupancy,
  collectSpecTypes,
  detectCharter,
  recommendFor,
  resolveAircraft,
} from './lib/logic';
import { parseNotamBrief } from './lib/notam';
import { distNm } from './lib/geo';

const DATA = standsData as unknown as StandsData;
// КТА (ARP) любого порта мира — справочник OurAirports (public domain), data/airports-arp.json
const AIRPORTS_ARP = (airportsArpData as unknown as { airports: Record<string, [number, number]> }).airports;
const AIRPORT_ICAO = 'UUWW'; // v1 — один порт, контракт под список (ТЗ §5)
const LS_NOTAM = `standsfinder:notam:${AIRPORT_ICAO}`;
const LS_ASSIGN = `standsfinder:assign:${AIRPORT_ICAO}`;
const LS_TEST_ON = `standsfinder:test:on:${AIRPORT_ICAO}`;
const LS_TEST_ICAO = `standsfinder:test:icao:${AIRPORT_ICAO}`;
const LS_NOTAM_AUTO = `standsfinder:notam-auto:${AIRPORT_ICAO}`;

const APRON_SHORT: Record<string, string> = {
  VNKOVO1: 'Внуково-1 (Main)',
  VNKOVO3: 'Внуково-3',
  VNKOVO2: 'Внуково-2',
  SLO: 'СЛО Россия',
  VNKOVO5: 'Внуково-5 (МЧС)',
};

function ls<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export default function App() {
  const { data, error, fetchedAt, paused, setPaused, loading, refresh } = useVatsim(20000);
  const airport: AirportData = DATA.airports[AIRPORT_ICAO];
  const specTypes = useMemo(() => collectSpecTypes(airport), [airport]);

  const [selected, setSelected] = useState<string | null>(null);
  const [notam, setNotam] = useState<string[]>(() => ls<string[]>(LS_NOTAM, []));
  const [notamInput, setNotamInput] = useState('');
  const [assignments, setAssignments] = useState<
    Record<string, { placeId: string; designator: string; ts: number }>
  >(() => ls(LS_ASSIGN, {}));
  const [gsThreshold, setGsThreshold] = useState(3);
  const [radiusOnly, setRadiusOnly] = useState(true);
  const [testMode, setTestMode] = useState(() => ls(LS_TEST_ON, false));
  const [testIcao, setTestIcao] = useState(() => ls<string>(LS_TEST_ICAO, 'EGGL'));
  const [apronFilter, setApronFilter] = useState('VNKOVO1');
  const mockCs = useMemo(
    () =>
      new Set(
        ls<Array<{ callsign: string }>>('standsfinder:mockpilots', []).map((m) => m.callsign),
      ),
    [],
  );
  const [notamMode, setNotamMode] = useState(false);
  const [notamPaste, setNotamPaste] = useState('');
  const [autoNotam, setAutoNotam] = useState<{ updated: string; designators: string[]; ids: string[] } | null>(
    () => ls(LS_NOTAM_AUTO, null as { updated: string; designators: string[]; ids: string[] } | null),
  );
  useEffect(() => localStorage.setItem(LS_NOTAM_AUTO, JSON.stringify(autoNotam)), [autoNotam]);

  useEffect(() => localStorage.setItem(LS_NOTAM, JSON.stringify(notam)), [notam]);
  useEffect(() => localStorage.setItem(LS_ASSIGN, JSON.stringify(assignments)), [assignments]);
  useEffect(() => localStorage.setItem(LS_TEST_ON, JSON.stringify(testMode)), [testMode]);
  useEffect(() => localStorage.setItem(LS_TEST_ICAO, JSON.stringify(testIcao)), [testIcao]);

  const notamSet = useMemo(
    () => new Set([...notam, ...(autoNotam?.designators ?? [])]),
    [notam, autoNotam],
  );
  const autoNotamIds = useMemo(
    () => new Set(autoNotam?.designators.flatMap((d) => [`AUTO/${d}`, d]) ?? []),
    [autoNotam],
  );
  const arp = airport.arp ?? [0, 0];
  const radiusNm = airport.arrival_radius_nm ?? 15;

  const occupancy = useMemo(
    () =>
      data
        ? classifyOccupancy(data.pilots, airport, arp, radiusNm, gsThreshold)
        : null,
    [data, airport, arp, radiusNm, gsThreshold],
  );

  const arrivalIcao = testMode ? testIcao.trim().toUpperCase() : AIRPORT_ICAO;
  // КТА тест-порта — из справочника OurAirports (любой ICAO мира); нет в справочнике — без радиуса
  const radiusCenter: [number, number] | null = testMode
    ? AIRPORTS_ARP[arrivalIcao] ?? null
    : arp;

  const arrivals = useMemo(() => {
    if (!data) return [];
    const base = data.pilots.filter((p) => p.flight_plan?.arrival === arrivalIcao);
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
  }, [data, arp, arrivalIcao, radiusCenter, radiusNm, radiusOnly]);

  const selectedPilot: Pilot | null =
    (data && arrivals.find((a) => a.pilot.callsign === selected)?.pilot) ||
    (data && selected ? data.pilots.find((p) => p.callsign === selected) ?? null : null);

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

  // Панель «Стоянки»: места перрона со статусами (занятость/назначения/закрытия)
  const standsList = useMemo(() => {
    const places =
      apronFilter === 'ALL'
        ? airport.places
        : airport.places.filter((p) => p.apron === apronFilter);
    return [...places].sort((a, b) => {
      const na = parseInt(a.label, 10);
      const nb = parseInt(b.label, 10);
      if (Number.isNaN(na) || Number.isNaN(nb)) return a.label.localeCompare(b.label);
      return na - nb;
    });
  }, [airport, apronFilter]);

  // Доступные стоянки для выбранного борта (правый список — рабочая область назначения)
  const recRows = recs
    ? recs.recs.filter((r) => apronFilter === 'ALL' || r.place.apron === apronFilter)
    : [];

  const addNotam = () => {
    const t = notamInput.trim().toUpperCase();
    if (t && !notam.includes(t)) setNotam([...notam, t]);
    setNotamInput('');
  };

  const assign = (callsign: string, placeId: string, designator: string) => {
    setAssignments((prev) => ({
      ...prev,
      [callsign]: { placeId, designator, ts: Date.now() },
    }));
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

      <main className="main">
        <aside className="col left">
          <section>
            <h2>НОТАМ-закрытия</h2>
            <p className="hint">
              НОТАМ: проверено {airport.notam_cache?.checked ?? '—'}
              {(airport.notam_cache?.closures?.length ?? 0) > 0 &&
                ` · закрытий в датасете: ${airport.notam_cache!.closures!.length}`}
              {autoNotam &&
                ` · локальное обновление: ${autoNotam.updated.slice(0, 10)} (${autoNotam.designators.length})`}
            </p>
            <label>
              <input
                type="checkbox"
                checked={notamMode}
                onChange={(e) => setNotamMode(e.target.checked)}
              />{' '}
              режим загрузки НОТАМ
            </label>
            {notamMode && (
              <div>
                <textarea
                  className="notam-paste"
                  rows={8}
                  placeholder="полный брифинг НОТАМ порта (paste из FAA FNS) — парсеру нужны условия с STAND(S) ... CLSD"
                  value={notamPaste}
                  onChange={(e) => setNotamPaste(e.target.value)}
                />
                <div className="row">
                  <button
                    onClick={() => {
                      const cls = parseNotamBrief(notamPaste);
                      if (!cls.length) return;
                      const designators = [...new Set(cls.flatMap((c) => c.designators))];
                      const ids = cls.map((c) => c.id);
                      setAutoNotam({ updated: new Date().toISOString(), designators, ids });
                      setNotamPaste('');
                      setNotamMode(false);
                    }}
                  >
                    применить
                  </button>
                  {autoNotam && (
                    <button onClick={() => setAutoNotam(null)}>сбросить локальное</button>
                  )}
                </div>
                <p className="hint">закрытия (STANDS ... CLSD) применяются ко всем перронам</p>
              </div>
            )}
            <div className="row">
              <input
                value={notamInput}
                placeholder="номер стоянки, напр. 32C"
                onChange={(e) => setNotamInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addNotam()}
              />
              <button onClick={addNotam}>+</button>
            </div>
            <div className="chips">
              {notam.map((t) => (
                <span key={t} className="chip" onClick={() => setNotam(notam.filter((x) => x !== t))}>
                  {t} ×
                </span>
              ))}
              {notam.length === 0 && <span className="dim">нет закрытий</span>}
            </div>
            <p className="hint">метка закрывается во всех перронах, где она есть</p>
            <p className="hint">
              актуальные НОТАМы:{' '}
              <a href={`https://notamet.com/notams/${AIRPORT_ICAO}`} target="_blank" rel="noreferrer">
                notamet.com/{AIRPORT_ICAO} ↗
              </a>{' '}
              ·{' '}
              <a href="https://notams.aim.faa.gov/notamSearch/nsapp.html#/" target="_blank" rel="noreferrer">
                FAA FNS ↗
              </a>
            </p>
          </section>

          <section>
            <h2>Назначения</h2>
            {Object.keys(assignments).length === 0 && (occupancy?.occupied.size ?? 0) === 0 && (
              <p className="dim">нет</p>
            )}
            <ul className="assign-list">
              {Object.entries(assignments).map(([cs, a]) => (
                <li key={cs}>
                  <b>{cs}</b> → {a.designator}
                  <button className="mini" onClick={() => release(cs)}>освоб.</button>
                </li>
              ))}
              {[...(occupancy?.occupied.entries() ?? [])].map(([placeId, o]) => {
                const cs = o.pilot.callsign;
                if (assignments[cs]) return null; // ручное назначение отображается выше
                return (
                  <li key={'o-' + placeId} className="dim">
                    <b>{cs}</b> → {o.designator}{' '}
                    <span className="tag">{mockCs.has(cs) ? 'mock' : 'поток'}</span>
                  </li>
                );
              })}
            </ul>
          </section>

          <section>
            <h2>Параметры</h2>
            <label>
              порог «стоит», kt:{' '}
              <input
                type="number"
                min={1}
                max={10}
                value={gsThreshold}
                onChange={(e) => setGsThreshold(Number(e.target.value) || 3)}
                className="num"
              />
            </label>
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
                стоят: {occupancy.occupied.size} на местах · {occupancy.atStartup.length} на
                точках запуска · {occupancy.unclassified.length} вне разметки
              </p>
            )}
          </section>
        </aside>

        <section className="col center">
          <h2>
            Прибытия {testMode ? `${arrivalIcao} → ${AIRPORT_ICAO} ` : ''}
            ({arrivals.length}
            {radiusOnly && radiusCenter ? `, ≤${radiusNm} NM` : ''}
            {testMode && !radiusCenter ? ', КТА нет в карте — без радиуса' : ''})
          </h2>
          <table className="list">
            <thead>
              <tr>
                <th>позывной</th>
                <th>тип</th>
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
                return (
                  <tr
                    key={pilot.callsign}
                    className={selected === pilot.callsign ? 'selected' : ''}
                    onClick={() => setSelected(pilot.callsign)}
                  >
                    <td>{pilot.callsign}</td>
                    <td>
                      {pilot.flight_plan?.aircraft_short || '?'}
                      {VIA_TAG[res.via] && <span className="tag">{VIA_TAG[res.via]}</span>}
                    </td>
                    <td>{pilot.flight_plan?.departure || '—'}</td>
                    <td>{Number.isNaN(dist) ? '—' : dist.toFixed(1)}</td>
                    <td>{Math.round(Number(pilot.groundspeed))}</td>
                    <td>{a ? a.designator : ''}</td>
                  </tr>
                );
              })}
              {arrivals.length === 0 && (
                <tr>
                  <td colSpan={6} className="dim">
                    нет прибывающих бортов
                  </td>
                </tr>
              )}
            </tbody>
          </table>

          {/* Карточка борта — динамическим окном под списком прибытий (владелец, 05.12.2026) */}
          {selectedPilot && recs && (
            <>
              <div className="card" style={{ marginTop: 12 }}>
                <div className="callsign">{selectedPilot.callsign}</div>
                <div>
                  тип {selectedPilot.flight_plan?.aircraft || '?'}{' '}
                  {selectedPilot.flight_plan?.aircraft_short &&
                    `(ICAO ${selectedPilot.flight_plan.aircraft_short})`}
                </div>
                <div className="dim">
                  вылет {selectedPilot.flight_plan?.departure || '—'} · правила{' '}
                  {selectedPilot.flight_plan?.flight_rules || '?'} (ППП/ВПП) · GS{' '}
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
            </>
          )}

        </section>

        <section className="col right">
          <h2>Стоянки</h2>
          <select value={apronFilter} onChange={(e) => setApronFilter(e.target.value)}>
            <option value="ALL">все перроны</option>
            {airport.aprons.map((a) => (
              <option key={a.id} value={a.id}>
                {APRON_SHORT[a.id] ?? a.name}
              </option>
            ))}
          </select>
          {selectedPilot && recs ? (
            <>
              <p className="hint" style={{ margin: '12px 0 10px' }}>
                доступные для <b>{selectedPilot.callsign}</b> (
                {selectedPilot.flight_plan?.aircraft_short ?? '?'}) — «занять» назначает
              </p>
              <table className="list">
                <tbody>
                  {recRows.map((r) => {
                    const occ = occupancy?.occupied.get(r.place.id);
                    return (
                      <tr key={r.place.id + r.variant.designator} className={occ ? 'occ' : ''}>
                        <td>
                          <span className="dim">{r.place.kind ?? '—'}</span>{' '}
                          <b>{r.variant.designator}</b>
                          {r.variant.scope === 'intl' && <span className="tag">межд.</span>}
                          {r.variant.scope === 'dom' && <span className="tag">местн.</span>}
                          {r.variant.temporary && <span className="tag">врем.</span>}
                          {r.variant.seasonal && <span className="tag">сезон.</span>}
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
            </>
          ) : (
            <>
          <table className="list">
            <thead>
              <tr>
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
                } else if (p.closed_notam || autoNotamIds.has(p.label)) {
                  status = <span className="occ-label">закрыта (НОТАМ)</span>;
                } else if (occ) {
                  status = <span className="occ-label">занята {occ.pilot.callsign}</span>;
                } else if (assignedCs) {
                  status = <span className="warn">назначена {assignedCs}</span>;
                }
                return (
                  <tr key={p.id}>
                    <td>
                      <b>{p.label}</b>
                      {p.access === 'RSD' && <span className="tag">RSD</span>}
                    </td>
                    <td>{p.kind ?? '—'}</td>
                    <td className="dim">
                      {p.variants
                        .map(
                          (v) =>
                            v.designator +
                            (v.temporary ? ' (врем.)' : '') +
                            (v.seasonal ? ' (сезон.)' : ''),
                        )
                        .join(', ')}
                    </td>
                    <td>{status}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
            </>
          )}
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

const VIA_TAG: Record<string, string> = {
  exact: '',
  alias: 'алиас',
  code: 'класс',
  rotor: 'верт.',
  manual: 'ручной',
  unknown: '?',
};
