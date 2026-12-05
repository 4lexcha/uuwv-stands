import { useCallback, useEffect, useState } from 'react';
import type { VatsimData } from '../types';

const DATA_URL = 'https://data.vatsim.net/v3/vatsim-data.json';
const MOCK_KEY = 'standsfinder:mockpilots';

// Инъекция мок-бортов (тест занятости): localStorage-массив Pilot добавляется к живому потоку.
function applyMocks(data: VatsimData): VatsimData {
  try {
    const raw = localStorage.getItem(MOCK_KEY);
    if (!raw) return data;
    const mocks = JSON.parse(raw);
    if (Array.isArray(mocks) && mocks.length) {
      return { ...data, pilots: [...data.pilots, ...mocks] };
    }
  } catch {
    // битый мок — игнорируем, работаем на живом потоке
  }
  return data;
}

// Поллинг v3: 20 с, минимум 15 с (data policy), пауза на скрытой вкладке (ТЗ §4).
export function useVatsim(pollMs = 20000) {
  const [data, setData] = useState<VatsimData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(DATA_URL, { cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setData(applyMocks(await r.json()));
      setFetchedAt(Date.now());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (paused) return;
    const interval = Math.max(pollMs, 15000);
    const t = setInterval(() => {
      if (!document.hidden) void load();
    }, interval);
    const onVisible = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [paused, pollMs, load]);

  return { data, error, fetchedAt, paused, setPaused, loading, refresh: load };
}
